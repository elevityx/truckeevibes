-- Coverage Gaps B4 (#98, Spec_Coverage_Gaps_B4 AC-B4-09..14).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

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
create function pg_temp.eq(p_expr text, p_expected text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), p_expected, p_desc) $$;
create function pg_temp.t(p_expr text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), 'true', p_desc) $$;
create function pg_temp.err(p_x text, p_state text, p_msg text, p_detail text default null) returns boolean language sql as $$
  select p_x like 'ERR:' || p_state || '|' || p_msg || '|' || coalesce(p_detail, '') || case when p_detail is null then '%' else '' end
$$;
create function pg_temp.errm(p_x text, p_msg text) returns boolean language sql as $$
  select p_x like 'ERR:%|' || p_msg || '|%' $$;
create function pg_temp.rb(p_label text, p_slug text, p_items jsonb, p_run jsonb default '{}') returns void language plpgsql as $$
declare v_tok text; v_msg text; v_detail text;
begin
  update public.sources set next_due_at = now() + interval '1 day' where slug <> p_slug and next_due_at <= now();
  update public.sources set next_due_at = now() where slug = p_slug;
  select g ->> 'grant' into v_tok from jsonb_array_elements(public.svc_issue_run_grants() -> 'grants') g where g #>> '{source,slug}' = p_slug;
  if v_tok is null then raise exception 'test fixture: no grant issued for %', p_slug; end if;
  execute format('insert into pg_temp._rb_%I select public.svc_ingest_batch(%L::text, %L::jsonb, %L::jsonb)',
    p_label, v_tok, p_run || jsonb_build_object('status', 'ok', 'http_status', 200, 'parser_version', 'test-b4'),
    p_items);
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  raise exception 'rb %: %', p_label, v_msg;
end $$;
create function pg_temp.jb(p text) returns jsonb language plpgsql as $$
begin return p::jsonb; exception when others then return 'null'::jsonb; end $$;
create function pg_temp.cluster_all() returns jsonb language plpgsql as $$
declare r jsonb; i int := 0;
begin
  loop
    r := public.svc_cluster_and_publish(500);
    i := i + 1;
    exit when coalesce((r ->> 'remaining')::int, 0) = 0 or i > 10;
  end loop;
  return r;
end $$;
create function pg_temp.ev_status(k text) returns text language plpgsql as $$
declare r text;
begin
  execute 'select e.status::text from public.events e join public.source_events se on se.cluster_id = e.id where se.external_key = $1 limit 1' into r using k;
  return coalesce(r, '<none>');
exception when others then return 'ERR:' || sqlstate; end $$;
create function pg_temp.run_batch(p_slug text, p_items jsonb) returns jsonb language plpgsql as $$
declare v_tok text;
begin
  update public.sources set next_due_at = now() where slug = p_slug;
  select g ->> 'grant' into v_tok from jsonb_array_elements(public.svc_issue_run_grants() -> 'grants') g where g #>> '{source,slug}' = p_slug;
  return public.svc_ingest_batch(v_tok, jsonb_build_object('status','ok','parser_version','test-b4','http_status',200,'started_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')), p_items);
end $$;

select pg_temp.eq($$(select count(*) from public.sources where slug = 'truckee-roundhouse' and family = 'mindbody_widget' and trust = 'review' and enabled and manual_only and automation_restricted and config->>'readMode' = 'honest')$$, '1', 'AC-B4-09 truckee-roundhouse B4 row');
select pg_temp.eq($$(select count(*) from public.sources where slug = 'nvdm-discovery' and family = 'tribe' and trust = 'review' and enabled and not manual_only)$$, '1', 'AC-B4-09 nvdm-discovery row');
select pg_temp.eq($$(select count(*) from public.sources where slug = 'airport-holiday-block-party' and family = 'curated_dates')$$, '1', 'AC-B4-09 airport-holiday-block-party exists');
select pg_temp.t($$(select enabled = (current_date < date '2026-12-11') from public.sources where slug = 'airport-holiday-block-party')$$, 'AC-B4-12 block party enabled is date-dependent');
do $$ begin
  perform private.record_source_terms('airport-holiday-block-party', 'permitted', array['feed']::text[], 'https://www.truckeeroundhouse.org/news/holidayblockparty2026',
    (select terms_hash from public.sources where slug = 'airport-holiday-block-party'), 'conductor', current_date, (current_date + 30),
    'pgTAP fresh terms for grant and publish test.');
