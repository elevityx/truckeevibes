-- Takedown autopilot T2 (#193, Spec_Takedown_Autopilot §I2/§I3/§P-3..P-5, §T2 2.1 and 2.9): the action log, the mutators (hide, stop a source,
-- fix a field, undo), the resolvers, the re-list check, the site expectation, and the G1 widening in cluster_and_publish.
-- Idempotent: the table is `if not exists`, every function is `create or replace`, the canonical grant block is last.
-- No table or function here is reachable by anon, authenticated or service_role; the runner reads and writes as postgres.
-- Locks: takedown lock pg_advisory_xact_lock(7311046301), then lock_timeout 5 s + the cluster drain lock 7311046001, both inside a block
-- whose lock_not_available handler raises `busy` (P0001), as duplicate_guard_core.sql:516-578 does.

-- 1 Table (staff-only: RLS enabled + forced, no policy, no grant)
create table if not exists private.takedown_actions (
  id bigint generated always as identity primary key,
  request_id bigint not null references private.takedown_requests(id),
  at timestamptz not null default now(),
  day date not null,                                   -- Pacific date of `at` (caps)
  actor text not null check (actor in ('runner', 'owner')),
  kind text not null check (kind in ('hide_event', 'source_rows', 'stop_source', 'recompute', 'fix_event', 'source_issue')),
  rule text check (rule in ('takedown_hide', 'takedown_stop', 'takedown_fix')),
  target text not null check (char_length(target) <= 80),   -- event or source uuid, or 'issue:<n>'
  prev jsonb not null default '{}', new jsonb not null default '{}',
  closed_cards uuid[] not null default '{}',
  undone_at timestamptz, undo_result text check (undo_result ~ '^[a-z_]{1,30}$'));
create index if not exists takedown_actions_req_idx on private.takedown_actions (request_id, id);
create index if not exists takedown_actions_day_idx on private.takedown_actions (day, kind) where undone_at is null;
alter table private.takedown_actions enable row level security; alter table private.takedown_actions force row level security;

-- 2 Small helpers (pure reads)
-- 2.1 takedown_runner_ok: the autopilot switch is on and live.
create or replace function private.takedown_runner_ok() returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from private.autopilot_control c where c.enabled and c.mode = 'live')
$$;

-- 2.2 takedown_survivor: follow merged_into (at most 5 hops) to the surviving event; null for an unknown id.
create or replace function private.takedown_survivor(p_id uuid) returns uuid
language sql stable set search_path = '' as $$
  with recursive ch as (
    select x.id, x.merged_into, 0 as d from public.events x where x.id = p_id
    union all
    select y.id, y.merged_into, ch.d + 1 from ch join public.events y on y.id = ch.merged_into where ch.merged_into is not null and ch.d < 5)
  select ch.id from ch where ch.merged_into is null order by ch.d limit 1
$$;

-- 2.3 takedown_host: the host of an http(s) URL, lower-cased, without a leading www.; null when there is none.
create or replace function private.takedown_host(p_url text) returns text
language sql immutable set search_path = '' as $$
  select nullif(regexp_replace(substring(lower(p_url) from '^https?://([^/?#:@]+)'), '^www\.', ''), '')
$$;

-- 2.4 takedown_same: does the event hold these values? Both sides are serialized by Postgres in this call, so a timestamp written
--     with -08:00 equals the stored +00:00 form and 10 equals 10.00. Unknown keys, non-objects, {} and values that do not cast are false.
create or replace function private.takedown_same(p_e public.events, p_vals jsonb) returns boolean
language plpgsql stable set search_path = '' as $$
declare k text; v_r public.events;
begin
  if jsonb_typeof(p_vals) is distinct from 'object' or p_vals = '{}'::jsonb then return false; end if;
  for k in select jsonb_object_keys(p_vals) loop
    if not (to_jsonb(p_e) ? k) then return false; end if;
  end loop;
  for k in select jsonb_object_keys(p_vals) loop
    v_r := jsonb_populate_record(p_e, jsonb_build_object(k, p_vals -> k));
    if (to_jsonb(v_r) -> k) is distinct from (to_jsonb(p_e) -> k) then return false; end if;
  end loop;
  return true;
exception when others then
  return false;
end $$;

-- 3 apply_event_patch: the body of admin_update_event (queue_admin.sql:118-190) minus the is_admin line. p_decided_by is the journal's
--   decided_by; field_sources values stay 'admin'.
create or replace function private.apply_event_patch(p_event uuid, p_patch jsonb, p_decided_by text) returns void
language plpgsql set search_path = '' as $$
declare
  e public.events; r public.events; v_by text := p_decided_by; k text; v_keys text[];
  v_allowed text[] := array['title', 'summary', 'starts_at', 'ends_at', 'all_day', 'start_date', 'end_date', 'time_known', 'venue_id',
                            'categories', 'price_kind', 'price_min', 'price_max', 'age', 'organizer_url', 'ticket_url'];
  v_cats text[]; v_old jsonb; v_new jsonb; v_old_cats text[];
