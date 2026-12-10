-- Date-bounded calendar observations. NULL uses the conservative legacy reader
-- bounds in apply_items. An empty range accepts positive observations only.
alter table public.source_runs
  add column if not exists calendar_coverage daterange,
  add column if not exists calendar_items_found integer,
  add column if not exists calendar_series_until date,
  add column if not exists calendar_rule_hashes text[],
  add column if not exists calendar_sweep text check (calendar_sweep in ('week','month','quarter'));
alter table public.source_runs drop constraint if exists source_runs_status_check;
alter table public.source_runs add constraint source_runs_status_check check
  (status in ('ok','partial','not_modified','robots_blocked','http_error','parse_error','anomaly','skipped'));

alter table public.sources
  add column if not exists last_inventory_at timestamptz,
  add column if not exists last_month_sweep_at timestamptz,
  add column if not exists last_quarter_sweep_at timestamptz,
  add column if not exists last_calendar_sweep_failed boolean not null default false;

-- During rollout older windowed readers can submit observed events, but cannot
-- assert that every future event was checked. This also protects old held runs.
create or replace function private.legacy_calendar_coverage(p_family text) returns daterange
language sql immutable set search_path = '' as $$
  select case when p_family in ('html_finalsite', 'tribe', 'ics_chambermaster', 'html_tahoedonner',
                                'ics_civicplus', 'mindbody_widget', 'rss_libcal', 'wprest_crystalbay') then 'empty'::daterange end
$$;
revoke all on function private.legacy_calendar_coverage(text) from public, anon, authenticated, service_role;


-- A fixed iCalendar feed can contain every announced one-off while its RRULEs
-- are expanded for a shorter window. Replay must honor both boundaries.
drop function if exists private.calendar_covers(daterange,date,boolean,date);
create or replace function private.calendar_covers(p_range daterange, p_day date, p_series_uid text, p_key text,
  p_series_until date, p_rule_hashes text[]) returns boolean language plpgsql immutable set search_path = '' as $$
declare slot text[]; uid text;
begin
  if p_range is null or p_day is null or not (p_range @> p_day) then return false; end if;
  if p_series_until is null then return true; end if;
  -- ICS occurrence identity is UID#RID, and UID itself can contain '#'. Original
  -- RIDs also identify older detached overrides that were stored without series_id.
  slot := regexp_match(p_key, '^(.+)#([0-9]{8})(T[0-9]{6}Z)?$');
  uid := coalesce(p_series_uid, slot[1]);
  if uid is null then return true; end if;
  -- An override may have moved a distant slot into next week. Both the observed
  -- day and its original slot must lie inside the generated horizon. Timed RIDs
  -- are UTC; leave a day's margin at the source-local date boundary.
  if p_day < p_series_until and (slot is null or slot[2] <
       to_char(p_series_until - case when slot[3] is null then 0 else 1 end, 'YYYYMMDD')) then return true; end if;
  -- When no bounded set of all rule-bearing UIDs was supplied, retain all far
  -- series slots. A deleted override can otherwise revert to the generated slot.
  return p_rule_hashes is not null and
    encode(extensions.digest(convert_to(uid, 'UTF8'), 'sha256'), 'hex') <> all(p_rule_hashes);
end $$;
revoke all on function private.calendar_covers(daterange,date,text,text,date,text[]) from public, anon, authenticated, service_role;