end $$;
update public.sources set enabled = true where slug = 'airport-holiday-block-party';
update public.sources set next_due_at = now() + interval '1 day' where slug not in ('nvdm-discovery','airport-holiday-block-party','truckee-roundhouse') and next_due_at <= now();
update public.sources set next_due_at = now() - interval '1 hour' where slug in ('nvdm-discovery','airport-holiday-block-party','truckee-roundhouse');
create temp table _b4_grants as select public.svc_issue_run_grants() as body;
select pg_temp.eq($$(select count(*) from jsonb_array_elements((select body -> 'grants' from _b4_grants)) g where g #>> '{source,slug}' = 'truckee-roundhouse')$$, '0', 'AC-B4-10 Roundhouse never scheduled');
select pg_temp.t($$(select count(*) = 2 from jsonb_array_elements((select body -> 'grants' from _b4_grants)) g where g #>> '{source,slug}' in ('nvdm-discovery','airport-holiday-block-party'))$$, 'AC-B4-10 NVDM and block party scheduled when due');
create temp table _rh_grant as select pg_temp.jb(pg_temp.v('service_role', $sql$select public.svc_manual_grant('truckee-roundhouse')::text$sql$)) as g;
select pg_temp.t($$(select (select g ->> 'grant' from _rh_grant) is not null)$$, 'AC-B4-10 first manual grant ok');
select ok(pg_temp.err(pg_temp.v('service_role', $sql$select public.svc_manual_grant('truckee-roundhouse')::text$sql$), 'P0001', 'manual_grant_refused'), 'AC-B4-10 manual grant refused within 24 h');
select pg_temp.run_batch('airport-holiday-block-party', jsonb_build_array(jsonb_build_object(
  'externalKey', 'curated:airport-holiday-block-party#' || (current_date + 7)::text,
  'title', 'Holiday Block Party at Nonprofit Row',
  'startsAt', to_char((((current_date + 7)::timestamp + time '16:30') at time zone 'America/Los_Angeles') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'endsAt', to_char((((current_date + 7)::timestamp + time '20:30') at time zone 'America/Los_Angeles') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'allDay', false, 'timeKnown', true, 'tz', 'America/Los_Angeles',
  'venueName', 'Nonprofit Row, Truckee Tahoe Airport', 'address', '12116 Chandelle Way, Truckee, CA 96161', 'town', 'Truckee',
  'lat', 39.320445227072, 'lng', -120.149772863832, 'url', 'https://www.truckeeroundhouse.org/news/holidayblockparty2026',
  'priceKind', 'free', 'age', 'unknown', 'categoriesHint', jsonb_build_array('holiday','markets','family','community'))));
select pg_temp.cluster_all();
select pg_temp.eq($$pg_temp.ev_status('curated:airport-holiday-block-party#' || (current_date + 7)::text)$$, 'published', 'AC-B4-12 block party curated item publishes with fresh terms');

select pg_temp.t($$(select exists(select 1 from public.venues where name = 'The Discovery' and town = 'Reno' and area = 'reno_carson'))$$, 'AC-B4-11 seeded Discovery venue');
-- synthetic NVDM item
select pg_temp.run_batch('nvdm-discovery', jsonb_build_array(jsonb_build_object(
  'externalKey', 'tribe:nvdm#901', 'title', 'Sample Discovery Night', 'startsAt', '2026-12-11T03:00:00Z', 'endsAt', '2026-12-11T05:00:00Z',
  'allDay', false, 'timeKnown', true, 'tz', 'America/Los_Angeles', 'venueName', 'The Discovery', 'town', 'Reno',
  'url', 'https://nvdm.org/events/sample/', 'categoriesHint', jsonb_build_array('learning'), 'priceKind', 'unknown', 'age', 'unknown')));
select pg_temp.cluster_all();
select pg_temp.t($$(select v.area = 'reno_carson' from public.venues v join public.source_events se on se.venue_id = v.id where se.external_key = 'tribe:nvdm#901' limit 1)$$, 'AC-B4-11 ingested item on reno_carson venue');
select pg_temp.t($$(select e.status::text = 'pending' from public.events e join public.source_events se on se.cluster_id = e.id where se.external_key = 'tribe:nvdm#901' limit 1)$$, 'AC-B4-11 pending review status');
select pg_temp.t($$(select exists(select 1 from public.events e join public.source_events se on se.cluster_id = e.id where se.external_key = 'tribe:nvdm#901' and 'outside_local' = any (private.strict_auto_fails(e))))$$, 'AC-B4-11 outside_local on strict_auto_fails');

select pg_temp.t($$(select (config ? 'adultLocations') and (config->'venues')::jsonb @> '[{"name":"Truckee Community Arts Center"}]'::jsonb from public.sources where slug = 'tdrpd-rec1')$$, 'AC-B4-08 TDRPD config has adultLocations and Arts Center venue');

create function pg_temp.dirty(p_text text) returns boolean language sql as $$
  select coalesce(p_text, '') ilike any (array['%SENTINEL%', '%sentinel@example.test%', '%530-555-0142%', '%img.example.test%', '%$%']) $$;

-- BEGIN golden roundhouse (manualMindbody.test.ts week-a at now = 2026-12-01T20:00:00Z)
create temp table _golden (p jsonb);
insert into _golden values ($golden$[{"externalKey":"mindbody:d2521324707#27896","title":"Public Tour - Come Check Out the Space","startsAt":"2026-12-05T21:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["community","learning"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2026-12-05T21:30:00Z","venueName":"Truckee Roundhouse","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"12116 Chandelle Way, Truckee, CA 96161","town":"Truckee","lat":39.320445227072,"lng":-120.149772863832,"url":"https://www.truckeeroundhouse.org/classes","seriesUid":"mindbody:d2521324707#n3a135f6633"},{"externalKey":"mindbody:d2521324707#30422","title":"Sewing 101 - Practical Sewing Fundamentals","startsAt":"2026-12-02T17:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["arts","learning"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2026-12-02T20:00:00Z","venueName":"Truckee Roundhouse","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"12116 Chandelle Way, Truckee, CA 96161","town":"Truckee","lat":39.320445227072,"lng":-120.149772863832,"url":"https://www.truckeeroundhouse.org/classes","seriesUid":"mindbody:d2521324707#nff02da9355"},{"externalKey":"mindbody:d2521324707#30420","title":"KIDS! Learn to Sew: Sock Monkey","startsAt":"2026-12-08T01:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["arts","kids","learning"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2026-12-08T04:00:00Z","venueName":"Truckee Roundhouse","tagReasons":["cat:source_map","cat:title_kw","price:unknown","age:unknown"],"address":"12116 Chandelle Way, Truckee, CA 96161","town":"Truckee","lat":39.320445227072,"lng":-120.149772863832,"url":"https://www.truckeeroundhouse.org/classes","seriesUid":"mindbody:d2521324707#n209c4333b8"},{"externalKey":"mindbody:d2521324707#30350","title":"Intro to Gas Tungsten Arc Welding (TIG)","startsAt":"2026-12-08T01:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["arts","learning"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2026-12-08T04:00:00Z","venueName":"Truckee Roundhouse","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"12116 Chandelle Way, Truckee, CA 96161","town":"Truckee","lat":39.320445227072,"lng":-120.149772863832,"url":"https://www.truckeeroundhouse.org/classes","seriesUid":"mindbody:d2521324707#n067990a644"}]$golden$::jsonb);
-- END golden
-- adds `days` to every startsAt/endsAt (UTC instants) and startDate/endDate (dates), as in 40/43: the golden was captured at
-- 2026-12-01T20:00:00Z and its earliest item starts 2026-12-02, so it is shifted to start two days from today (else it ages out)
create function pg_temp.shift(p jsonb, days int) returns jsonb language sql as $$
  select coalesce(jsonb_agg((select jsonb_object_agg(k, case
      when k in ('startsAt', 'endsAt') and jsonb_typeof(v) = 'string'
        then to_jsonb(to_char(((v #>> '{}')::timestamptz + make_interval(days => $2)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      when k in ('startDate', 'endDate') and jsonb_typeof(v) = 'string'
        then to_jsonb(to_char((v #>> '{}')::date + $2, 'YYYY-MM-DD'))
      else v end) from jsonb_each(x) e(k, v)) order by ord), '[]'::jsonb)
  from jsonb_array_elements($1) with ordinality a(x, ord)
$$;
create temp table _rh_batch as select public.svc_ingest_batch((select g ->> 'grant' from _rh_grant),
  jsonb_build_object('status','ok','parser_version','test-b4','http_status',200,'started_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
  (select pg_temp.shift(p, greatest(0, ((now() at time zone 'UTC')::date + 2) - date '2026-12-02')) from _golden)) as r;
select pg_temp.t($$(select (select r ->> 'status' from _rh_batch) = 'ok' and (select (r ->> 'new')::int from _rh_batch) = 4 and (select (r ->> 'invalid')::int from _rh_batch) = 0)$$, 'AC-B4-13 roundhouse golden ingest returns ok with four new rows');
select pg_temp.cluster_all();
select pg_temp.eq($$(select count(*) from public.source_events se join public.sources s on s.id = se.source_id where s.slug = 'truckee-roundhouse')$$, '4', 'AC-B4-13 four roundhouse source_events stored');
select pg_temp.eq($$(select count(*) from public.source_event_versions sev join public.source_events se on se.id = sev.source_event_id join public.sources s on s.id = se.source_id where s.slug = 'truckee-roundhouse')$$, '4', 'AC-B4-13 four roundhouse versions stored (positive control)');
select pg_temp.eq($$(select count(distinct e.id) from public.events e join public.source_events se on se.cluster_id = e.id join public.sources s on s.id = se.source_id where s.slug = 'truckee-roundhouse')$$, '4', 'AC-B4-13 four roundhouse events clustered (positive control)');
select pg_temp.eq($$(select count(distinct v.id) from public.venues v join public.source_events se on se.venue_id = v.id join public.sources s on s.id = se.source_id where s.slug = 'truckee-roundhouse')$$, '1', 'AC-B4-13 one roundhouse venue (positive control)');
select pg_temp.eq($$(select string_agg(e.title, '|' order by e.title) from public.events e join public.source_events se on se.cluster_id = e.id join public.sources s on s.id = se.source_id where s.slug = 'truckee-roundhouse')$$, 'Intro to Gas Tungsten Arc Welding (TIG)|KIDS! Learn to Sew: Sock Monkey|Public Tour - Come Check Out the Space|Sewing 101 - Practical Sewing Fundamentals', 'AC-B4-26 stored roundhouse titles exactly the cleaned titles');
select pg_temp.t($$(select count(*) = 0 from public.source_events se join public.sources s on s.id = se.source_id where s.slug = 'truckee-roundhouse' and (pg_temp.dirty(se::text) or pg_temp.dirty(se.facts::text) or pg_temp.dirty(se.title)))$$, 'AC-B4-13 no sentinel in source_events');
select pg_temp.t($$(select count(*) = 0 from public.source_event_versions sev join public.source_events se on se.id = sev.source_event_id join public.sources s on s.id = se.source_id where s.slug = 'truckee-roundhouse' and (pg_temp.dirty(sev::text) or pg_temp.dirty(sev.normalized::text)))$$, 'AC-B4-13 no sentinel in source_event_versions');
select pg_temp.t($$(select count(*) = 0 from public.events e join public.source_events se on se.cluster_id = e.id join public.sources s on s.id = se.source_id where s.slug = 'truckee-roundhouse' and (pg_temp.dirty(e::text) or pg_temp.dirty(e.title)))$$, 'AC-B4-13 no sentinel in events');
select pg_temp.t($$(select count(*) = 0 from public.venues v join public.source_events se on se.venue_id = v.id join public.sources s on s.id = se.source_id where s.slug = 'truckee-roundhouse' and pg_temp.dirty(v::text))$$, 'AC-B4-13 no sentinel in venues');
select pg_temp.t($$(select count(*) = 0 from public.series ser join public.events e on e.series_id = ser.id join public.source_events se on se.cluster_id = e.id join public.sources s on s.id = se.source_id where s.slug = 'truckee-roundhouse' and (pg_temp.dirty(ser::text) or pg_temp.dirty(ser.title)))$$, 'AC-B4-13 no sentinel in series');
select pg_temp.t($$(select count(*) = 0 from public.events e join public.source_events se on se.cluster_id = e.id join public.sources s on s.id = se.source_id where s.slug = 'truckee-roundhouse' and pg_temp.dirty(e.title))$$, 'AC-B4-26 no $ in any stored roundhouse title');

update public.sources set enabled = false where slug = 'truckee-roundhouse';
-- BEGIN migration copy (reapply with roundhouse disabled)
do $$
declare
  want text[] := array['tribe','ics','ics_chambermaster','ics_civicplus','ics_eventsmanager','rss','squarespace','jsonld','html','llm',
                       'html_finalsite','html_tahoedonner','wprest_crystalbay','curated_dates','rss_libcal','rec1_catalog','elfsight',
                       'html_squarespace','html_webflow','alterra_events','parks_ca_cards','mindbody_widget'];
  def  text;
  cur  text[];
begin
  select pg_get_constraintdef(c.oid) into def from pg_constraint c
   where c.conrelid = 'public.sources'::regclass and c.conname = 'sources_family_check';
  cur := coalesce((select array_agg(m[1]) from regexp_matches(coalesce(def, ''), '''([a-z][a-z0-9_]*)''', 'g') m), '{}');
  if def is not null and cardinality(cur) = 0 then raise exception 'family_check_unparsed'; end if;
  if def is not null and want <@ cur then return; end if;
  alter table public.sources drop constraint if exists sources_family_check;
  execute format('alter table public.sources add constraint sources_family_check check (family in (%s))',
                 (select string_agg(quote_literal(f), ',' order by f) from (select unnest(cur) union select unnest(want)) u(f)));
end $$;
-- rows block omitted: guarded inserts no-op

do $$ begin
  if (select count(*) from public.sources s join (values
        ('truckee-roundhouse', 'mindbody_widget', 'community', array['widgets.mindbodyonline.com','www.truckeeroundhouse.org'], 4, '24h'),
        ('nvdm-discovery', 'tribe', 'venue', array['nvdm.org'], 2, '24h'),
        ('airport-holiday-block-party', 'curated_dates', 'community', array['www.truckeeroundhouse.org'], 1, '24h')
      ) e(slug, family, class, hosts, page_cap, cadence)
      on s.slug = e.slug and s.family = e.family and s.class::text = e.class and s.allowed_hosts = e.hosts and s.page_cap = e.page_cap and s.cadence = e.cadence) <> 3
     or not exists (select 1 from public.sources where slug = 'truckee-roundhouse' and manual_only and automation_restricted and config->>'readMode' = 'honest')
     or not exists (select 1 from public.sources where slug = 'nvdm-discovery' and not manual_only)
     or not exists (select 1 from public.sources where slug = 'airport-holiday-block-party' and family = 'curated_dates' and not manual_only)
     or not exists (select 1 from public.sources where slug = 'tdrpd-rec1' and config ? 'adultLocations' and not (config ? 'readMode') and page_cap = 80) then
    raise exception 'b4_sources_state';
  end if;
end $$;
-- END migration copy (roundhouse disabled)
update public.sources set enabled = false where slug = 'nvdm-discovery';
-- BEGIN migration copy (reapply with nvdm disabled)

do $$ begin
  if (select count(*) from public.sources s join (values
        ('truckee-roundhouse', 'mindbody_widget', 'community', array['widgets.mindbodyonline.com','www.truckeeroundhouse.org'], 4, '24h'),
        ('nvdm-discovery', 'tribe', 'venue', array['nvdm.org'], 2, '24h'),
        ('airport-holiday-block-party', 'curated_dates', 'community', array['www.truckeeroundhouse.org'], 1, '24h')
      ) e(slug, family, class, hosts, page_cap, cadence)
      on s.slug = e.slug and s.family = e.family and s.class::text = e.class and s.allowed_hosts = e.hosts and s.page_cap = e.page_cap and s.cadence = e.cadence) <> 3
     or not exists (select 1 from public.sources where slug = 'truckee-roundhouse' and manual_only and automation_restricted and config->>'readMode' = 'honest')
     or not exists (select 1 from public.sources where slug = 'nvdm-discovery' and not manual_only)
     or not exists (select 1 from public.sources where slug = 'airport-holiday-block-party' and family = 'curated_dates' and not manual_only)
     or not exists (select 1 from public.sources where slug = 'tdrpd-rec1' and config ? 'adultLocations' and not (config ? 'readMode') and page_cap = 80) then
    raise exception 'b4_sources_state';
  end if;
end $$;
-- END migration copy (nvdm disabled)
update public.sources set enabled = false where slug = 'airport-holiday-block-party';
-- BEGIN migration copy (reapply with block party disabled)

do $$ begin
  if (select count(*) from public.sources s join (values
        ('truckee-roundhouse', 'mindbody_widget', 'community', array['widgets.mindbodyonline.com','www.truckeeroundhouse.org'], 4, '24h'),
        ('nvdm-discovery', 'tribe', 'venue', array['nvdm.org'], 2, '24h'),
        ('airport-holiday-block-party', 'curated_dates', 'community', array['www.truckeeroundhouse.org'], 1, '24h')
      ) e(slug, family, class, hosts, page_cap, cadence)
      on s.slug = e.slug and s.family = e.family and s.class::text = e.class and s.allowed_hosts = e.hosts and s.page_cap = e.page_cap and s.cadence = e.cadence) <> 3
     or not exists (select 1 from public.sources where slug = 'truckee-roundhouse' and manual_only and automation_restricted and config->>'readMode' = 'honest')
     or not exists (select 1 from public.sources where slug = 'nvdm-discovery' and not manual_only)
     or not exists (select 1 from public.sources where slug = 'airport-holiday-block-party' and family = 'curated_dates' and not manual_only)
     or not exists (select 1 from public.sources where slug = 'tdrpd-rec1' and config ? 'adultLocations' and not (config ? 'readMode') and page_cap = 80) then
    raise exception 'b4_sources_state';
  end if;
end $$;
-- END migration copy (block party disabled)
update public.sources set trust = 'auto' where slug = 'nvdm-discovery';
do $$ begin
  perform private.record_source_terms('airport-holiday-block-party', 'permitted', array['feed']::text[], 'https://www.truckeeroundhouse.org/news/holidayblockparty2026',
    (select terms_hash from public.sources where slug = 'airport-holiday-block-party'), 'owner', '2027-01-01', '2027-06-01', 'Terms refresh.');
end $$;
create temp table _b4_before as select slug, updated_at, enabled, trust, config, terms_note, terms_reviewed_at, terms_recheck_at, family, cadence, page_cap, manual_only, automation_restricted
  from public.sources where slug in ('truckee-roundhouse','nvdm-discovery','airport-holiday-block-party','tdrpd-rec1');
-- BEGIN migration copy
do $$
declare
  want text[] := array['tribe','ics','ics_chambermaster','ics_civicplus','ics_eventsmanager','rss','squarespace','jsonld','html','llm',
                       'html_finalsite','html_tahoedonner','wprest_crystalbay','curated_dates','rss_libcal','rec1_catalog','elfsight',
                       'html_squarespace','html_webflow','alterra_events','parks_ca_cards','mindbody_widget'];
  def  text;
  cur  text[];
begin
  select pg_get_constraintdef(c.oid) into def from pg_constraint c
   where c.conrelid = 'public.sources'::regclass and c.conname = 'sources_family_check';
  cur := coalesce((select array_agg(m[1]) from regexp_matches(coalesce(def, ''), '''([a-z][a-z0-9_]*)''', 'g') m), '{}');
  if def is not null and cardinality(cur) = 0 then raise exception 'family_check_unparsed'; end if;
  if def is not null and want <@ cur then return; end if;
  alter table public.sources drop constraint if exists sources_family_check;
  execute format('alter table public.sources add constraint sources_family_check check (family in (%s))',
                 (select string_agg(quote_literal(f), ',' order by f) from (select unnest(cur) union select unnest(want)) u(f)));
end $$;
-- BEGIN rows
do $$ begin
  if exists (select 1 from public.sources where slug = 'truckee-roundhouse' and family = 'mindbody_widget') then return; end if;
  update public.sources set family = 'mindbody_widget', name = 'Truckee Roundhouse', homepage_url = 'https://www.truckeeroundhouse.org/classes',
    allowed_hosts = array['widgets.mindbodyonline.com','www.truckeeroundhouse.org'], class = 'community', cadence = '24h', page_cap = 4, trust = 'review',
    config = '{"mapper":"manual_mindbody","readMode":"honest","widgetId":"d2521324707","weeks":4,"link":"https://www.truckeeroundhouse.org/classes","tz":"America/Los_Angeles","town":"Truckee","hints":["learning"],"venue":{"name":"Truckee Roundhouse","address":"12116 Chandelle Way, Truckee, CA 96161","lat":39.320445227072,"lng":-120.149772863832}}'::jsonb
    where slug = 'truckee-roundhouse' and family = 'html' and not enabled;
  perform private.record_source_terms('truckee-roundhouse', 'permitted', array['feed']::text[], 'https://www.mindbodyonline.com/company/legal/terms-of-service',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'truckee-roundhouse'), 'owner', '2026-12-01', '2027-12-01',
    'Manual read only (owner 2026-11-30, C&D risk accepted); Mindbody terms forbid bots; facts only, honest UA; no venue OK');
  update public.sources set manual_only = true, automation_restricted = true where slug = 'truckee-roundhouse';
  update public.sources set enabled = true where slug = 'truckee-roundhouse';
end $$;
do $$ begin
  if exists (select 1 from public.sources where slug = 'airport-holiday-block-party') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('airport-holiday-block-party', 'Holiday Block Party at Nonprofit Row', 'https://www.truckeeroundhouse.org/news/holidayblockparty2026',
     array['www.truckeeroundhouse.org'], 'curated_dates', 'community'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"Truckee Roundhouse post, checked 2026-12-01","title":"Holiday Block Party at Nonprofit Row","venueName":"Nonprofit Row, Truckee Tahoe Airport","address":"12116 Chandelle Way, Truckee, CA 96161","town":"Truckee","lat":39.320445227072,"lng":-120.149772863832,"url":"https://www.truckeeroundhouse.org/news/holidayblockparty2026","priceText":"Free","categories":["holiday","markets","family","community"],"dates":[{"date":"2026-12-10","start":"16:30","end":"20:30"}]}'::jsonb);
  perform private.record_source_terms('airport-holiday-block-party', 'permitted', array['feed']::text[], 'https://www.truckeeroundhouse.org/news/holidayblockparty2026',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'airport-holiday-block-party'), 'conductor', '2026-12-01', '2026-12-11',
    'Date listed on the Truckee Roundhouse post, checked 2026-12-01; hash is of our config; never fetched by the runner.');
  update public.sources set enabled = (current_date < date '2026-12-11') where slug = 'airport-holiday-block-party';
end $$;
do $$ begin
  if exists (select 1 from public.sources where slug = 'nvdm-discovery') then return; end if;
  insert into public.venues (name, normalized_name, address, town, area, lat, lng, geocoder, verified) values
    ('The Discovery', private.normalize_title('The Discovery'), '490 S. Center Street', 'Reno', 'reno_carson', 39.521403255363, -119.809371715623, 'admin', true)
    on conflict (normalized_name, town) do nothing;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('nvdm-discovery', 'The Discovery (Reno)', 'https://nvdm.org/events/', array['nvdm.org'], 'tribe', 'venue'::public.source_class, '24h', 2, 'review'::public.source_trust,
     '{"base":"https://nvdm.org","tz":"America/Los_Angeles","localTimes":true,"defaultCategories":["family","learning"],"ageTextByCategory":{"adults-only":"18+"},"filter":{"windowDays":120,"excludeCategorySlugs":["holiday-hours"]}}'::jsonb);
  perform private.record_source_terms('nvdm-discovery', 'permitted', array['api']::text[], 'https://nvdm.org/robots.txt',
    '85940038929705b5850c6dd2afa2e721996ba9f139c7ba403f588bd3500df757', 'conductor', '2026-12-01', '2027-12-01', 'No terms page; robots allows all; facts + link.');
  update public.sources set robots_checked_at = '2026-12-01', robots_hash = '85940038929705b5850c6dd2afa2e721996ba9f139c7ba403f588bd3500df757', ai_bots_blocked = false where slug = 'nvdm-discovery';
  update public.sources set enabled = true where slug = 'nvdm-discovery';
end $$;
do $$ begin
  if exists (select 1 from public.sources where slug = 'tdrpd-rec1' and config ? 'adultLocations') then return; end if;
  update public.sources set config = jsonb_set(
    jsonb_set(config, '{adultLocations}', '["community arts center"]'::jsonb),
    '{venues}',
    (config->'venues') || '[{"match":"community arts center|\\barts center\\b","name":"Truckee Community Arts Center","address":"10046 Church St, Truckee, CA 96161","lat":39.328984576966,"lng":-120.183398415446}]'::jsonb)
  where slug = 'tdrpd-rec1' and not (config ? 'adultLocations');
end $$;
-- END rows

do $$ begin
  if (select count(*) from public.sources s join (values
        ('truckee-roundhouse', 'mindbody_widget', 'community', array['widgets.mindbodyonline.com','www.truckeeroundhouse.org'], 4, '24h'),
        ('nvdm-discovery', 'tribe', 'venue', array['nvdm.org'], 2, '24h'),
        ('airport-holiday-block-party', 'curated_dates', 'community', array['www.truckeeroundhouse.org'], 1, '24h')
      ) e(slug, family, class, hosts, page_cap, cadence)
      on s.slug = e.slug and s.family = e.family and s.class::text = e.class and s.allowed_hosts = e.hosts and s.page_cap = e.page_cap and s.cadence = e.cadence) <> 3
     or not exists (select 1 from public.sources where slug = 'truckee-roundhouse' and manual_only and automation_restricted and config->>'readMode' = 'honest')
     or not exists (select 1 from public.sources where slug = 'nvdm-discovery' and not manual_only)
     or not exists (select 1 from public.sources where slug = 'airport-holiday-block-party' and family = 'curated_dates' and not manual_only)
     or not exists (select 1 from public.sources where slug = 'tdrpd-rec1' and config ? 'adultLocations' and not (config ? 'readMode') and page_cap = 80) then
    raise exception 'b4_sources_state';
  end if;
end $$;
-- END migration copy
select pg_temp.t($$(select not exists (
  select 1 from _b4_before b join public.sources s using (slug)
   where row(b.slug, b.enabled, b.trust, b.config, b.terms_note, b.terms_reviewed_at, b.terms_recheck_at, b.family, b.cadence, b.page_cap, b.manual_only, b.automation_restricted)
     is distinct from row(s.slug, s.enabled, s.trust, s.config, s.terms_note, s.terms_reviewed_at, s.terms_recheck_at, s.family, s.cadence, s.page_cap, s.manual_only, s.automation_restricted)
))$$, 'AC-B4-14 re-application leaves rows unchanged');

select * from finish();
rollback;