begin
  if p_decided_by is null or p_decided_by !~ '^(admin:[0-9a-f-]{36}|rule:[a-z_]{1,40})$' then
    raise exception 'invalid_input' using errcode = '22023', detail = 'decided_by';
  end if;
  if jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'invalid_input' using errcode = '22023', detail = 'patch'; end if;
  v_keys := array(select jsonb_object_keys(p_patch));
  if cardinality(v_keys) = 0 then raise exception 'invalid_input' using errcode = '22023', detail = 'patch'; end if;
  foreach k in array v_keys loop
    if k <> all (v_allowed) then raise exception 'invalid_input' using errcode = '22023', detail = 'key'; end if;
  end loop;
  select * into e from public.events x where x.id = p_event for update;
  if not found then raise exception 'not_found' using errcode = 'P0002', detail = 'event'; end if;

  begin
    r := jsonb_populate_record(e, p_patch - 'categories');
    if p_patch ? 'title' and r.title is not null and (r.title ~ '[<>]' or private.has_blocked_term(r.title) or char_length(private.normalize_title(r.title)) < 3) then
      raise exception 'invalid_input' using errcode = '22023', detail = 'title';
    end if;
    if p_patch ? 'summary' and (r.summary ~ '[<>]' or private.has_blocked_term(r.summary)) then
      raise exception 'invalid_input' using errcode = '22023', detail = 'summary';
    end if;
    if (p_patch ?| array['price_min','price_max']) and r.price_min is not null and r.price_max is not null
       and r.price_min > r.price_max then
      raise exception 'invalid_input' using errcode = '22023', detail = 'price';
    end if;
    if (p_patch ?| array['starts_at','ends_at']) and r.ends_at is not null
       and (r.ends_at <= r.starts_at or r.ends_at > r.starts_at + interval '120 days') then
      raise exception 'invalid_input' using errcode = '22023', detail = 'ends_at';
    end if;
    if p_patch ? 'categories' then
      if jsonb_typeof(p_patch -> 'categories') <> 'array' then raise exception 'invalid_input' using errcode = '22023', detail = 'categories'; end if;
      v_cats := array(select distinct c from jsonb_array_elements_text(p_patch -> 'categories') c order by c);
      if exists (select 1 from unnest(v_cats) c where c not in (select k2.slug from public.categories k2)) then
        raise exception 'invalid_input' using errcode = '22023', detail = 'categories';
      end if;
    end if;
    update public.events set title = r.title, summary = r.summary, starts_at = r.starts_at, ends_at = r.ends_at, all_day = r.all_day,
        start_date = r.start_date, end_date = r.end_date, time_known = r.time_known, venue_id = r.venue_id,
        price_kind = r.price_kind, price_min = r.price_min, price_max = r.price_max, age = r.age,
        organizer_url = r.organizer_url, ticket_url = r.ticket_url,
        locked_fields = array(select distinct f from unnest(locked_fields || v_keys) f order by f),
        field_sources = field_sources || (select jsonb_object_agg(f, 'admin'::text) from unnest(v_keys) f)
      where id = e.id;
  exception when data_exception or integrity_constraint_violation then
    if sqlerrm = 'invalid_input' then raise; end if;
    raise exception 'invalid_input' using errcode = '22023', detail = 'patch';
  end;

  if p_patch ? 'categories' then
    v_old_cats := array(select ec.category from public.event_categories ec where ec.event_id = e.id order by ec.category);
    delete from public.event_categories ec where ec.event_id = e.id and ec.category <> all (v_cats);
    insert into public.event_categories (event_id, category) select e.id, c from unnest(v_cats) c on conflict do nothing;
    if v_old_cats is distinct from v_cats then
      insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
        values (e.id, 'categories', to_jsonb(v_old_cats), to_jsonb(v_cats), v_by);
    end if;
  end if;
  foreach k in array v_keys loop
    if k = 'categories' then continue; end if;
    v_old := to_jsonb(e) -> k; v_new := to_jsonb(r) -> k;
    if v_old is distinct from v_new then
      insert into public.event_changes (event_id, field, old_value, new_value, decided_by) values (e.id, k, v_old, v_new, v_by);
    end if;
  end loop;
  perform private.recompute_event(e.id);
end $$;


