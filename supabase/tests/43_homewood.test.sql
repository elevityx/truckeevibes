-- Homewood + region edge (#88, Spec_Coverage_Gaps_B3 Amendment H, AC-H-01..07).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------------------------------
-- Shared helpers (this block is repeated verbatim at the top of each M1 pgTAP file; pgTAP files cannot include).
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.ctx(p_ctx text) returns void language plpgsql as $$
begin
  if p_ctx in ('admin', 'user') then
    perform set_config('request.jwt.claims', jsonb_build_object(
      'sub', case p_ctx when 'admin' then 'e1500000-0000-4000-a000-000000000001' else 'e1500000-0000-4000-a000-000000000002' end,
      'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal2',
      'amr', '[{"method":"totp","timestamp":1791564301},{"method":"password","timestamp":1791564300}]'::jsonb)::text, true);
    perform set_config('role', 'authenticated', true);
  elsif p_ctx in ('anon', 'service_role') then
    perform set_config('request.jwt.claims', jsonb_build_object('role', p_ctx)::text, true);
    perform set_config('role', p_ctx, true);
  end if;
end $$;
-- scalar expression -> text as ctx in (postgres, anon, authenticated-user, admin, service_role); error -> 'ERR:<state>|<msg>|<detail>'
create function pg_temp.v(p_ctx text, p_expr text) returns text language plpgsql as $$
declare r text; v_msg text; v_detail text;
begin
  perform pg_temp.ctx(p_ctx);
  execute 'select (' || p_expr || ')::text' into r;
  perform set_config('role', 'postgres', true);
  return coalesce(r, '<null>');
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  perform set_config('role', 'postgres', true);
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '') || '|' || coalesce(v_detail, '');
end $$;
-- statement -> 'OK' or the same ERR text
create function pg_temp.x(p_ctx text, p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  perform pg_temp.ctx(p_ctx);
  execute p_sql;
  perform set_config('role', 'postgres', true);
  return 'OK';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  perform set_config('role', 'postgres', true);
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '') || '|' || coalesce(v_detail, '');
end $$;
create function pg_temp.q(p_expr text) returns text language sql as $$ select pg_temp.v('postgres', p_expr) $$;
-- an ERR text carries this SQLSTATE / this exact message / this detail
create function pg_temp.err(p_x text, p_state text, p_msg text, p_detail text default null) returns boolean language sql as $$
  select p_x like 'ERR:' || p_state || '|' || p_msg || '|' || coalesce(p_detail, '') || case when p_detail is null then '%' else '' end
$$;
create function pg_temp.errm(p_x text, p_msg text) returns boolean language sql as $$
  select p_x like 'ERR:%|' || p_msg || '|%' $$;
-- md5 over a whole table / query (row text sorted), '-' when empty
create function pg_temp.snap(p_from text) returns text language plpgsql as $$
declare r text;
begin
  execute format('select coalesce(md5(string_agg(t::text, ''|'' order by t::text)), ''-'') from %s t', p_from) into r;
  return r;
exception when others then return 'ERR:' || sqlstate;
end $$;
create function pg_temp.n(p_from text) returns bigint language plpgsql as $$
declare r bigint;
begin
  execute 'select count(*) from ' || p_from into r;
  return r;
exception when others then return -1;
end $$;

-- assertion wrappers: the expression is evaluated through pg_temp.q, so a missing object fails this assertion only
create function pg_temp.eq(p_expr text, p_expected text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), p_expected, p_desc) $$;
create function pg_temp.t(p_expr text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), 'true', p_desc) $$;
create function pg_temp.jb(p_t text) returns jsonb language plpgsql as $$
begin return p_t::jsonb; exception when others then return null; end $$;

