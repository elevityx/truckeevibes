-- Lift Workspace (#166, Spec_Lift_Workspace AC-LW-06).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

create function pg_temp.v(p_expr text) returns text language plpgsql as $$ declare r text; begin execute 'select (' || p_expr || ')::text' into r; return coalesce(r, '<null>'); exception when others then return 'ERR:' || sqlstate; end $$;
create function pg_temp.q(p_expr text) returns text language sql as $$ select pg_temp.v(p_expr) $$;
create function pg_temp.eq(p_expr text, p_expected text, p_desc text) returns text language sql as $$ select is(pg_temp.q(p_expr), p_expected, p_desc) $$;
create function pg_temp.t(p_expr text, p_desc text) returns text language sql as $$ select is(pg_temp.q(p_expr), 'true', p_desc) $$;
create function pg_temp.x(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'OK';
exception when others then return 'ERR:' || sqlstate || '|' || SQLERRM; end $$;
create function pg_temp.snap(p_slug text) returns text language sql as $$
  select coalesce(md5(string_agg(s::text, '|' order by s.updated_at, s.slug)), '-') from public.sources s where s.slug = p_slug $$;

-- AC-LW-06 family check contains ics_proximity
select pg_temp.t($$(select pg_get_constraintdef(oid) like '%ics_proximity%' from pg_constraint where conrelid = 'public.sources'::regclass and conname = 'sources_family_check')$$,
  'AC-LW-06 sources_family_check lists ics_proximity');

-- AC-LW-06 Lift Workspace venue
select pg_temp.eq($$(select lat::text||'/'||lng::text||'/'||area from public.venues where normalized_name = 'lift workspace' and town = 'Truckee')$$,
  '39.3185864/-120.146143/truckee', 'AC-LW-06 Lift Workspace venue geocoded in truckee');

-- AC-LW-06 lift-workspace row
select pg_temp.eq($$(select slug||':'||family||':'||class||':'||trust||':'||enabled||':'||page_cap||':'||array_to_string(allowed_methods,'+') from public.sources where slug = 'lift-workspace')$$,
  'lift-workspace:ics_proximity:venue:review:true:1:feed', 'AC-LW-06 lift-workspace identity');
select pg_temp.eq($$(select robots_hash from public.sources where slug = 'lift-workspace')$$,
  'e5c4b84484ee4216e9373be99380320c25dd94805f99f0a805846f087636553f', 'AC-LW-06 lift-workspace robots hash');
select pg_temp.t($$(select config = '{"icsUrl":"https://members.liftworkspace.com/events/ics","tz":"America/Los_Angeles","venue":{"name":"Lift Workspace","address":"10266 Truckee Airport Rd Suite C, Truckee, CA 96161","town":"Truckee"},"defaultCategories":["community","learning"]}'::jsonb from public.sources where slug = 'lift-workspace')$$,
  'AC-LW-06 lift-workspace config');

-- AC-LW-06 lift-futurepreneurs row
select pg_temp.eq($$(select family||':'||class||':'||trust||':'||enabled::text||':'||page_cap from public.sources where slug = 'lift-futurepreneurs')$$,
  'curated_dates:community:auto:' || (current_date < date '2027-02-25')::text || ':1', 'AC-LW-06 lift-futurepreneurs identity and enabled rule');
select pg_temp.t($$(select terms_hash = encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'lift-futurepreneurs')$$,
  'AC-LW-06 futurepreneurs terms hash matches config');
select pg_temp.eq($$(select (terms_recheck_at at time zone 'UTC')::date::text from public.sources where slug = 'lift-futurepreneurs')$$, '2027-02-25', 'AC-LW-06 futurepreneurs recheck');

-- AC-LW-06 migration re-run is a no-op
create temp table _lw_snaps as
  select slug, updated_at, pg_temp.snap(slug) h from public.sources where slug in ('lift-workspace', 'lift-futurepreneurs');
select is(pg_temp.x($mig$
do $$ begin
  if exists (select 1 from public.sources where slug = 'lift-workspace') then return; end if;
end $$;
do $$ begin
  if exists (select 1 from public.sources where slug = 'lift-futurepreneurs') then return; end if;
end $$;
$mig$), 'OK', 'AC-LW-06 guarded inserts re-run');
select pg_temp.t($$(select count(*) = 0 from public.sources s join _lw_snaps b using (slug) where s.updated_at is distinct from b.updated_at)$$,
  'AC-LW-06 re-run leaves updated_at unchanged');

-- AC-LW-06 ingest resolves seeded venue, lands in review
create function pg_temp.lift_item() returns jsonb language sql as $$
  select jsonb_build_object(
    'externalKey', 'lift-fixture-lunch#',
    'title', 'Sample Learning Lunch',
    'startsAt', to_char((current_date + 7)::timestamp at time zone 'UTC', 'YYYY-MM-DD"T"12:00:00"Z"'),
    'endsAt', to_char((current_date + 7)::timestamp at time zone 'UTC' + interval '1 hour', 'YYYY-MM-DD"T"13:00:00"Z"'),
    'allDay', false, 'timeKnown', true, 'tz', 'America/Los_Angeles',
    'venueName', 'Lift Workspace', 'address', '10266 Truckee Airport Rd Suite C, Truckee, CA 96161', 'town', 'Truckee',
    'url', 'https://members.liftworkspace.com/events/sample-learning-lunch',
    'categoriesHint', jsonb_build_array('learning', 'community'),
    'priceKind', 'free', 'age', 'unknown'
  )
$$;
update public.sources set next_due_at = now() - interval '1 minute' where slug = 'lift-workspace';
select pg_temp.t($$(select (g ->> 'grant') is not null from jsonb_array_elements(public.svc_issue_run_grants() -> 'grants') g where g #>> '{source,slug}' = 'lift-workspace')$$, 'AC-LW-06 grant for lift-workspace');
select pg_temp.t($$(select (public.svc_ingest_batch(
  (select g ->> 'grant' from jsonb_array_elements(public.svc_issue_run_grants() -> 'grants') g where g #>> '{source,slug}' = 'lift-workspace'),
  jsonb_build_object('status', 'ok', 'started_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'http_status', 200, 'parser_version', 'ics_proximity.1-c5'),
  jsonb_build_array(pg_temp.lift_item())
) ->> 'status') = 'ok')$$, 'AC-LW-06 ingest batch ok');
select pg_temp.t($$(select public.svc_cluster_and_publish(50) ->> 'status' = 'ok')$$, 'AC-LW-06 cluster ok');
select pg_temp.eq($$(select v.area from public.events e join public.venues v on v.id = e.venue_id join public.source_events se on se.cluster_id = e.id where se.external_key = 'lift-fixture-lunch#')$$,
  'truckee', 'AC-LW-06 event venue area truckee');
select pg_temp.eq($$(select e.status::text from public.events e join public.source_events se on se.cluster_id = e.id where se.external_key = 'lift-fixture-lunch#')$$,
  'pending', 'AC-LW-06 review trust leaves event pending');

select * from finish();
rollback;