-- 3.1 admin_update_event: the same behavior as before (is_admin gate, then the shared patch body).
create or replace function public.admin_update_event(p_event uuid, p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.apply_event_patch(p_event, p_patch, 'admin:' || auth.uid()::text);
end $$;

-- 4 Mutators. takedown_hide_one is the shared step of P-3 and P-4 (the caller holds the locks and the event row).
create or replace function private.takedown_hide_one(p_request bigint, p_event uuid, p_rule text, p_actor text) returns integer
language plpgsql set search_path = '' as $$
declare e public.events; v_cards uuid[];
begin
  select * into e from public.events x where x.id = p_event;
  with c as (
    update public.review_cards rc set status = 'closed', decision = 'takedown', decided_at = now(), reason = 'takedown #' || p_request
     where rc.status = 'open' and rc.kind in ('event', 'possible_duplicate') and (rc.event_id = e.id or rc.other_event_id = e.id)
    returning rc.id)
  select coalesce(array_agg(c.id order by c.id), '{}') into v_cards from c;
  insert into private.takedown_actions (request_id, day, actor, kind, rule, target, prev, new, closed_cards)
    values (p_request, (now() at time zone 'America/Los_Angeles')::date, p_actor, 'hide_event', p_rule, e.id::text,
            jsonb_build_object('status', e.status::text, 'reject_reason', e.reject_reason, 'status_by_admin', e.status_by_admin),
            jsonb_build_object('status', 'hidden'), v_cards);
  update public.events set status = 'hidden', status_by_admin = true, reject_reason = 'takedown #' || p_request,
      moderated_by = null, moderated_at = now()
    where id = e.id;
  insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
    values (e.id, 'status', to_jsonb(e.status::text), '"hidden"'::jsonb, 'rule:' || p_rule);
  return case when e.status = 'published' then 1 else 0 end;
end $$;

-- 4.1 takedown_hide (§P-3)
create or replace function private.takedown_hide(p_request bigint, p_events uuid[], p_by text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r private.takedown_requests; e public.events; v_sids uuid[]; v_live uuid[] := '{}'; v_already uuid[] := '{}';
  v_day date := (now() at time zone 'America/Los_Angeles')::date; v_sender text; v_n_sender int; v_n_day int; v_drop int := 0;
begin
  if p_by is null or p_by not in ('runner', 'owner') or p_events is null or cardinality(p_events) not between 1 and 25 then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(7311046301);
  begin
    perform set_config('lock_timeout', '5s', true); perform pg_advisory_xact_lock(7311046001);
    select * into r from private.takedown_requests x where x.id = p_request for update;
    if not found then return jsonb_build_object('result', 'no_request'); end if;
    if p_by = 'runner' and not private.takedown_runner_ok() then return jsonb_build_object('result', 'off'); end if;
    v_sids := array(select distinct s from (select private.takedown_survivor(x) as s from unnest(p_events) x) q where s is not null order by s);
    for e in select * from public.events x where x.id = any (v_sids) order by x.id for update loop
      if e.status in ('published', 'pending', 'unlisted', 'cancelled') then v_live := v_live || e.id; else v_already := v_already || e.id; end if;
    end loop;
    if p_by = 'runner' then
      v_sender := lower(coalesce(r.header_from, r.envelope_from, ''));
      select count(*) into v_n_sender from private.takedown_actions a join private.takedown_requests q on q.id = a.request_id
       where a.kind = 'hide_event' and a.rule = 'takedown_hide' and a.actor = 'runner' and a.day = v_day and a.undone_at is null
         and lower(coalesce(q.header_from, q.envelope_from, '')) = v_sender;
      select count(*) into v_n_day from private.takedown_actions a
       where a.kind = 'hide_event' and a.rule = 'takedown_hide' and a.actor = 'runner' and a.day = v_day and a.undone_at is null;
      if v_n_sender + cardinality(v_live) > 3 then return jsonb_build_object('result', 'cap_sender'); end if;
      if v_n_day + cardinality(v_live) > 10 then return jsonb_build_object('result', 'cap_day'); end if;
    end if;
    for e in select * from public.events x where x.id = any (v_live) order by x.id loop
      v_drop := v_drop + private.takedown_hide_one(r.id, e.id, 'takedown_hide', p_by);
    end loop;
    update private.takedown_requests set site_drop = site_drop + v_drop,
        site_state = case when cardinality(v_live) > 0 then 'pending' else site_state end, updated_at = now()
      where id = r.id;
    return jsonb_build_object('result', 'ok', 'hidden', to_jsonb(v_live), 'already', to_jsonb(v_already), 'drop', v_drop);
  exception when lock_not_available then
    raise exception 'busy' using errcode = 'P0001';
  end;
end $$;

-- 4.2 takedown_stop_source (§P-4)
create or replace function private.takedown_stop_source(p_request bigint, p_source uuid, p_by text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r private.takedown_requests; s public.sources; e public.events; v_live uuid[]; v_all uuid[]; v_targets uuid[] := '{}'; v_others uuid[];
  v_status jsonb; v_prev_rows jsonb; v_drop int := 0; v_day date := (now() at time zone 'America/Los_Angeles')::date; v_id uuid;
begin
  if p_by is null or p_by not in ('runner', 'owner') then raise exception 'invalid_input' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(7311046301);
  begin
    perform set_config('lock_timeout', '5s', true); perform pg_advisory_xact_lock(7311046001);
    select * into r from private.takedown_requests x where x.id = p_request for update;
    if not found then return jsonb_build_object('result', 'no_request'); end if;
    if p_by = 'runner' and not private.takedown_runner_ok() then return jsonb_build_object('result', 'off'); end if;
    select * into s from public.sources x where x.id = p_source for update;
    if not found then return jsonb_build_object('result', 'no_source'); end if;
    v_live := array(select distinct ev.id from public.source_events se join public.events ev on ev.id = se.cluster_id
                     where se.source_id = s.id and se.source_status <> 'gone' and ev.merged_into is null
                       and ev.status in ('published', 'pending', 'unlisted', 'cancelled') order by ev.id);
    if p_by = 'runner' then
      if s.class::text not in ('organizer', 'venue', 'municipal') then return jsonb_build_object('result', 'wide_class'); end if;
      if cardinality(v_live) > 25 then return jsonb_build_object('result', 'too_wide'); end if;
      if (r.resolved #>> '{source,how}') is distinct from 'host' or (r.resolved #>> '{source,source_id}') is distinct from p_source::text then
        return jsonb_build_object('result', 'not_by_host');
      end if;
      if exists (select 1 from private.takedown_actions a where a.kind = 'stop_source' and a.actor = 'runner' and a.day = v_day and a.undone_at is null) then
        return jsonb_build_object('result', 'cap_stop');
      end if;
    end if;
    -- 1 the source off and opted out
    insert into private.takedown_actions (request_id, day, actor, kind, rule, target, prev, new)
      values (r.id, v_day, p_by, 'stop_source', 'takedown_stop', s.id::text,
              jsonb_build_object('enabled', s.enabled, 'opt_out', s.opt_out), jsonb_build_object('enabled', false, 'opt_out', true));
    update public.sources set enabled = false, opt_out = true where id = s.id;
    -- 2 its listings are gone
    v_all := array(select distinct se.cluster_id from public.source_events se where se.source_id = s.id and se.cluster_id is not null order by 1);
    select coalesce(jsonb_agg(jsonb_build_object('id', se.id, 'source_status', se.source_status, 'needs_cluster', se.needs_cluster) order by se.id), '[]'::jsonb)
      into v_prev_rows from public.source_events se where se.source_id = s.id and (se.source_status <> 'gone' or se.needs_cluster);
    if jsonb_array_length(v_prev_rows) > 0 then
      insert into private.takedown_actions (request_id, day, actor, kind, rule, target, prev, new)
        values (r.id, v_day, p_by, 'source_rows', 'takedown_stop', s.id::text, v_prev_rows, jsonb_build_object('source_status', 'gone', 'needs_cluster', false));
      update public.source_events set source_status = 'gone', needs_cluster = false
       where source_id = s.id and (source_status <> 'gone' or needs_cluster);
    end if;
    -- 3 the events to hide
    if s.class::text in ('organizer', 'venue', 'municipal') then
      v_targets := v_live;
    else
      v_targets := array(select ev.id from public.events ev
                          where ev.id = any (v_all) and ev.merged_into is null and ev.status in ('published', 'pending', 'unlisted', 'cancelled')
                            and not exists (select 1 from public.source_events z where z.cluster_id = ev.id and z.source_status <> 'gone')
                          order by ev.id);
    end if;
    for e in select * from public.events x where x.id = any (v_targets) order by x.id for update loop
      v_drop := v_drop + private.takedown_hide_one(r.id, e.id, 'takedown_stop', p_by);
    end loop;
    -- 4 the others are recomputed from what is left
    v_others := array(select ev.id from public.events ev where ev.id = any (v_all) and ev.merged_into is null and ev.id <> all (v_targets) order by ev.id);
    if cardinality(v_others) > 0 then
      select jsonb_object_agg(ev.id::text, ev.status::text) into v_status from public.events ev where ev.id = any (v_others);
      insert into private.takedown_actions (request_id, day, actor, kind, rule, target, prev, new)
        values (r.id, v_day, p_by, 'recompute', 'takedown_stop', s.id::text,
                jsonb_build_object('ids', to_jsonb(v_others), 'status', v_status), '{}'::jsonb);
      foreach v_id in array v_others loop
        perform private.recompute_event(v_id);
        if (v_status ->> v_id::text) = 'published' and (select ev.status from public.events ev where ev.id = v_id) <> 'published' then
          v_drop := v_drop + 1;
        end if;
      end loop;
    end if;
    update private.takedown_requests set site_state = 'pending', site_drop = site_drop + v_drop, updated_at = now() where id = r.id;
    return jsonb_build_object('result', 'ok', 'hidden', to_jsonb(v_targets), 'recomputed', to_jsonb(v_others), 'drop', v_drop);
  exception when lock_not_available then
    raise exception 'busy' using errcode = 'P0001';
  end;
end $$;

-- 4.3 takedown_fix (§I3). p_expected is parsed.fix_old for `takedown ok` and null for `takedown set`.
create or replace function private.takedown_fix(p_request bigint, p_event uuid, p_patch jsonb, p_expected jsonb, p_by text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r private.takedown_requests; e public.events; e2 public.events; k text; v_keys text[];
  v_allowed constant text[] := array['starts_at', 'ends_at', 'all_day', 'start_date', 'end_date', 'time_known', 'price_kind', 'price_min',
                                     'price_max', 'title', 'organizer_url', 'ticket_url'];
  v_vals jsonb; v_locked jsonb; v_fs jsonb; v_new jsonb;
begin
  if p_by is null or p_by not in ('runner', 'owner') then raise exception 'invalid_input' using errcode = '22023'; end if;
  if jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'invalid_input' using errcode = '22023', detail = 'patch'; end if;
  v_keys := array(select jsonb_object_keys(p_patch) order by 1);
  if cardinality(v_keys) = 0 then raise exception 'invalid_input' using errcode = '22023', detail = 'patch'; end if;
  foreach k in array v_keys loop
    if k <> all (v_allowed) then raise exception 'invalid_input' using errcode = '22023', detail = 'key'; end if;
  end loop;
  if p_expected is not null then
    if jsonb_typeof(p_expected) is distinct from 'object' then raise exception 'invalid_input' using errcode = '22023', detail = 'expected'; end if;
    if array(select jsonb_object_keys(p_expected) order by 1) is distinct from v_keys then
      raise exception 'invalid_input' using errcode = '22023', detail = 'expected';
    end if;
  end if;
  perform pg_advisory_xact_lock(7311046301);
  begin
    perform set_config('lock_timeout', '5s', true); perform pg_advisory_xact_lock(7311046001);
    select * into r from private.takedown_requests x where x.id = p_request for update;
    if not found then return jsonb_build_object('result', 'no_request'); end if;
    if p_by = 'runner' then return jsonb_build_object('result', 'forbidden'); end if;
    select * into e from public.events x where x.id = p_event for update;
    if not found then raise exception 'not_found' using errcode = 'P0002', detail = 'event'; end if;
    if p_expected is not null and not private.takedown_same(e, p_expected) then return jsonb_build_object('result', 'changed'); end if;
    select jsonb_object_agg(q.k, to_jsonb(e) -> q.k), jsonb_object_agg(q.k, q.k = any (e.locked_fields)), jsonb_object_agg(q.k, e.field_sources -> q.k)
      into v_vals, v_locked, v_fs from unnest(v_keys) q(k);
    perform private.apply_event_patch(e.id, p_patch, 'rule:takedown_fix');
    select * into e2 from public.events x where x.id = e.id;
    select jsonb_object_agg(q.k, to_jsonb(e2) -> q.k) into v_new from unnest(v_keys) q(k);
    insert into private.takedown_actions (request_id, day, actor, kind, rule, target, prev, new)
      values (r.id, (now() at time zone 'America/Los_Angeles')::date, p_by, 'fix_event', 'takedown_fix', e.id::text,
              jsonb_build_object('values', v_vals, 'locked', v_locked, 'field_sources', v_fs), v_new);
    update private.takedown_requests set site_state = 'pending', updated_at = now() where id = r.id;
    return jsonb_build_object('result', 'ok');
  exception when lock_not_available then
    raise exception 'busy' using errcode = 'P0001';
  end;
end $$;

-- 4.4 takedown_record_issue: a source suggestion filed as a GitHub issue (the undo lists it so the CLI can close it)
create or replace function private.takedown_record_issue(p_request bigint, p_issue integer, p_host text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_issue is null or p_issue < 1 or p_host is null or p_host !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(7311046301);
  insert into private.takedown_actions (request_id, day, actor, kind, rule, target, new)
    values (p_request, (now() at time zone 'America/Los_Angeles')::date, 'runner', 'source_issue', null, 'issue:' || p_issue,
            jsonb_build_object('host', p_host));
end $$;

-- 4.5 takedown_undo (§P-5): newest first; owner only
create or replace function private.takedown_undo(p_request bigint, p_by text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r private.takedown_requests; a private.takedown_actions; e public.events; c public.review_cards; v_row jsonb;
  v_to_recompute uuid[] := '{}'; v_reverted int := 0; v_conflicts jsonb := '[]'::jsonb; v_issues jsonb := '[]'::jsonb; v_changed boolean := false;
  v_by text; v_at timestamptz; v_id uuid; v_result text; v_open_cards uuid[];
begin
  if p_by is distinct from 'owner' then raise exception 'forbidden' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(7311046301);
  begin
    perform set_config('lock_timeout', '5s', true); perform pg_advisory_xact_lock(7311046001);
    select * into r from private.takedown_requests x where x.id = p_request for update;
    if not found then
      return jsonb_build_object('result', 'no_request', 'reverted', 0, 'conflicts', '[]'::jsonb, 'recomputed', 0, 'issues', '[]'::jsonb);
    end if;
    for a in select * from private.takedown_actions x where x.request_id = r.id and x.undone_at is null order by x.id desc for update loop
      v_result := 'reverted';
      if a.kind = 'hide_event' then
        select * into e from public.events x where x.id = a.target::uuid for update;
        v_by := null; v_at := null;
        if found then
          select ec.decided_by, ec.at into v_by, v_at from public.event_changes ec
           where ec.event_id = e.id and ec.field = 'status' order by ec.at desc, ec.id desc limit 1;
        end if;
        if e.id is not null and e.status = 'hidden' and e.reject_reason = 'takedown #' || r.id
           and v_by = 'rule:' || a.rule and v_at = a.at then
          update public.events set status = (a.prev ->> 'status')::public.event_status, reject_reason = a.prev ->> 'reject_reason',
              status_by_admin = (a.prev ->> 'status_by_admin')::boolean
            where id = e.id;
          insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
            values (e.id, 'status', '"hidden"'::jsonb, to_jsonb(a.prev ->> 'status'), 'rule:takedown_undo');
          for c in select * from public.review_cards x where x.id = any (a.closed_cards) and x.status = 'closed' and x.decision = 'takedown'
                    order by x.created_at, x.id loop
            update public.review_cards o set status = 'open', decision = null, decided_at = null, reason = null
             where o.id = c.id
               and not exists (select 1 from public.review_cards z
                                where z.status = 'open' and z.kind = c.kind
                                  and ((c.kind = 'event' and z.event_id = c.event_id)
                                       or (c.kind = 'possible_duplicate'
                                           and least(z.event_id, z.other_event_id) = least(c.event_id, c.other_event_id)
                                           and greatest(z.event_id, z.other_event_id) = greatest(c.event_id, c.other_event_id))));
          end loop;
          v_to_recompute := v_to_recompute || e.id;
          v_reverted := v_reverted + 1; v_changed := true;
        else
          v_conflicts := v_conflicts || jsonb_build_object('kind', a.kind, 'target', a.target, 'why', 'changed_since');
          v_result := 'conflict';
        end if;
      elsif a.kind = 'source_rows' then
        for v_row in select x from jsonb_array_elements(a.prev) x loop
          update public.source_events set source_status = v_row ->> 'source_status', needs_cluster = (v_row ->> 'needs_cluster')::boolean
           where id = (v_row ->> 'id')::uuid and source_status = 'gone';
          if not found then
            v_conflicts := v_conflicts || jsonb_build_object('kind', a.kind, 'target', v_row ->> 'id', 'why', 'row_gone');
            v_result := 'conflict';
          end if;
        end loop;
        if v_result = 'reverted' then v_reverted := v_reverted + 1; v_changed := true; end if;
      elsif a.kind = 'stop_source' then
        update public.sources set opt_out = (a.prev ->> 'opt_out')::boolean where id = a.target::uuid;
        begin
          update public.sources set enabled = (a.prev ->> 'enabled')::boolean where id = a.target::uuid;
          v_reverted := v_reverted + 1; v_changed := true;
        exception when sqlstate '23514' then
          v_conflicts := v_conflicts || jsonb_build_object('kind', a.kind, 'target', a.target, 'why', 'source_not_permitted');
          v_result := 'conflict';
        end;
      elsif a.kind = 'recompute' then
        v_to_recompute := v_to_recompute || array(select jsonb_array_elements_text(a.prev -> 'ids')::uuid);
      elsif a.kind = 'fix_event' then
        select * into e from public.events x where x.id = a.target::uuid for update;
        if found and private.takedown_same(e, a.new) then
          begin
            perform private.apply_event_patch(e.id, a.prev -> 'values', 'rule:takedown_undo');
            update public.events set
              locked_fields = array(select f from unnest(locked_fields) f
                                     where f not in (select l.k from jsonb_each(a.prev -> 'locked') l(k, v) where l.v = 'false'::jsonb) order by f),
              field_sources = (field_sources - array(select s.k from jsonb_each(a.prev -> 'field_sources') s(k, v) where s.v = 'null'::jsonb))
                              || jsonb_strip_nulls(a.prev -> 'field_sources')
             where id = e.id;
            v_reverted := v_reverted + 1; v_changed := true;
          exception when sqlstate '22023' then
            v_conflicts := v_conflicts || jsonb_build_object('kind', a.kind, 'target', a.target, 'why', 'not_valid');
            v_result := 'conflict';
          end;
        else
          v_conflicts := v_conflicts || jsonb_build_object('kind', a.kind, 'target', a.target, 'why', 'changed_since');
          v_result := 'conflict';
        end if;
      elsif a.kind = 'source_issue' then
        v_issues := v_issues || to_jsonb(substring(a.target from '^issue:([0-9]+)$')::int);
        v_result := 'issue';
      end if;
      update private.takedown_actions set undone_at = now(), undo_result = v_result where id = a.id;
    end loop;
    v_to_recompute := array(select distinct ev.id from public.events ev where ev.id = any (v_to_recompute) and ev.merged_into is null order by ev.id);
    -- recompute_event closes an open event card of an auto-published event (decision auto_published); an undo restores the queue as it was,
    -- so the event cards that were open before the recompute are reopened when it closed them just now.
    v_open_cards := array(select rc.id from public.review_cards rc where rc.kind = 'event' and rc.status = 'open' and rc.event_id = any (v_to_recompute));
    foreach v_id in array v_to_recompute loop
      perform private.recompute_event(v_id);
    end loop;
    for c in select * from public.review_cards x where x.id = any (v_open_cards) and x.status = 'closed' and x.decision = 'auto_published'
                and x.decided_at = now() order by x.created_at, x.id loop
      update public.review_cards o set status = 'open', decision = null, decided_at = null
       where o.id = c.id and not exists (select 1 from public.review_cards z where z.status = 'open' and z.kind = 'event' and z.event_id = c.event_id);
    end loop;
    update private.takedown_requests set state = 'restored', site_drop = 0,
        site_state = case when v_changed then 'pending' else site_state end, updated_at = now()
      where id = r.id;
    return jsonb_build_object('reverted', v_reverted, 'conflicts', v_conflicts, 'recomputed', cardinality(v_to_recompute), 'issues', v_issues);
  exception when lock_not_available then
    raise exception 'busy' using errcode = 'P0001';
  end;
end $$;

-- 5 Read-only resolvers and checks
-- 5.1 takedown_site_expect: what the public site must show for the events a request touched (hidden or fixed, undone or not).
--     feed = the id is in list_events(120) (what build-snapshot writes to /data/events.json); page = the slug is in list_event_pages().
create or replace function private.takedown_site_expect(p_request bigint) returns jsonb
language plpgsql stable set search_path = '' as $$
declare v_ids uuid[]; v_feed uuid[]; v_pages text[];
begin
  v_ids := array(select distinct private.takedown_survivor(a.target::uuid) from private.takedown_actions a
                  where a.request_id = p_request and a.kind in ('hide_event', 'fix_event'));
  if cardinality(v_ids) = 0 then return '[]'::jsonb; end if;
  v_feed := array(select l.id from public.list_events(120) l);
  v_pages := array(select p ->> 'slug' from jsonb_array_elements(coalesce(public.list_event_pages() -> 'pages', '[]'::jsonb)) p);
  return coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'slug', e.slug, 'feed', e.id = any (v_feed), 'page', e.slug = any (v_pages)) order by e.slug)
                     from public.events e where e.id = any (v_ids)), '[]'::jsonb);
end $$;

-- 5.2 takedown_resolve_events: slugs the mail linked, then title/date/host hints, against the live events
create or replace function private.takedown_resolve_events(p_slugs text[], p_hints jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_linked jsonb := '[]'::jsonb; v_unknown jsonb := '[]'::jsonb; v_prop jsonb := '[]'::jsonb; v_amb jsonb := '[]'::jsonb; v_none jsonb := '[]'::jsonb;
  v_slug text; v_sid uuid; e public.events; h jsonb; v_idx int; v_title text; v_date date; v_host text; v_nt text; v_n int; v_c record;
begin
  if p_hints is not null and (jsonb_typeof(p_hints) <> 'array' or jsonb_array_length(p_hints) > 10) then
    raise exception 'invalid_input' using errcode = '22023', detail = 'hints';
  end if;
  for v_slug in select s from unnest(coalesce(p_slugs, '{}')) with ordinality t(s, o) order by o loop
    select x.id into v_sid from public.events x where x.slug = v_slug;
    if v_sid is null then v_unknown := v_unknown || to_jsonb(v_slug); continue; end if;
    select * into e from public.events x where x.id = private.takedown_survivor(v_sid);
    if e.id is null then v_unknown := v_unknown || to_jsonb(v_slug); continue; end if;
    v_linked := v_linked || jsonb_build_object('slug', v_slug, 'event_id', e.id, 'event_slug', e.slug, 'status', e.status::text,
                                               'live', e.status in ('published', 'pending', 'unlisted', 'cancelled'));
  end loop;
  for h in select x from jsonb_array_elements(coalesce(p_hints, '[]'::jsonb)) x order by (x ->> 'idx')::int loop
    v_idx := (h ->> 'idx')::int;
    v_title := nullif(left(h ->> 'title_hint', 80), '');
    v_host := private.takedown_host('https://' || nullif(h ->> 'host', ''));
    if h ->> 'date_hint' is not null and (h ->> 'date_hint') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'invalid_input' using errcode = '22023', detail = 'date_hint';
    end if;
    v_date := (h ->> 'date_hint')::date;
    v_nt := case when v_title is null then null else private.normalize_title(v_title) end;
    if v_date is null or (v_nt is null and v_host is null) then v_none := v_none || to_jsonb(v_idx); continue; end if;
    select count(*) as n, (array_agg(q.id order by q.id))[1] as id, (array_agg(q.slug order by q.id))[1] as slug,
           coalesce((array_agg(q.by_title order by q.id))[1], false) as by_title
      into v_c
      from (select ev.id, ev.slug, (v_nt is not null and extensions.similarity(ev.normalized_title, v_nt) >= 0.6) as by_title,
                   (v_host is not null and (private.takedown_host(ev.organizer_url) = v_host or private.takedown_host(ev.ticket_url) = v_host)) as by_host
              from public.events ev
             where ev.merged_into is null and ev.status in ('published', 'pending', 'unlisted', 'cancelled')
               and ev.start_day between v_date - 1 and v_date + 1) q
     where q.by_title or q.by_host;
    v_n := v_c.n;
    if v_n = 0 then v_none := v_none || to_jsonb(v_idx);
    elsif v_n > 1 then v_amb := v_amb || to_jsonb(v_idx);
    else
      v_prop := v_prop || jsonb_build_object('idx', v_idx, 'event_id', v_c.id, 'event_slug', v_c.slug,
                                             'how', case when v_c.by_title then 'title' else 'host' end);
    end if;
  end loop;
  return jsonb_build_object('linked', v_linked, 'unknown', v_unknown, 'proposals', v_prop, 'ambiguous', v_amb, 'none', v_none);
end $$;

-- 5.3 takedown_resolve_source: a source by exact host (www. stripped; allowed_hosts and the homepage host), else by name
--     (exact, then trigram >= 0.6 with a lead of 0.15 over the next one).
create or replace function private.takedown_resolve_source(p_hosts text[], p_name text) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_hosts text[]; v_ids uuid[]; v_how text := 'none'; v_id uuid; s public.sources; v_live int; v_top record; v_next numeric;
begin
  v_hosts := array(select distinct private.takedown_host('https://' || x) from unnest(coalesce(p_hosts, '{}')) x where x is not null);
  if cardinality(v_hosts) > 0 then
    v_ids := array(select distinct x.id from public.sources x
                    where private.takedown_host(x.homepage_url) = any (v_hosts)
                       or exists (select 1 from unnest(x.allowed_hosts) a where regexp_replace(lower(a), '^www\.', '') = any (v_hosts)));
    if cardinality(v_ids) = 1 then v_how := 'host'; v_id := v_ids[1]; end if;
  end if;
  if v_how = 'none' and nullif(btrim(p_name), '') is not null then
    v_ids := array(select x.id from public.sources x where lower(x.name) = lower(btrim(p_name)));
    if cardinality(v_ids) = 1 then v_how := 'name'; v_id := v_ids[1];
    elsif cardinality(v_ids) > 1 then v_how := 'ambiguous';
    else
      select x.id, extensions.similarity(lower(x.name), lower(btrim(p_name))) as sim into v_top
        from public.sources x order by 2 desc, x.id limit 1;
      if v_top.sim >= 0.6 then
        select extensions.similarity(lower(x.name), lower(btrim(p_name))) into v_next
          from public.sources x where x.id <> v_top.id order by 1 desc limit 1;
        if v_next is null or v_top.sim - v_next >= 0.15 then v_how := 'name'; v_id := v_top.id; else v_how := 'ambiguous'; end if;
      end if;
    end if;
  end if;
  if v_id is null then
    return jsonb_build_object('how', v_how, 'source_id', null, 'slug', null, 'class', null, 'live_events', null, 'enabled', null);
  end if;
  select * into s from public.sources x where x.id = v_id;
  select count(distinct ev.id) into v_live from public.source_events se join public.events ev on ev.id = se.cluster_id
   where se.source_id = s.id and se.source_status <> 'gone' and ev.merged_into is null and ev.status in ('published', 'pending', 'unlisted', 'cancelled');
  return jsonb_build_object('how', v_how, 'source_id', s.id, 'slug', s.slug, 'class', s.class::text, 'live_events', v_live, 'enabled', s.enabled);
end $$;

-- 5.4 takedown_relist_check: pending events that look like a re-list of something taken down (same day and identical normalized title as a
--     not-undone hide, or an organizer/ticket host that belongs to a source with a not-undone stop)
create or replace function private.takedown_relist_check(p_ids uuid[]) returns table(event_id uuid, request_id bigint)
language sql stable set search_path = '' as $$
  select e.id as event_id, a.request_id as request_id
    from public.events e
    join private.takedown_actions a on a.kind = 'hide_event' and a.undone_at is null
    join public.events t on t.id::text = a.target
   where e.id = any (p_ids) and e.status = 'pending' and e.merged_into is null
     and t.id <> e.id and t.start_day = e.start_day and t.normalized_title = e.normalized_title
  union
  select e.id, a.request_id
    from public.events e
    join private.takedown_actions a on a.kind = 'stop_source' and a.undone_at is null
    join public.sources s on s.id::text = a.target
    cross join lateral (select array(select regexp_replace(lower(x), '^www\.', '') from unnest(s.allowed_hosts) x)
                               || array[private.takedown_host(s.homepage_url)] as hs) h
   where e.id = any (p_ids) and e.status = 'pending' and e.merged_into is null
     and (private.takedown_host(e.organizer_url) = any (h.hs) or private.takedown_host(e.ticket_url) = any (h.hs))
$$;

-- 6 cluster_and_publish: verbatim from 20261203000600_duplicate_guard_sweep.sql:217-322 except the G1 predicate (Spec §T2 2.9).
create or replace function private.cluster_and_publish(p_limit int) returns jsonb
language plpgsql set search_path = '' as $$
declare
  se public.source_events; src public.sources; best record; v_new uuid; v_area text; v_lat double precision; v_lng double precision;
  v_twin uuid; v_join uuid; v_vu uuid; v_vu_n int;   -- D1/D2: v_join, v_vu, v_vu_n
  v_changed boolean := false; v_processed int := 0; v_remaining int; v_region uuid := private.region_id();
begin
  perform pg_advisory_xact_lock(7311046001);   -- cluster drain lock (A5-2); held to commit, re-entrant inside one transaction
  for se in select * from public.source_events x where x.needs_cluster order by x.id limit least(greatest(coalesce(p_limit, 500), 1), 500)
              for update skip locked
  loop
    v_processed := v_processed + 1;
    select * into src from public.sources s where s.id = se.source_id;
    if src.trust = 'link_only' then
      update public.source_events set needs_cluster = false where id = se.id;
      continue;
    end if;
    if se.cluster_id is null then
      select v.area, v.lat, v.lng into v_area, v_lat, v_lng from public.venues v where v.id = se.venue_id;
      -- A12 begin: a TTUSD item joins only an exact-key twin (private.ttusd_twin); it never uses similarity or the 30-minute window.
      if src.slug like 'ttusd-%' then
        v_twin := private.ttusd_twin(se);
        if v_twin is not null then
          update public.source_events set cluster_id = v_twin where id = se.id;
          se.cluster_id := v_twin;
        else
            insert into public.events (region_id, title, summary, starts_at, ends_at, all_day, start_date, end_date, time_known, venue_id,
                area, price_kind, price_min, price_max, age, organizer_url, ticket_url, series_id, status, origin)
              values (v_region, se.title, 'Details on the organizer''s site.', se.starts_at, se.ends_at, se.all_day, se.start_date,
                      se.end_date, se.time_known, se.venue_id, v_area, se.price_kind, se.price_min, se.price_max, se.age, se.url,
                      se.ticket_url, se.series_id, 'pending', 'ingest')
              returning id into v_new;
            update public.source_events set cluster_id = v_new where id = se.id;
            se.cluster_id := v_new;
        end if;
      else
      -- A12 end
      select e.id, e.normalized_title, extensions.similarity(e.normalized_title, se.normalized_title) as sim into best
        from public.events e left join public.venues ev on ev.id = e.venue_id
       where e.merged_into is null and e.start_day = se.start_day
         and ev.area is not distinct from v_area   -- D1: the venue's live area, not the event's cached copy (stale after a late geocode)
         and (e.venue_id = se.venue_id or private.dist_m(ev.lat, ev.lng, v_lat, v_lng) <= 150)
         and ((e.all_day and se.all_day) or abs(extract(epoch from e.starts_at - se.starts_at)) <= 1800)
         -- G1 (A1-P1): listed rows only, except a row a PERSON hid or rejected at the same venue with an identical title
         --   (newest status journal row admin:%), so a re-list of it stays hidden. Autopilot (rule:autopilot_*) and notice
         --   (rule:notice) hides, and rows at another venue within 150 m, never take the join.
         --   T2 (#193): or a takedown (rule:takedown_hide / rule:takedown_stop; never rule:takedown_undo).
         and (e.status in ('pending', 'published')
              or (e.status in ('hidden', 'rejected') and e.status_by_admin
                  and e.venue_id = se.venue_id and e.normalized_title = se.normalized_title
                  and (select (ec.decided_by like 'admin:%' or ec.decided_by in ('rule:takedown_hide', 'rule:takedown_stop'))
                         from public.event_changes ec where ec.event_id = e.id and ec.field = 'status'
                        order by ec.at desc, ec.id desc limit 1)))
         -- G2: never pair a negated title with a plain one ("No Live Music Tonight" / "Live Music"): no join, no card
         and private.dedupe_negated(e.normalized_title) = private.dedupe_negated(se.normalized_title)
       order by case when e.status in ('pending', 'published') and e.normalized_title = se.normalized_title then 0  -- G1 rank:
                     when e.status in ('hidden', 'rejected') then 1     -- the person-hidden identical title (arm above) beats
                     else 2 end,                                        -- any other listed neighbor
                sim desc, e.created_at, e.id limit 1;
      v_join := null;
      if found and (best.sim >= 0.6
                    or (private.token_contained(best.normalized_title, se.normalized_title)        -- G3: containment needs >= 3 words,
                        and least(private.word_count(best.normalized_title), private.word_count(se.normalized_title)) >= 3)) then  -- checked HERE only
        v_join := best.id;
      else
        -- D2 begin: venue-unknown join. When this copy or an existing event has no venue, the place rules above can never match.
        -- Same normalized title (>= 4 words), exact start, a listed live non-TTUSD event, and exactly one such event.
        select (array_agg(e.id order by e.id))[1], count(*) into v_vu, v_vu_n
          from public.events e
         where e.merged_into is null and e.start_day = se.start_day
           and (se.venue_id is null or e.venue_id is null)
           and e.normalized_title = se.normalized_title
           and cardinality(regexp_split_to_array(btrim(se.normalized_title), '\s+')) >= 4
           and e.status in ('pending', 'published')
           and ((e.all_day and se.all_day and e.end_date is not distinct from se.end_date)
                or (not e.all_day and not se.all_day and e.starts_at = se.starts_at))
           and exists (select 1 from public.source_events z where z.cluster_id = e.id and z.source_status = 'live')
           and not exists (select 1 from public.source_events z join public.sources zs on zs.id = z.source_id
                            where z.cluster_id = e.id and zs.slug like 'ttusd-%');
        if v_vu_n = 1 then v_join := v_vu; end if;
        -- D2 end
      end if;
      if v_join is not null then
        update public.source_events set cluster_id = v_join where id = se.id;
        se.cluster_id := v_join;
      else
        insert into public.events (region_id, title, summary, starts_at, ends_at, all_day, start_date, end_date, time_known, venue_id,
            area, price_kind, price_min, price_max, age, organizer_url, ticket_url, series_id, status, origin)
          values (v_region, se.title, 'Details on the organizer''s site.', se.starts_at, se.ends_at, se.all_day, se.start_date,
                  se.end_date, se.time_known, se.venue_id, v_area, se.price_kind, se.price_min, se.price_max, se.age, se.url,
                  se.ticket_url, se.series_id, 'pending', 'ingest')
          returning id into v_new;
        update public.source_events set cluster_id = v_new where id = se.id;
        se.cluster_id := v_new;
        if best.id is not null and best.sim between 0.45 and 0.6 then
          insert into public.review_cards (kind, event_id, other_event_id, source_id, match)      -- G4: never stacks, never rolls back a drain
            values ('possible_duplicate', v_new, best.id, se.source_id, left('ingest · title ' || round(best.sim::numeric, 2), 80))
            on conflict do nothing;
        end if;
      end if;
      end if;   -- A12
    end if;
    v_changed := private.recompute_event(se.cluster_id) or v_changed;
    update public.source_events set needs_cluster = false where id = se.id;
  end loop;
  select count(*) into v_remaining from public.source_events x where x.needs_cluster;
  return jsonb_build_object('processed', v_processed, 'remaining', v_remaining, 'public_changed', v_changed);
end $$;

-- 7 Grants: the canonical block verbatim from 20261203000600_duplicate_guard_sweep.sql (2.6 Grants to EOF); T2 adds no grant line.
-- 2.6 Grants: S1's cumulative block verbatim (20261203000500_duplicate_guard_core.sql:654-724), including admin_unmerge_event and admin_forget_not_duplicate.
-- 9 Grants (cumulative): deny everything, then the exact cumulative allowlist (N2 block + the six N3 svc_nl_* RPCs).
revoke all on all tables    in schema public, private from service_role;
revoke all on all sequences in schema public, private from service_role;
revoke execute on all functions in schema public  from public, anon, authenticated, service_role;
revoke execute on all functions in schema private from public, anon, authenticated, service_role;

grant execute on function public.list_sources_public() to anon, authenticated;
grant execute on function public.list_events(integer) to anon, authenticated;
grant execute on function public.admin_whoami() to authenticated;
grant execute on function public.admin_list_sources() to authenticated;
grant execute on function public.admin_set_source_enabled(text, boolean) to authenticated;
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