-- local-time helpers: an ISO UTC timestamp for "<days> from today at hh:mm Pacific (+ plus minutes)"
create function pg_temp.ts(p_days int, p_hh int, p_mm int default 0, p_plus int default 0) returns text language sql as $$
  select to_char(((((now() at time zone 'America/Los_Angeles')::date + p_days) + make_time(p_hh, p_mm, 0)
                   + make_interval(mins => p_plus)) at time zone 'America/Los_Angeles') at time zone 'UTC',
                 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
$$;
create function pg_temp.tstz(p_days int, p_hh int, p_mm int default 0, p_plus int default 0) returns timestamptz language sql as $$
  select pg_temp.ts(p_days, p_hh, p_mm, p_plus)::timestamptz $$;

-- fixtures. Item key names are the camelCase of the `facts` columns (S1.2 step 6) plus the plan-3.2 SourceEvent keys.
create function pg_temp.mk_admin() returns void language plpgsql as $$
begin
  insert into auth.users (id, aud, role, email)
    select ('e1500000-0000-4000-a000-00000000000' || n)::uuid, 'authenticated', 'authenticated', 'm1fx' || n || '@example.test'
      from generate_series(1, 2) n on conflict do nothing;
  insert into public.admins (user_id, note) values ('e1500000-0000-4000-a000-000000000001', 'm1 test') on conflict do nothing;
end $$;
-- an enabled, permitted, evidenced source (the gate allows it); trust/class as asked
create function pg_temp.mk_source(p_slug text, p_class text default 'organizer', p_trust text default 'review',
                                  p_hosts text[] default array['example.test'], p_cadence text default '24h') returns uuid
language plpgsql as $$
declare v_id uuid;
begin
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, trust, enabled, cadence,
      ingest_disposition, allowed_methods, terms_url, terms_hash, terms_reviewed_by, terms_reviewed_at, terms_recheck_at)
    values (p_slug, 'Src ' || p_slug, 'https://example.test/' || p_slug, p_hosts, 'ics', p_class::public.source_class,
            p_trust::public.source_trust, true, p_cadence, 'permitted', array['feed'], 'https://example.test/terms',
            repeat('a', 64), 'test', now(), now() + interval '30 days')
    returning id into v_id;
  return v_id;