create or replace function private.apply_items(p_source public.sources, p_run_id uuid, p_parser text, p_items jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  rec jsonb; f jsonb; v_key text; v_hash text; se public.source_events; v_venue uuid; v_series uuid; v_status text;
  v_new int := 0; v_changed int := 0; v_gone int := 0; v_keys text[] := '{}'; v_venues uuid[] := '{}';
  v_cats text[]; v_parser text := coalesce(p_parser, 'unknown'); v_exists boolean;
  v_coverage daterange; v_run_start timestamptz; v_series_until date; v_rule_hashes text[];
  v_tz text := coalesce(nullif(p_source.config ->> 'tz', ''), private.region_tz());
  -- R4a begin
  v_reasons text[];
  -- R4a end
begin
  select calendar_coverage, started_at, calendar_series_until, calendar_rule_hashes
    into v_coverage, v_run_start, v_series_until, v_rule_hashes from public.source_runs
    where id = p_run_id and source_id = p_source.id;
  -- Older fixed-feed parsers stopped at 120 days. Their batches and held approvals
  -- cannot supply absence evidence past the horizon of the original read.
  v_coverage := coalesce(v_coverage, private.legacy_calendar_coverage(p_source.family),
                         daterange(null, ((coalesce(v_run_start, now()) at time zone v_tz)::date + 120), '[)'));
  for rec in select value from jsonb_array_elements(p_items) loop
    f := rec -> 'facts';
    v_key := rec ->> 'external_key';
    v_keys := array_append(v_keys, v_key);
    v_hash := private.facts_hash(f);
    v_status := case when (f ->> 'cancelled')::boolean then 'cancelled_by_source' else 'live' end;
    -- R4a begin
    v_reasons := array(select jsonb_array_elements_text(coalesce(rec -> 'tag_reasons', '[]'::jsonb)));
    -- R4a end
    select * into se from public.source_events x where x.source_id = p_source.id and x.external_key = v_key for update;
    v_exists := found;
    if v_exists and se.content_hash = v_hash then
      -- unchanged: seen again; a row that had gone comes back live
      update public.source_events x set last_seen_at = now(), missing_runs = 0,
             tag_reasons = v_reasons,   -- R4a
             source_status = case when x.source_status = 'gone' then v_status else x.source_status end,
             needs_cluster = x.needs_cluster or x.source_status = 'gone'
       where x.id = se.id;
      if se.venue_id is not null then v_venues := array_append(v_venues, se.venue_id); end if;
      continue;
    end if;

    v_venue := private.resolve_venue(f);
    if v_venue is not null then v_venues := array_append(v_venues, v_venue); end if;
    v_series := null;
    if rec ->> 'series_uid' is not null then
      insert into public.series (source_id, source_uid, title) values (p_source.id, rec ->> 'series_uid', f ->> 'title')
        on conflict (source_id, source_uid) do update set title = excluded.title returning id into v_series;
    end if;
    v_cats := array(select jsonb_array_elements_text(f -> 'categories'));

    if not v_exists then
      insert into public.source_events (source_id, external_key, facts, content_hash, title, normalized_title, starts_at, ends_at,
          all_day, start_date, end_date, time_known, start_day, venue_id, url, ticket_url, price_kind, price_min, price_max,
          age, categories, series_id, source_status, needs_cluster, tag_reasons)   -- R4a
        values (p_source.id, v_key, f, v_hash, f ->> 'title', '', (f ->> 'starts_at')::timestamptz, (f ->> 'ends_at')::timestamptz,
          (f ->> 'all_day')::boolean, (f ->> 'start_date')::date, (f ->> 'end_date')::date, (f ->> 'time_known')::boolean,
          current_date, v_venue, f ->> 'url', f ->> 'ticket_url', f ->> 'price_kind', (f ->> 'price_min')::numeric,
          (f ->> 'price_max')::numeric, f ->> 'age', v_cats, v_series, v_status, true, v_reasons)   -- R4a
        returning * into se;
      v_new := v_new + 1;
    else
      update public.source_events x set facts = f, content_hash = v_hash, title = f ->> 'title',
          starts_at = (f ->> 'starts_at')::timestamptz, ends_at = (f ->> 'ends_at')::timestamptz,
          all_day = (f ->> 'all_day')::boolean, start_date = (f ->> 'start_date')::date, end_date = (f ->> 'end_date')::date,
          time_known = (f ->> 'time_known')::boolean, venue_id = v_venue, url = f ->> 'url', ticket_url = f ->> 'ticket_url',
          price_kind = f ->> 'price_kind', price_min = (f ->> 'price_min')::numeric, price_max = (f ->> 'price_max')::numeric,
          age = f ->> 'age', categories = v_cats, series_id = v_series, last_seen_at = now(), missing_runs = 0,
          source_status = v_status, needs_cluster = true, tag_reasons = v_reasons   -- R4a
        where x.id = se.id;
      v_changed := v_changed + 1;
    end if;
    insert into public.source_event_versions (source_event_id, run_id, normalized, normalized_hash, parser_version, tag_reasons)   -- R4a
      values (se.id, p_run_id, f, v_hash, v_parser, v_reasons);   -- R4a
  end loop;

  -- live, future occurrences missing from this batch: one more missed run; the third marks them gone
  with g as (
    update public.source_events x
       set missing_runs = (x.missing_runs + 1)::smallint,
           source_status = case when x.missing_runs + 1 >= 3 then 'gone' else x.source_status end,
           needs_cluster = x.needs_cluster or x.missing_runs + 1 >= 3
     where x.source_id = p_source.id and x.source_status = 'live' and x.starts_at > now()
       and private.calendar_covers(v_coverage, coalesce(x.start_date, (x.starts_at at time zone v_tz)::date),
                                   (select sr.source_uid from public.series sr where sr.id = x.series_id),
                                   x.external_key, v_series_until, v_rule_hashes)
       and x.external_key <> all (v_keys)
    returning x.source_status)
  select count(*) filter (where source_status = 'gone') into v_gone from g;

  return jsonb_build_object('new', v_new, 'changed', v_changed, 'gone', v_gone,
                            'venue_ids', to_jsonb((select coalesce(array_agg(distinct vv), '{}') from unnest(v_venues) vv)));
end $$;

create or replace function public.svc_ingest_batch(p_grant text, p_run jsonb, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g private.ingest_grants; s public.sources;
  v_status text; v_started timestamptz; v_http int; v_bytes int; v_dur int; v_etag text; v_lm text; v_chash text;
  v_parser text; v_ecode text; v_edetail text; v_rhash text; v_ai boolean; v_robots boolean := false;
  v_found int; v_clean jsonb; v_inv int; v_sup int;
  v_inventory boolean; v_ics boolean; v_series_until date; v_rule_hashes text[]; v_local_day date; v_limit int := 94;
  v_coverage daterange; v_scoped_found int; v_from date; v_until date; v_sweep text; v_partial boolean; v_tz text;
  v_new int; v_changed int; v_live int; v_gone_cand int;
  v_med_new numeric; v_med_found numeric; v_runs int; v_week_changed int; v_prior_ok boolean; v_last2_zero boolean; v_pos30 boolean;
  v_reasons text[] := '{}'; v_keys text[]; v_ap jsonb; v_geo jsonb; v_ok boolean;
begin
  -- 1 grant
  select * into g from private.ingest_grants x where x.token_hash = extensions.digest(coalesce(p_grant, ''), 'sha256') for update;
  if not found then raise exception 'grant_invalid' using errcode = 'P0001'; end if;
  if g.used_at is not null then raise exception 'grant_used' using errcode = 'P0001'; end if;
  if g.expires_at <= now() then raise exception 'grant_expired' using errcode = 'P0001'; end if;

  -- 2 the source, re-checked at use time (the due predicate minus next_due_at)
  select * into s from public.sources x where x.id = g.source_id for update;
  if not private.source_ingest_permitted(s) then
    raise exception 'source_not_permitted' using errcode = '23514';
  end if;

  -- A manual read may finish after a newer grant was already submitted. The
  -- source lock serializes this check with every writer for this source.
  if exists (select 1 from private.ingest_grants newer where newer.source_id = s.id
               and newer.issued_at > g.issued_at and newer.used_at is not null) then
    raise exception 'grant_superseded' using errcode = 'P0001';
  end if;

  -- 3
  update private.ingest_grants set used_at = now() where token_hash = g.token_hash;

  -- 4 run fields
  if jsonb_typeof(p_run) is distinct from 'object' then raise exception 'invalid_input' using errcode = '22023', detail = 'run'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'invalid_input' using errcode = '22023', detail = 'items'; end if;
  if private.jt(p_run, 'status') <> 'string' then raise exception 'invalid_input' using errcode = '22023', detail = 'status'; end if;
  v_status := p_run ->> 'status';
  if v_status not in ('ok', 'not_modified', 'robots_blocked', 'http_error', 'parse_error', 'skipped') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'status';
  end if;
  if private.jt(p_run, 'started_at') <> 'string' then raise exception 'invalid_input' using errcode = '22023', detail = 'started_at'; end if;
  begin
    v_started := (p_run ->> 'started_at')::timestamptz;
  exception when others then raise exception 'invalid_input' using errcode = '22023', detail = 'started_at';
  end;
  if v_started < now() - interval '2 hours' or v_started > now() then raise exception 'invalid_input' using errcode = '22023', detail = 'started_at'; end if;
  begin
    if private.jt(p_run, 'http_status') <> 'null' then
      if private.jt(p_run, 'http_status') <> 'number' then raise exception 'x'; end if;
      v_http := (p_run ->> 'http_status')::int;
      if v_http not between 100 and 599 then raise exception 'x'; end if;
    end if;
    if private.jt(p_run, 'bytes') <> 'null' then
      if private.jt(p_run, 'bytes') <> 'number' then raise exception 'x'; end if;
      v_bytes := (p_run ->> 'bytes')::int;
      if v_bytes < 0 then raise exception 'x'; end if;
    end if;
    if private.jt(p_run, 'duration_ms') <> 'null' then
      if private.jt(p_run, 'duration_ms') <> 'number' then raise exception 'x'; end if;
      v_dur := (p_run ->> 'duration_ms')::int;
      if v_dur < 0 then raise exception 'x'; end if;
    end if;
    foreach v_etag in array array['etag', 'last_modified', 'content_hash', 'parser_version', 'error_code', 'error_detail'] loop
      if private.jt(p_run, v_etag) not in ('null', 'string') then raise exception 'x'; end if;
    end loop;
    v_etag := p_run ->> 'etag'; v_lm := p_run ->> 'last_modified'; v_chash := p_run ->> 'content_hash';
    v_parser := p_run ->> 'parser_version'; v_ecode := p_run ->> 'error_code'; v_edetail := p_run ->> 'error_detail';
    if char_length(v_etag) > 200 or char_length(v_lm) > 100 or char_length(v_chash) > 200 or char_length(v_edetail) > 300
       or v_parser !~ '^[a-z0-9._-]{1,40}$' or v_ecode !~ '^[a-z0-9_]{1,40}$' then
      raise exception 'x';
    end if;
    if private.jt(p_run, 'robots') = 'object' then
      v_robots := true;
      if private.jt(p_run -> 'robots', 'hash') <> 'null' then
        if private.jt(p_run -> 'robots', 'hash') <> 'string' or (p_run -> 'robots' ->> 'hash') !~ '^[0-9a-f]{64}$' then raise exception 'x'; end if;
        v_rhash := p_run -> 'robots' ->> 'hash';
      end if;
      if private.jt(p_run -> 'robots', 'ai_bots_blocked') <> 'null' then
        if private.jt(p_run -> 'robots', 'ai_bots_blocked') <> 'boolean' then raise exception 'x'; end if;
        v_ai := (p_run -> 'robots' ->> 'ai_bots_blocked')::boolean;
      end if;
    elsif private.jt(p_run, 'robots') <> 'null' then
      raise exception 'x';
    end if;
  exception when others then
    raise exception 'invalid_input' using errcode = '22023', detail = 'run';
  end;

  -- Half-open local dates describe only the pages that were read completely.
  -- Reject malformed or reversed bounds rather than accidentally treating them as a full snapshot.
  v_tz := coalesce(nullif(s.config ->> 'tz', ''), private.region_tz());
  v_sweep := p_run ->> 'calendar_sweep';
  v_partial := coalesce(v_ecode = 'partial_calendar', false);
  if v_sweep is not null and v_sweep not in ('week','month','quarter') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'calendar_sweep';
  end if;
  v_local_day := (v_started at time zone v_tz)::date;
  v_inventory := p_run ? 'inventory_complete';
  v_ics := s.family in ('ics_civicplus', 'ics_eventsmanager', 'ics_proximity')
           or (s.family = 'ics' and s.config ->> 'mapper' = 'manual_gcal');
  if v_inventory then
    if (p_run -> 'inventory_complete') is distinct from 'true'::jsonb
       or v_status <> 'ok' or v_ecode is not null or v_sweep is not null
       or not (coalesce(v_ics, false) or s.family in ('html_squarespace', 'html_webflow', 'curated_dates')
               or (s.family = 'squarespace' and coalesce(s.config ->> 'mapper', '') = 'manual_squarespace')
               or (s.family = 'elfsight' and coalesce(s.config ->> 'mapper', '') = 'manual_elfsight')) then
      raise exception 'invalid_input' using errcode = '22023', detail = 'inventory_complete';
    end if;
    v_limit := 367;
  end if;
  if p_run ? 'inventory_series_complete' and (not v_inventory or not coalesce(v_ics, false)
       or (p_run -> 'inventory_series_complete') is distinct from 'true'::jsonb) then
    raise exception 'invalid_input' using errcode = '22023', detail = 'inventory_series_complete';
  end if;
  if p_run ? 'inventory_rule_hashes' then
    if not v_inventory or not coalesce(v_ics, false) or p_run ? 'inventory_series_complete'
       or jsonb_typeof(p_run->'inventory_rule_hashes') <> 'array' then
      raise exception 'invalid_input' using errcode = '22023', detail = 'inventory_rule_hashes';
    end if;
    if jsonb_array_length(p_run->'inventory_rule_hashes') not between 1 and 256
       or exists (select 1 from jsonb_array_elements(p_run->'inventory_rule_hashes') h
                   where jsonb_typeof(h) <> 'string' or (h #>> '{}') !~ '^[0-9a-f]{64}$') then
      raise exception 'invalid_input' using errcode = '22023', detail = 'inventory_rule_hashes';
    end if;
    select array_agg(distinct h) into v_rule_hashes from jsonb_array_elements_text(p_run->'inventory_rule_hashes') h;
    if cardinality(v_rule_hashes) <> jsonb_array_length(p_run->'inventory_rule_hashes') then
      raise exception 'invalid_input' using errcode = '22023', detail = 'inventory_rule_hashes';
    end if;
  end if;
  if p_run ? 'covered_from' or p_run ? 'covered_until' then
    begin
      if private.jt(p_run, 'covered_from') <> 'string' or private.jt(p_run, 'covered_until') <> 'string'
         or p_run ->> 'covered_from' !~ '^\d{4}-\d{2}-\d{2}$' or p_run ->> 'covered_until' !~ '^\d{4}-\d{2}-\d{2}$'
        then raise exception 'invalid coverage'; end if;
      v_from := (p_run ->> 'covered_from')::date;
      v_until := (p_run ->> 'covered_until')::date;
      if v_until < v_from or v_until - v_from > v_limit then raise exception 'invalid coverage'; end if;
      if v_inventory then
        -- The request may cross midnight after the runner records its start time.
        if v_from < v_local_day or v_from > least(v_local_day + 1, (clock_timestamp() at time zone v_tz)::date)
           or v_until = v_from then raise exception 'invalid coverage'; end if;
        if v_ics and not (p_run ? 'inventory_series_complete') then v_series_until := v_from + 120; end if;
      elsif v_from < v_local_day - 32 or v_until > v_local_day + v_limit then
        raise exception 'invalid coverage';
      end if;
      v_coverage := daterange(v_from, v_until, '[)');
    exception when others then
      raise exception 'invalid_input' using errcode = '22023', detail = 'calendar_coverage';
    end;
  elsif v_inventory or v_partial or (v_sweep is not null and v_status = 'ok') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'calendar_coverage';
  else
    v_coverage := private.legacy_calendar_coverage(s.family);
  end if;
  if v_partial and v_status <> 'ok' then
    raise exception 'invalid_input' using errcode = '22023', detail = 'partial_calendar';
  end if;

  v_found := jsonb_array_length(p_items);
  if v_found > 1000 then raise exception 'invalid_input' using errcode = '22023', detail = 'items'; end if;

  -- NON-OK GATE: a non-ok run records itself and touches nothing else
  if v_status <> 'ok' then
    if v_found <> 0 then raise exception 'invalid_input' using errcode = '22023', detail = 'items_nonok'; end if;
    insert into public.source_runs (id, source_id, started_at, finished_at, status, http_status, bytes, duration_ms, content_hash,
        parser_version, error_code, error_detail, calendar_coverage, calendar_sweep, calendar_series_until, calendar_rule_hashes)
      values (g.run_id, s.id, v_started, clock_timestamp(), v_status, v_http, v_bytes, v_dur, v_chash, v_parser, v_ecode, v_edetail, v_coverage, v_sweep, v_series_until, v_rule_hashes);
    update public.sources set
        last_calendar_sweep_failed = case when v_sweep is null then last_calendar_sweep_failed else v_sweep in ('month','quarter') end,
        last_success_at = case when v_status = 'not_modified' then now() else last_success_at end,
        consecutive_failures = case when v_status = 'not_modified' then 0 else consecutive_failures + 1 end,
        etag = case when v_status = 'not_modified' then coalesce(v_etag, etag) else etag end,
        last_modified = case when v_status = 'not_modified' then coalesce(v_lm, last_modified) else last_modified end,
        content_hash = case when v_status = 'not_modified' then coalesce(v_chash, content_hash) else content_hash end,
        robots_checked_at = case when v_robots then now() else robots_checked_at end,
        robots_hash = coalesce(v_rhash, robots_hash), ai_bots_blocked = coalesce(v_ai, ai_bots_blocked)
      where id = s.id;
    return jsonb_build_object('run_id', g.run_id, 'status', v_status, 'new', 0, 'changed', 0, 'gone', 0, 'geocode', '[]'::jsonb);
  end if;

  -- 5 clean (set-based), dedupe by external key (the last occurrence wins; the others count as invalid)
  with raw as (
    select t.ord, private.clean_source_item(s, t.value) as r from jsonb_array_elements(p_items) with ordinality t(value, ord)),
  good as (select ord, r from raw where not (r ? 'reject')),
  dedup as (select distinct on (r ->> 'external_key') ord, r from good order by r ->> 'external_key', ord desc)
  select coalesce((select jsonb_agg(r order by ord) from dedup), '[]'::jsonb),
         (select count(*) from raw where r ->> 'reject' = 'suppressed'),
         (select count(*) from raw where r ? 'reject' and r ->> 'reject' <> 'suppressed') + (select count(*) from good) - (select count(*) from dedup)
    into v_clean, v_sup, v_inv;
  -- A row that failed server validation is not reliable evidence of absence.
  if v_coverage is not null and v_inv > 0 then
    v_coverage := 'empty'::daterange;
    v_series_until := null;
    v_rule_hashes := null;
    v_partial := true;
    v_ecode := 'partial_calendar';
    v_edetail := coalesce(v_edetail, 'invalid_items');
  end if;
  v_keys := array(select r ->> 'external_key' from jsonb_array_elements(v_clean) r);

  -- 7 diff against stored occurrences
  select count(*) filter (where se.id is null),
         count(*) filter (where se.id is not null and se.content_hash <> x.h)
    into v_new, v_changed
    from (select r ->> 'external_key' as k, private.facts_hash(r -> 'facts') as h from jsonb_array_elements(v_clean) r) x
    left join public.source_events se on se.source_id = s.id and se.external_key = x.k;
  select count(*) into v_gone_cand from public.source_events se left join public.series sr on sr.id=se.series_id
   where se.source_id = s.id and se.source_status = 'live' and se.starts_at > now() and se.external_key <> all (v_keys)
     and private.calendar_covers(coalesce(v_coverage, daterange(null, v_local_day + 120, '[)')),
          coalesce(se.start_date, (se.starts_at at time zone v_tz)::date), sr.source_uid, se.external_key, v_series_until, v_rule_hashes);

  -- 8 surge guard
  select count(*) into v_live from public.source_events se where se.source_id = s.id and se.source_status = 'live' and se.starts_at > now();
  select percentile_cont(0.5) within group (order by q.items_new), percentile_cont(0.5) within group (order by q.items_found), count(*)
    into v_med_new, v_med_found, v_runs
    from (select r.items_new, r.items_found from public.source_runs r where r.source_id = s.id and r.status = 'ok'
           order by r.finished_at desc limit 7) q;
  v_med_new := coalesce(v_med_new, 0);
  if v_runs < 3 then v_med_found := null; end if;
  select coalesce(sum(r.items_changed), 0) into v_week_changed from public.source_runs r
   where r.source_id = s.id and r.status = 'ok' and r.finished_at > now() - interval '7 days';
  v_prior_ok := exists (select 1 from public.source_runs r where r.source_id = s.id and r.status = 'ok');

  -- A10 begin: auto sources apply new/edit surges; found_drop and found_zero below still hold for every source
  if s.trust <> 'auto' then
  if v_new > greatest(20, 3 * v_med_new) and not (not v_prior_ok and s.trust <> 'auto' and not s.strict_auto) then
    v_reasons := array_append(v_reasons, 'new_surge');
  end if;
  if v_changed > greatest(5, ceil(0.20 * v_live)) then v_reasons := array_append(v_reasons, 'edit_surge'); end if;
  if v_changed + v_week_changed > greatest(10, ceil(0.40 * v_live)) then v_reasons := array_append(v_reasons, 'edit_surge_7d'); end if;
  end if;
  -- A10 end
  -- For a scoped run compare observed count to the known live events inside the
  -- same period. A monthly sweep of 30 events is no baseline for a seven-day read.
  v_scoped_found := v_found;
  if v_coverage is not null then
    select count(*) into v_med_found from public.source_events se left join public.series sr on sr.id=se.series_id
      where se.source_id = s.id and se.source_status = 'live' and se.starts_at > now()
        and private.calendar_covers(v_coverage, coalesce(se.start_date, (se.starts_at at time zone v_tz)::date),
                                     sr.source_uid, se.external_key, v_series_until, v_rule_hashes);
    select count(*) into v_scoped_found from jsonb_array_elements(v_clean) as observed
      where (observed #>> '{facts,starts_at}')::timestamptz > now()
        and private.calendar_covers(v_coverage, coalesce((observed #>> '{facts,start_date}')::date,
              ((observed #>> '{facts,starts_at}')::timestamptz at time zone v_tz)::date),
              observed ->> 'series_uid', observed ->> 'external_key', v_series_until, v_rule_hashes);
  end if;
  if v_med_found >= 4 and v_scoped_found < 0.5 * v_med_found then v_reasons := array_append(v_reasons, 'found_drop'); end if;
  if v_scoped_found = 0 and (v_coverage is null or v_med_found > 0) then
    if v_coverage is null then
      select coalesce(bool_and(q.items_found = 0), false) and count(*) = 2 into v_last2_zero
        from (select r.items_found from public.source_runs r where r.source_id = s.id and r.status = 'ok'
               order by r.finished_at desc limit 2) q;
    else
      -- Rolling seven-day windows overlap without containing each other. Look at
      -- the last two reads covering an at-risk occurrence's own date.
      select exists (
        select 1 from public.source_events se left join public.series sr on sr.id=se.series_id
         where se.source_id = s.id and se.source_status = 'live' and se.starts_at > now() and se.missing_runs >= 2
           and private.calendar_covers(v_coverage, coalesce(se.start_date, (se.starts_at at time zone v_tz)::date),
                                     sr.source_uid, se.external_key, v_series_until, v_rule_hashes)
           and (select count(*) = 2 and bool_and(q.found = 0) from
                (select coalesce(r.calendar_items_found, r.items_found) as found from public.source_runs r
                  where r.source_id = s.id and r.status in ('ok','partial')
                    and private.calendar_covers(r.calendar_coverage, coalesce(se.start_date, (se.starts_at at time zone v_tz)::date),
                                                sr.source_uid, se.external_key, r.calendar_series_until, r.calendar_rule_hashes)
                  order by r.finished_at desc limit 2) q)
      ) into v_last2_zero;
    end if;
    v_pos30 := exists (select 1 from public.source_runs r where r.source_id = s.id and r.status = 'ok'
                          and r.finished_at > now() - interval '30 days' and r.items_found > 0);
    if v_last2_zero and v_pos30 then v_reasons := array_append(v_reasons, 'found_zero'); end if;
  end if;

  if cardinality(v_reasons) > 0 then
    insert into public.source_runs (id, source_id, started_at, finished_at, status, http_status, items_found, items_new, items_changed,
        items_gone, items_invalid, items_suppressed, bytes, duration_ms, content_hash, parser_version, error_code, error_detail, anomaly_reasons, calendar_coverage, calendar_sweep, calendar_series_until, calendar_rule_hashes)
      values (g.run_id, s.id, v_started, clock_timestamp(), 'anomaly', v_http, v_found, v_new, v_changed, 0, v_inv, v_sup, v_bytes, v_dur,
              v_chash, v_parser, v_ecode, v_edetail, v_reasons, v_coverage, v_sweep, v_series_until, v_rule_hashes);
    insert into public.held_runs (run_id, source_id, items, summary)
      values (g.run_id, s.id, v_clean, jsonb_build_object('new', v_new, 'changed', v_changed, 'gone_candidates', v_gone_cand, 'reasons', to_jsonb(v_reasons)));
    insert into public.review_cards (kind, held_run_id, source_id) values ('held_run', g.run_id, s.id);
    update public.sources set last_calendar_sweep_failed = case when v_sweep is null then last_calendar_sweep_failed else v_sweep in ('month','quarter') end,
        robots_checked_at = case when v_robots then now() else robots_checked_at end,
        robots_hash = coalesce(v_rhash, robots_hash), ai_bots_blocked = coalesce(v_ai, ai_bots_blocked)
      where id = s.id;
    return jsonb_build_object('run_id', g.run_id, 'status', 'anomaly', 'reasons', to_jsonb(v_reasons),
                              'new', 0, 'changed', 0, 'gone', 0, 'geocode', '[]'::jsonb);
  end if;

  -- Record coverage before applying so the normal path and approval of a held
  -- run read the exact same scope. The grant, log and items commit together.
  insert into public.source_runs (id, source_id, started_at, finished_at, status, http_status, items_found,
      items_invalid, items_suppressed, bytes, duration_ms, content_hash, parser_version, error_code, error_detail, calendar_coverage, calendar_sweep, calendar_series_until, calendar_rule_hashes)
    values (g.run_id, s.id, v_started, clock_timestamp(), case when v_partial then 'partial' else 'ok' end, v_http, v_found,
            v_inv, v_sup, v_bytes, v_dur, v_chash, v_parser, v_ecode, v_edetail, v_coverage, v_sweep, v_series_until, v_rule_hashes);
  v_ap := private.apply_items(s, g.run_id, v_parser, v_clean);
  update public.source_runs set calendar_items_found = v_scoped_found, items_new = (v_ap ->> 'new')::int, items_changed = (v_ap ->> 'changed')::int,
      items_gone = (v_ap ->> 'gone')::int where id = g.run_id;
  -- Conditional fixed feeds must return the body again while another verified
  -- absence is needed. Otherwise an unchanged ETag can strand a first miss.
  if v_inventory and not v_partial and s.family in ('ics_eventsmanager','ics_proximity')
     and v_gone_cand > (v_ap ->> 'gone')::int then
    v_etag := null;
    v_lm := null;
  end if;
  update public.sources set last_success_at = case when v_partial then last_success_at else now() end,
      last_inventory_at = case when v_inventory and not v_partial then now()
                               when s.family in ('ics_eventsmanager','ics_proximity') and not v_partial then null
                               else last_inventory_at end,
      consecutive_failures = case when v_partial then consecutive_failures + 1 else 0 end,
      etag = case when v_partial then etag else v_etag end,
      last_modified = case when v_partial then last_modified else v_lm end,
      content_hash = case when v_partial then content_hash else v_chash end,
      last_month_sweep_at = case when not v_partial and v_sweep in ('month','quarter') then now() else last_month_sweep_at end,
      last_quarter_sweep_at = case when not v_partial and v_sweep = 'quarter' then now() else last_quarter_sweep_at end,
      last_calendar_sweep_failed = case when v_sweep is null then last_calendar_sweep_failed else v_partial and v_sweep in ('month','quarter') end,
      robots_checked_at = case when v_robots then now() else robots_checked_at end,
      robots_hash = coalesce(v_rhash, robots_hash), ai_bots_blocked = coalesce(v_ai, ai_bots_blocked)
    where id = s.id;

  -- 10 geocode budget
  v_geo := private.take_geocode_budget(array(select jsonb_array_elements_text(v_ap -> 'venue_ids'))::uuid[]);
  return jsonb_build_object('run_id', g.run_id, 'status', case when v_partial then 'partial' else 'ok' end, 'new', (v_ap ->> 'new')::int, 'changed', (v_ap ->> 'changed')::int,
                            'gone', (v_ap ->> 'gone')::int, 'invalid', v_inv, 'suppressed', v_sup, 'geocode', v_geo);
end $$;

create or replace function public.svc_issue_run_grants() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.sources; v_token text; v_run uuid; v_out jsonb := '[]'::jsonb;
begin
  for s in
    select * from public.sources x
     where x.enabled and not x.opt_out and x.trust <> 'link_only' and not x.manual_only
       and x.ingest_disposition in ('permitted', 'official_api_only') and x.terms_recheck_at > now()
       and cardinality(x.allowed_methods) > 0
       and (x.next_due_at <= now()
            or (x.force_due_at > now() - interval '24 hours'
                and not exists (select 1 from private.ingest_grants g
                                 where g.source_id = x.id and g.used_at is null and g.expires_at > now())))
     order by x.next_due_at for update skip locked
  loop
    v_token := encode(extensions.gen_random_bytes(32), 'hex');
    v_run := gen_random_uuid();
    insert into private.ingest_grants (token_hash, source_id, run_id, expires_at, force_due_gen)
      values (extensions.digest(v_token, 'sha256'), s.id, v_run, now() + interval '30 minutes',
              case when s.force_due_at > now() - interval '24 hours' then s.force_due_gen end);
    update public.sources set next_due_at = now() + private.cadence_interval(s.cadence) where id = s.id;
    -- A changed reader needs an initial complete inventory. Also refresh the
    -- moving announcement and recurrence horizons even when the bytes stay identical.
    if s.family in ('ics_eventsmanager','ics_proximity')
       and (s.last_inventory_at is null or s.last_inventory_at <= now() - interval '7 days') then
      s.etag := null;
      s.last_modified := null;
    end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('grant', v_token, 'run_id', v_run, 'source', jsonb_build_object(
      'slug', s.slug, 'family', s.family, 'config', s.config, 'allowed_hosts', to_jsonb(s.allowed_hosts),
      'allowed_methods', to_jsonb(s.allowed_methods), 'page_cap', s.page_cap, 'etag', s.etag, 'last_modified', s.last_modified,
      'content_hash', s.content_hash, 'ingest_disposition', s.ingest_disposition, 'terms_recheck_at', s.terms_recheck_at,
      'last_month_sweep_at', s.last_month_sweep_at, 'last_quarter_sweep_at', s.last_quarter_sweep_at,
      'last_calendar_sweep_failed', s.last_calendar_sweep_failed)));
  end loop;
  return jsonb_build_object('grants', v_out);
end $$;

create or replace function public.svc_manual_grant(p_slug text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.sources; v_token text; v_run uuid;
begin
  select * into s from public.sources x where x.slug = p_slug for update;
  if not found or not s.manual_only or not private.source_ingest_permitted(s) or s.next_due_at > now() then
    raise exception 'manual_grant_refused' using errcode = 'P0001';
  end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_run := gen_random_uuid();
  insert into private.ingest_grants (token_hash, source_id, run_id, expires_at, read_request_gen)
    values (extensions.digest(v_token, 'sha256'), s.id, v_run, now() + interval '30 minutes',
            case when s.read_requested_at > now() - interval '7 days' then s.read_request_gen end);
  update public.sources set next_due_at = now() + private.cadence_interval(s.cadence) where id = s.id;
  return jsonb_build_object('grant', v_token, 'run_id', v_run, 'source', jsonb_build_object(
    'slug', s.slug, 'family', s.family, 'config', s.config, 'allowed_hosts', to_jsonb(s.allowed_hosts),
    'allowed_methods', to_jsonb(s.allowed_methods), 'page_cap', s.page_cap, 'ingest_disposition', s.ingest_disposition,
    'terms_recheck_at', s.terms_recheck_at,
      'last_month_sweep_at', s.last_month_sweep_at, 'last_quarter_sweep_at', s.last_quarter_sweep_at,
      'last_calendar_sweep_failed', s.last_calendar_sweep_failed));
end $$;

-- The admin and autopilot stale guards share this predicate. A later partial
-- batch may have applied new facts and must prevent an older held run overwriting them.
do $migration$
declare proc regprocedure; definition text;
  old_predicate constant text := 'r.status in (''anomaly'', ''ok'')';
  new_predicate constant text := 'r.status in (''anomaly'', ''ok'', ''partial'')';
begin
  foreach proc in array array['public.admin_decide_card(uuid,text,text,integer)'::regprocedure,
                              'private.autopilot_decide(text,uuid,text,text)'::regprocedure] loop
    definition := pg_get_functiondef(proc);
    if position(new_predicate in definition) > 0 then continue; end if;
    if position(old_predicate in definition) = 0 then raise exception 'missing stale predicate in %', proc; end if;
    execute replace(definition, old_predicate, new_predicate);
  end loop;
end $migration$;

create or replace function private.expire_held_runs() returns void
language plpgsql security definer set search_path = '' as $$
declare h record; v_fin timestamptz;
begin
  for h in select x.run_id, x.source_id from public.held_runs x where x.status = 'pending' and x.created_at < now() - interval '7 days' for update
  loop
    update public.held_runs set status = 'expired', decided_at = now() where run_id = h.run_id;
    -- A newer applied batch supersedes this hold, including an accepted partial calendar.
    select r.finished_at into v_fin from public.source_runs r where r.id = h.run_id;
    if exists (select 1 from public.source_runs r2 where r2.source_id = h.source_id and r2.status in ('ok','partial') and r2.finished_at > v_fin) then
      update public.review_cards set status = 'closed', decision = 'superseded', decided_at = now()
       where held_run_id = h.run_id and status = 'open';
    else
      update public.review_cards set status = 'closed', decision = 'expired', decided_at = now()
       where held_run_id = h.run_id and status = 'open';
      update public.sources set trust = 'review' where id = h.source_id and trust = 'auto';
    end if;
  end loop;
end $$;

-- Restore the cumulative EXECUTE allowlist after function definitions.
revoke all on all tables    in schema public, private from service_role;
revoke all on all sequences in schema public, private from service_role;
revoke execute on all functions in schema public  from public, anon, authenticated, service_role;
revoke execute on all functions in schema private from public, anon, authenticated, service_role;

grant execute on function public.list_sources_public() to anon, authenticated;
grant execute on function public.list_events(integer) to anon, authenticated;
grant execute on function public.admin_whoami() to authenticated;
grant execute on function public.admin_set_source_enabled(text, boolean) to authenticated;
grant execute on function public.admin_list_sources() to authenticated;
grant execute on function public.admin_set_source_trust(text, text) to authenticated;
grant execute on function public.admin_merge_events(uuid, uuid) to authenticated;
grant execute on function public.admin_queue(text, integer) to authenticated;
grant execute on function public.admin_card_open(uuid) to authenticated;
grant execute on function public.admin_decide_card(uuid, text, text, integer) to authenticated;
grant execute on function public.admin_update_event(uuid, jsonb) to authenticated;
grant execute on function public.admin_set_event_status(uuid, text, text) to authenticated;
grant execute on function public.admin_unlock_field(uuid, text) to authenticated;
grant execute on function public.admin_source_health() to authenticated;
grant execute on function public.admin_add_suppression(text, text, text) to authenticated;
grant execute on function public.admin_log_activity(text, integer) to authenticated;
grant execute on function public.svc_ingest_nonce(text) to service_role;
grant execute on function public.svc_issue_run_grants() to service_role;
grant execute on function public.svc_ingest_batch(text, jsonb, jsonb) to service_role;
grant execute on function public.svc_set_venue_geocode(uuid, double precision, double precision, text) to service_role;
grant execute on function public.svc_cluster_and_publish(integer) to service_role;
grant execute on function public.svc_weekly_report() to service_role;
grant execute on function public.admin_owner_minutes_7d() to authenticated;
grant execute on function public.list_event_pages() to anon, authenticated;
grant execute on function public.api_events_v1(text, text, integer, date, date, text[], text[], integer, text) to anon, authenticated;
grant execute on function public.svc_manual_grant(text) to service_role;
grant execute on function public.admin_set_force_due(text, boolean) to authenticated;
grant execute on function public.admin_set_read_request(text, boolean) to authenticated;
grant execute on function public.admin_jobs(integer) to authenticated;
grant execute on function public.svc_manual_grant_requested(text) to service_role;
grant execute on function public.svc_autopilot_claim(bigint) to service_role;
grant execute on function public.svc_autopilot_mark(bigint, text, text) to service_role;
grant execute on function public.svc_autopilot_state() to service_role;
grant execute on function public.public_nl_enroll_open() to anon, authenticated;
grant execute on function public.public_nl_next_sends() to anon, authenticated;
grant execute on function public.public_nl_latest_picks() to anon, authenticated;
grant execute on function public.admin_nl_stats() to authenticated;
grant execute on function public.svc_nl_subscribe(text, jsonb, text, bytea, bytea) to service_role;
grant execute on function public.svc_nl_outbox_fill(uuid, text) to service_role;
grant execute on function public.svc_nl_challenge_peek(bytea) to service_role;
grant execute on function public.svc_nl_confirm(bytea) to service_role;
grant execute on function public.svc_nl_get_prefs(uuid, integer, timestamptz) to service_role;
grant execute on function public.svc_nl_peek_unsub(uuid, integer) to service_role;
grant execute on function public.svc_nl_set_prefs(uuid, integer, timestamptz, jsonb) to service_role;
grant execute on function public.svc_nl_pause(uuid, integer, timestamptz, integer) to service_role;
grant execute on function public.svc_nl_unsubscribe(uuid, integer, timestamptz, boolean) to service_role;
grant execute on function public.svc_nl_undo(uuid, integer, uuid) to service_role;
grant execute on function public.svc_nl_delete(uuid, integer, timestamptz) to service_role;
grant execute on function public.svc_nl_fresh_link(uuid, integer, bytea) to service_role;
grant execute on function public.svc_nl_suppress(bytea, text) to service_role;
grant execute on function public.svc_nl_worker_begin(uuid) to service_role;
grant execute on function public.svc_nl_outbox_claim(uuid, integer) to service_role;
grant execute on function public.svc_nl_release(uuid) to service_role;
grant execute on function public.svc_nl_prepare(text, uuid) to service_role;
grant execute on function public.svc_nl_mark(text, uuid, text, text, text, integer) to service_role;
grant execute on function public.svc_nl_provider_event(text, text, text, bytea[], text, text) to service_role;
grant execute on function public.svc_nl_budget_reserve(text, text) to service_role;
grant execute on function public.svc_nl_wake_due() to service_role;
grant execute on function public.svc_nl_issue_due() to service_role;
grant execute on function public.svc_nl_materialize(uuid, text) to service_role;
grant execute on function public.svc_nl_issue_claim(uuid, uuid, integer) to service_role;
grant execute on function public.svc_nl_store_payload(text, uuid, text, bytea) to service_role;
grant execute on function public.svc_nl_issue_skip(uuid, text) to service_role;
grant execute on function public.svc_nl_issue_finalize(uuid) to service_role;
grant execute on function public.admin_unmerge_event(uuid) to authenticated;
grant execute on function public.admin_forget_not_duplicate(uuid, uuid) to authenticated;
grant execute on function public.svc_takedown_ack_claim(bigint) to service_role;
grant execute on function public.svc_takedown_ack_mark(bigint, text, text) to service_role;
grant execute on function public.svc_takedown_ack_event(text, text, uuid, text) to service_role;
grant execute on function public.list_regular_nights() to anon, authenticated;