end $$;
create function pg_temp.item(p_key text, p_title text, p_days int, p_hh int default 18, p_over jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('externalKey', p_key, 'title', p_title,
      'startsAt', pg_temp.ts(p_days, p_hh), 'endsAt', pg_temp.ts(p_days, p_hh, 0, 120),
      'allDay', false, 'timeKnown', true, 'venueName', 'Test Hall', 'address', '10 Main St', 'town', 'Truckee',
      'lat', 39.328, 'lng', -120.1833, 'url', 'https://example.test/e/' || p_key,
      'priceKind', 'free', 'age', 'unknown', 'categoriesHint', jsonb_build_array('music')) || p_over
$$;
-- n distinct, non-clustering items (unique md5 titles, 5 time slots a day over ~100 days). The first p_changed items get
-- a " v2" title suffix (a content change); p_urlbase sets the URL prefix.
create function pg_temp.bulk(p_n int, p_prefix text default 'b', p_changed int default 0, p_urlbase text default 'https://example.test/e/') returns jsonb
language sql as $$
  select coalesce(jsonb_agg(pg_temp.item(p_prefix || n, 'Fest ' || substr(md5(p_prefix || n), 1, 12) || case when n <= p_changed then ' v2' else '' end,
                                         1 + (n % 100), 9 + (n % 5) * 2, jsonb_build_object('url', p_urlbase || p_prefix || n))), '[]')
    from generate_series(1, p_n) n
$$;
-- issue a fresh grant for exactly this source and submit; returns the RPC result. Runs as postgres.
create function pg_temp.run_batch(p_slug text, p_items jsonb, p_run jsonb default '{}') returns jsonb language plpgsql as $$
declare v_tok text;
begin
  update public.sources set next_due_at = now() + interval '1 day' where slug <> p_slug and next_due_at <= now();
  update public.sources set next_due_at = now() where slug = p_slug;
  select g ->> 'grant' into v_tok from jsonb_array_elements(public.svc_issue_run_grants() -> 'grants') g
   where g #>> '{source,slug}' = p_slug;
  if v_tok is null then raise exception 'test fixture: no grant issued for %', p_slug; end if;
  return public.svc_ingest_batch(v_tok,
    jsonb_build_object('status', 'ok', 'started_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                       'http_status', 200, 'parser_version', 'test-1') || p_run, p_items);
end $$;
-- run_batch returning only the error text (or 'OK'): for refusals whose result row is not needed
create function pg_temp.run_batch_err(p_slug text, p_items jsonb, p_run jsonb default '{}') returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  perform pg_temp.run_batch(p_slug, p_items, p_run);
  return 'OK';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '') || '|' || coalesce(v_detail, '');
end $$;
create temp table tres (label text primary key, res jsonb, err text);
-- run_batch with the outcome recorded under a label (never raises)
create function pg_temp.rb(p_label text, p_slug text, p_items jsonb, p_run jsonb default '{}') returns void language plpgsql as $$
declare v_msg text; v_detail text;
begin
  insert into tres (label, res) values (p_label, pg_temp.run_batch(p_slug, p_items, p_run))
    on conflict (label) do update set res = excluded.res, err = null;
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  insert into tres (label, err) values (p_label, 'ERR:' || sqlstate || '|' || coalesce(v_msg, '') || '|' || coalesce(v_detail, ''))
    on conflict (label) do update set err = excluded.err, res = null;
end $$;
create function pg_temp.r(p_label text, p_key text) returns text language sql as $$
  select coalesce((select coalesce(res ->> p_key, err) from tres where label = p_label), '<no result>') $$;
-- drain the cluster outbox; returns the last result
create function pg_temp.cluster_all() returns jsonb language plpgsql as $$
declare r jsonb; i int := 0;
begin
  loop
    r := public.svc_cluster_and_publish(500);
    i := i + 1;
    exit when (r ->> 'remaining')::int = 0 or i > 10;
  end loop;
  return r;
exception when others then
  return jsonb_build_object('error', sqlstate || ':' || sqlerrm);
end $$;
-- ingest + drain in one step (label records the batch result)
create function pg_temp.ing(p_label text, p_slug text, p_items jsonb) returns void language plpgsql as $$
begin
  perform pg_temp.rb(p_label, p_slug, p_items);
  perform pg_temp.cluster_all();
end $$;
create function pg_temp.vid(p_name text) returns uuid language plpgsql as $$
declare r uuid;
begin execute 'select id from public.venues where name = $1 order by created_at limit 1' into r using p_name; return r;
exception when others then return null; end $$;
create function pg_temp.status_of(p_title text) returns text language sql as $$
  select coalesce((select status::text from public.events where title = p_title and merged_into is null), '<none>') $$;
create function pg_temp.seed_runs(p_slug text, p_n int, p_found int, p_new int) returns void language plpgsql as $$
begin
  insert into public.source_runs (id, source_id, started_at, finished_at, status, items_found, items_new)
    select gen_random_uuid(), (select id from public.sources where slug = p_slug),
           now() - make_interval(hours => 24 + n * 6), now() - make_interval(hours => 24 + n * 6), 'ok', p_found, p_new
      from generate_series(1, p_n) n;
exception when others then null;
end $$;


select pg_temp.mk_admin();

-- AC-H-01 region row (both southern edges at 39.07, everything else unchanged)
select pg_temp.eq($$(select local_min_lat||'/'||local_max_lat||'/'||local_min_lng||'/'||local_max_lng||'|'||drive_min_lat||'/'||drive_max_lat||'/'||drive_min_lng||'/'||drive_max_lng from public.regions where slug = 'truckee')$$,
  '39.07/39.5/-120.47/-119.88|39.07/39.6/-120.47/-119.6', 'AC-H-01 truckee region: southern edge 39.07 (local and drive), other edges unchanged');

-- AC-H-02 Homewood is inside the region, local, in tahoe_city_west_shore; the edge is inclusive
select pg_temp.eq($$private.area_for(39.084097, -120.159576)$$, 'tahoe_city_west_shore', 'AC-H-02 area_for(Homewood) = tahoe_city_west_shore');
select pg_temp.t($$private.in_drive_box(private.region_id(), 39.084097, -120.159576)$$, 'AC-H-02 Homewood inside the drive box');
select pg_temp.t($$private.in_local_box(private.region_id(), 39.084097, -120.159576)$$, 'AC-H-02 Homewood inside the local box');
select pg_temp.t($$private.in_drive_box(private.region_id(), 39.07, -120.16)$$, 'AC-H-02 the 39.07 edge is inside');
select pg_temp.eq($$private.in_drive_box(private.region_id(), 39.0699, -120.16)$$, 'false', 'AC-H-02 south of 39.07 is outside');
select pg_temp.t($$private.in_local_box(private.region_id(), 39.095, -120.16)$$, 'AC-H-02b the 39.07-39.10 band is local now (outside_local reads in_local_box)');
select pg_temp.eq($$(public.api_events_v1(p_scope => 'vibes', p_areas => array['truckee'], p_limit => 1) #>> '{region,localBox,minLat}')$$, '39.07', 'AC-H-02c the public API localBox.minLat is 39.07');

-- AC-H-03 the Lights mirror box is Lights' decision: unchanged
select pg_temp.eq($$(select b::text from private.lights_mirror_box('truckee') b)$$, '(39.09,39.6,-120.47,-119.6)', 'AC-H-03 lights_mirror_box(truckee) unchanged');

-- AC-H-04 the homewood row
select pg_temp.eq($$(select slug||':'||family||':'||class||':'||trust||':'||enabled||':'||manual_only||':'||automation_restricted||':'||strict_auto||':'||cadence||':'||page_cap||':'||array_to_string(allowed_methods,'+')||':'||array_to_string(allowed_hosts,'+')||':'||(config->>'readMode')||':'||coalesce(config->>'mapper','<null>') from public.sources where slug = 'homewood')$$,
  'homewood:tribe:venue:review:true:true:true:false:24h:2:api:skihomewood.com:honest:<null>', 'AC-H-04 homewood row');
select pg_temp.eq($$(select ingest_disposition||'|'||terms_url||'|'||terms_reviewed_by from public.sources where slug = 'homewood')$$,
  'permitted|https://skihomewood.com/terms/|owner', 'AC-H-04 homewood terms evidence');
select pg_temp.t($$(select terms_hash = encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'homewood')$$, 'AC-H-04 terms hash is the hash of our config');
select pg_temp.t($$(select terms_note like 'Manual read only (owner 2026-11-30, C&D risk accepted); %' and length(terms_note) <= 200 from public.sources where slug = 'homewood')$$, 'AC-H-04 terms note');

-- AC-H-05 never scheduled; one manual grant per 24 h
update public.sources set next_due_at = now() - interval '1 hour' where slug = 'homewood';
select pg_temp.eq($$(select count(*) from jsonb_array_elements(public.svc_issue_run_grants() -> 'grants') g where g #>> '{source,slug}' = 'homewood')$$, '0', 'AC-H-05 no scheduled grant');
create temp table _hw_grant as select pg_temp.jb(pg_temp.v('service_role', $sql$select public.svc_manual_grant('homewood')::text$sql$)) as g;
select pg_temp.t($$(select (g ->> 'grant') is not null from _hw_grant)$$, 'AC-H-05 homewood manual grant ok');
select ok(pg_temp.err(pg_temp.v('service_role', $sql$select public.svc_manual_grant('homewood')::text$sql$), 'P0001', 'manual_grant_refused'), 'AC-H-05 second grant refused');

-- AC-H-06 golden stored rows. The literal below is the payload the real manual-read main submits for ingest/fixtures/tribe/homewood.json
-- at now = 2026-11-30T20:00:00Z (homewood.test.ts AC-H-11 asserts equality). Shifted to the future, stored through the manual
-- grant + svc_ingest_batch + svc_cluster_and_publish: the events sit at the Homewood venue in tahoe_city_west_shore, pending.
-- BEGIN golden homewood
create temp table _golden (p jsonb);
insert into _golden values ($golden$[{"externalKey":"9101","title":"Sample Opening Weekend – Ribbon & Gondola","startsAt":"2026-12-11T00:00:00Z","allDay":true,"timeKnown":false,"tz":"America/Los_Angeles","categoriesHint":[],"rawSummaryLength":69,"priceKind":"paid","age":"unknown","startDate":"2026-12-11","endDate":"2026-12-13","tagReasons":["price:text_paid","age:unknown"],"url":"https://skihomewood.com/event/sample-opening-weekend/","venueName":"Homewood Mountain Resort","lat":39.084097,"lng":-120.159576,"town":"Homewood","address":"5145 West Lake Blvd, Homewood, CA 96141"},
{"externalKey":"9102","title":"Sample Torch Parade","startsAt":"2026-12-20T01:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":[],"rawSummaryLength":20,"priceKind":"free","age":"unknown","endsAt":"2026-12-20T03:00:00Z","venueName":"Homewood Mountain Resort","tagReasons":["price:text_free","age:unknown"],"url":"https://skihomewood.com/event/sample-torch-parade/","lat":39.084097,"lng":-120.159576,"town":"Homewood","address":"5145 West Lake Blvd, Homewood, CA 96141"}]$golden$);
-- END golden
create function pg_temp.shift(p jsonb, days int) returns jsonb language sql as $$
  select coalesce(jsonb_agg((select jsonb_object_agg(k, case
      when k in ('startsAt', 'endsAt') and jsonb_typeof(v) = 'string'
        then to_jsonb(to_char(((v #>> '{}')::timestamptz + make_interval(days => $2)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      when k in ('startDate', 'endDate') and jsonb_typeof(v) = 'string'
        then to_jsonb(to_char((v #>> '{}')::date + $2, 'YYYY-MM-DD'))
      else v end) from jsonb_each(x) e(k, v)) order by ord), '[]'::jsonb)
  from jsonb_array_elements($1) with ordinality a(x, ord)
$$;
create temp table _hw_batch as select public.svc_ingest_batch(
    (select g ->> 'grant' from _hw_grant),
    jsonb_build_object('status', 'ok', 'started_at', to_char((now() - interval '1 second') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                       'http_status', 200, 'parser_version', 'tribe.1-c5-h', 'robots', '{}'::jsonb),
    pg_temp.shift((select p from _golden), greatest(0, current_date - date '2026-11-30') + 7)) as r;
select pg_temp.cluster_all();
select is((select jsonb_array_length(p) from _golden), 2, 'AC-H-06 golden: 2 items (fixture outcomes after honestFacts)');
select is((select r ->> 'status' from _hw_batch), 'ok', 'AC-H-06 golden batch ok');
select is((select (r ->> 'new')::int from _hw_batch), 2, 'AC-H-06 golden: 2 new occurrences');
select is((select (r ->> 'invalid')::int from _hw_batch), 0, 'AC-H-06 golden: 0 invalid');
create temp view _hw_se as select se.* from public.source_events se join public.sources s on s.id = se.source_id where s.slug = 'homewood';
create temp view _hw_ev as select e.* from public.events e where e.id in (select cluster_id from _hw_se);
select is((select count(*)::int from _hw_se where cluster_id is not null and not needs_cluster), 2, 'AC-H-06 every golden occurrence clustered');
select is((select string_agg(distinct v.name || '|' || v.lat || '|' || v.lng || '|' || v.area || '|' || v.outside_region, ',') from _hw_ev e join public.venues v on v.id = e.venue_id),
  'Homewood Mountain Resort|39.084097|-120.159576|tahoe_city_west_shore|false', 'AC-H-06 events sit at the Homewood venue, in tahoe_city_west_shore, inside the region');
select is((select count(*)::int from _hw_ev where venue_id is null), 0, 'AC-H-06 every event has the venue');
select is((select string_agg(status::text, ',' order by starts_at) from _hw_ev), 'pending,pending', 'AC-H-06 both events wait for review (trust review); none rejected out_of_region');
create function pg_temp.dirty(p_text text) returns boolean language sql as $$
  select coalesce(p_text, '') ilike any (array['%SENTINEL%', '%sentinel@example.test%', '%sentinel\%40example.test%', '%530-555-0142%', '%img.example.test%', '%other.example.test%']) $$;
select ok(pg_temp.dirty('x SENTINEL-DESC y') and pg_temp.dirty('$SENTINEL') and not pg_temp.dirty('Sample Torch Parade https://skihomewood.com/event/sample-torch-parade/'), 'AC-H-06 the sentinel matcher works');
select is((select count(*)::int from _hw_se se where pg_temp.dirty(se::text) or pg_temp.dirty(se.facts::text)), 0, 'AC-H-06 no sentinel in source_events (any column, facts)');
select is((select count(*)::int from public.source_event_versions v where v.source_event_id in (select id from _hw_se) and pg_temp.dirty(v.normalized::text)), 0, 'AC-H-06 no sentinel in source_event_versions.normalized');
select is((select count(*)::int from _hw_ev e where pg_temp.dirty(e::text)), 0, 'AC-H-06 no sentinel in events');
select is((select count(*)::int from public.venues x where x.id in (select venue_id from _hw_ev) and pg_temp.dirty(x::text)), 0, 'AC-H-06 no sentinel in venues');

-- AC-H-07 re-application: ops disabled the row and changed its trust; re-running both blocks changes nothing
update public.sources set enabled = false where slug = 'homewood';
update public.sources set trust = 'auto' where slug = 'homewood';
create temp table _hw_before as select * from public.sources where slug = 'homewood';
create temp table _rg_before as select * from public.regions;
-- BEGIN region
update public.regions set drive_min_lat = 39.07, local_min_lat = 39.07
 where slug = 'truckee' and drive_min_lat in (39.09, 39.07) and local_min_lat in (39.10, 39.07)
   and (drive_min_lat <> 39.07 or local_min_lat <> 39.07);
-- END region
-- BEGIN rows
do $$ begin
  if exists (select 1 from public.sources where slug = 'homewood') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values ('homewood', 'Homewood Mountain Resort', 'https://skihomewood.com/', '{skihomewood.com}', 'tribe', 'venue'::public.source_class, '24h', 2, 'review'::public.source_trust, '{"base":"https://skihomewood.com","readMode":"honest","tz":"America/Los_Angeles","town":"Homewood","venue":{"name":"Homewood Mountain Resort","address":"5145 West Lake Blvd, Homewood, CA 96141","lat":39.084097,"lng":-120.159576}}'::jsonb);
  perform private.record_source_terms('homewood', 'permitted', array['api']::text[], 'https://skihomewood.com/terms/',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'homewood'), 'owner', '2026-12-01', '2027-12-01', 'Manual read only (owner 2026-11-30, C&D risk accepted); Homewood terms forbid bots; facts only, honest UA; region edge 39.07 (owner 2026-12-01); no venue OK');
  update public.sources set manual_only = true, automation_restricted = true where slug = 'homewood';
  update public.sources set enabled = true where slug = 'homewood';
end $$;
-- END rows
select pg_temp.t($$(select (select count(*) from (select * from public.sources where slug = 'homewood' except select * from _hw_before) x) = 0)$$, 'AC-H-07 re-application leaves the homewood row unchanged (still disabled, still auto)');
select pg_temp.t($$(select (select count(*) from (select * from public.regions except select * from _rg_before) x) = 0)$$, 'AC-H-07 re-application leaves the region row unchanged');
select pg_temp.eq($$(select enabled||':'||trust from public.sources where slug = 'homewood')$$, 'false:auto', 'AC-H-07 a re-apply never re-enables or resets trust');

select * from finish();
rollback;
