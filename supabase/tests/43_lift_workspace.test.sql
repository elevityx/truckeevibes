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

-- AC-LW-06 migration re-run is a no-op (the whole file, after a runner-style robots_checked_at refresh; review r1 F1/F2)
update public.sources set robots_checked_at = now() where slug = 'lift-workspace';
create temp table _lw_snaps as
  select slug, updated_at, pg_temp.snap(slug) h from public.sources where slug in ('lift-workspace', 'lift-futurepreneurs');
create temp table _lw_venue_snap as select id, lat, lng, area, address, verified from public.venues where normalized_name = 'lift workspace';
select is(pg_temp.x($mig$
-- Lift Workspace (#166, Spec_Lift_Workspace). Proximity ICS subscribe feed + curated FuturePreneurs dates.
-- Data only; no function or grant block changes. Idempotent.

do $$
declare
  want text[] := array['ics_proximity'];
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

insert into public.venues (name, normalized_name, address, town, area, lat, lng, geocoder, verified) values
  ('Lift Workspace', private.normalize_title('Lift Workspace'), '10266 Truckee Airport Rd Suite C', 'Truckee',
   private.area_for(39.3185864, -120.146143), 39.3185864, -120.146143, 'admin', true)
  on conflict (normalized_name, town) do nothing;

update public.venues set address = '10266 Truckee Airport Rd Suite C', verified = true
 where normalized_name = 'lift workspace' and town = 'Truckee'
   and (address is distinct from '10266 Truckee Airport Rd Suite C' or not verified);

do $$ begin
  perform public.svc_set_venue_geocode(v.id, 39.3185864, -120.146143, 'admin')
   from public.venues v
   where v.normalized_name in ('lift workspace', 'lift cowork space') and v.lat is null;
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'lift-workspace') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('lift-workspace', 'Lift Workspace', 'https://members.liftworkspace.com/events',
     array['members.liftworkspace.com'], 'ics_proximity', 'venue'::public.source_class, '24h', 1, 'review'::public.source_trust,
     '{"icsUrl":"https://members.liftworkspace.com/events/ics","tz":"America/Los_Angeles","venue":{"name":"Lift Workspace","address":"10266 Truckee Airport Rd Suite C, Truckee, CA 96161","town":"Truckee"},"defaultCategories":["community","learning"]}'::jsonb);
  perform private.record_source_terms('lift-workspace', 'permitted', array['feed']::text[], 'https://members.liftworkspace.com/robots.txt',
    'e5c4b84484ee4216e9373be99380320c25dd94805f99f0a805846f087636553f', 'conductor', '2026-12-02', '2027-12-02',
    'No terms on the members portal; Proximity posts only a privacy policy; robots allows all; public ICS subscribe feed. Facts + link only.');
  update public.sources set robots_checked_at = '2026-12-02', robots_hash = 'e5c4b84484ee4216e9373be99380320c25dd94805f99f0a805846f087636553f',
         ai_bots_blocked = false where slug = 'lift-workspace';
  update public.sources set enabled = true where slug = 'lift-workspace';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'lift-futurepreneurs') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('lift-futurepreneurs', 'FuturePreneurs Club Monthly Meetup', 'https://members.liftworkspace.com/events/30-sep-2026-futurepreneurs-club-monthly-meetup',
     array['members.liftworkspace.com'], 'curated_dates', 'community'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"Lift event page dates list, checked 2026-12-02","title":"FuturePreneurs Club Monthly Meetup","venueName":"Lift Workspace","address":"10266 Truckee Airport Rd Suite C, Truckee, CA 96161","town":"Truckee","lat":39.3185864,"lng":-120.146143,"url":"https://members.liftworkspace.com/events/30-sep-2026-futurepreneurs-club-monthly-meetup","categories":["learning","community"],"dates":[{"date":"2026-12-16","start":"17:30","end":"18:30"},{"date":"2027-01-27","start":"17:30","end":"18:30"},{"date":"2027-02-24","start":"17:30","end":"18:30"}]}'::jsonb);
  perform private.record_source_terms('lift-futurepreneurs', 'permitted', array['feed']::text[], 'https://members.liftworkspace.com/events/30-sep-2026-futurepreneurs-club-monthly-meetup',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'lift-futurepreneurs'), 'conductor', '2026-12-02', '2027-02-25',
    'Dates listed on Lift''s own event page, checked 2026-12-02; hash is of our config; never fetched by the runner.');
  update public.sources set enabled = (current_date < date '2027-02-25') where slug = 'lift-futurepreneurs';
end $$;

do $$ begin
  if (select count(*) from public.sources s join (values
        ('lift-workspace', 'Lift Workspace', 'https://members.liftworkspace.com/events',
         array['members.liftworkspace.com'], 'ics_proximity', 'venue', 1, array['feed'], 'e5c4b84484ee4216e9373be99380320c25dd94805f99f0a805846f087636553f', false,
         '{"icsUrl":"https://members.liftworkspace.com/events/ics","tz":"America/Los_Angeles","venue":{"name":"Lift Workspace","address":"10266 Truckee Airport Rd Suite C, Truckee, CA 96161","town":"Truckee"},"defaultCategories":["community","learning"]}'::jsonb),
        ('lift-futurepreneurs', 'FuturePreneurs Club Monthly Meetup', 'https://members.liftworkspace.com/events/30-sep-2026-futurepreneurs-club-monthly-meetup',
         array['members.liftworkspace.com'], 'curated_dates', 'community', 1, array['feed'], null, false,
         '{"tz":"America/Los_Angeles","provenance":"Lift event page dates list, checked 2026-12-02","title":"FuturePreneurs Club Monthly Meetup","venueName":"Lift Workspace","address":"10266 Truckee Airport Rd Suite C, Truckee, CA 96161","town":"Truckee","lat":39.3185864,"lng":-120.146143,"url":"https://members.liftworkspace.com/events/30-sep-2026-futurepreneurs-club-monthly-meetup","categories":["learning","community"],"dates":[{"date":"2026-12-16","start":"17:30","end":"18:30"},{"date":"2027-01-27","start":"17:30","end":"18:30"},{"date":"2027-02-24","start":"17:30","end":"18:30"}]}'::jsonb)
      ) e(slug, name, url, hosts, family, class, page_cap, methods, robots, ai, config)
      on s.slug = e.slug and s.name = e.name and s.homepage_url = e.url and s.allowed_hosts = e.hosts and s.family = e.family
         and s.class::text = e.class and s.page_cap = e.page_cap and s.cadence = '24h' and not s.manual_only and not s.strict_auto
         and s.allowed_methods = e.methods and s.config = e.config
         and ((e.slug = 'lift-workspace' and s.trust = 'review' and s.enabled and s.ingest_disposition = 'permitted'
               and s.terms_reviewed_by = 'conductor' and (s.terms_recheck_at at time zone 'UTC')::date = date '2027-12-02'
               and s.robots_hash = e.robots and s.ai_bots_blocked = e.ai)
            or (e.slug = 'lift-futurepreneurs' and s.trust = 'auto'
                and s.enabled = (current_date < date '2027-02-25') and s.ingest_disposition = 'permitted'
                and s.terms_reviewed_by = 'conductor' and (s.terms_recheck_at at time zone 'UTC')::date = date '2027-02-25'
                and s.terms_hash = encode(sha256(convert_to(s.config::text, 'UTF8')), 'hex')))) <> 2
     or not exists (select 1 from public.venues v where v.normalized_name = 'lift workspace' and v.town = 'Truckee'
                       and v.lat = 39.3185864 and v.lng = -120.146143 and v.area = 'truckee' and v.verified) then
    raise exception 'lift_sources_state';
  end if;
end $$;
$mig$), 'OK', 'AC-LW-06 whole migration re-runs without error');
select pg_temp.t($$(select count(*) = 2 from public.sources s join _lw_snaps b using (slug) where s.updated_at is not distinct from b.updated_at and pg_temp.snap(s.slug) = b.h)$$,
  'AC-LW-06 re-run leaves both source rows unchanged');
select pg_temp.t($$(select count(*) = 1 from public.venues v join _lw_venue_snap b using (id) where (v.lat, v.lng, v.area, v.address, v.verified) is not distinct from (b.lat, b.lng, b.area, b.address, b.verified))$$,
  'AC-LW-06 re-run leaves the venue unchanged');
select pg_temp.eq($$(select address || '|' || verified::text from public.venues where normalized_name = 'lift workspace' and town = 'Truckee')$$,
  '10266 Truckee Airport Rd Suite C|true', 'AC-LW-06 venue address and verified');

-- AC-LW-06 prod shape: an old ungeocoded Lift Workspace row (other address, not verified) and a Lift CoWork Space row with no town
delete from public.venues where normalized_name in ('lift workspace', 'lift cowork space') and not exists (select 1 from public.events e where e.venue_id = venues.id) and not exists (select 1 from public.source_events se where se.venue_id = venues.id);
insert into public.venues (name, normalized_name, address, town, geocode_attempts, verified) values
  ('Lift Workspace', 'lift workspace', '10266 Truckee Tahoe Airport Rd, Truckee, CA 96161', 'Truckee', 3, false),
  ('Lift CoWork Space', 'lift cowork space', null, null, 3, false);
select is(pg_temp.x($mig$
-- Lift Workspace (#166, Spec_Lift_Workspace). Proximity ICS subscribe feed + curated FuturePreneurs dates.
-- Data only; no function or grant block changes. Idempotent.

do $$
declare
  want text[] := array['ics_proximity'];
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

insert into public.venues (name, normalized_name, address, town, area, lat, lng, geocoder, verified) values
  ('Lift Workspace', private.normalize_title('Lift Workspace'), '10266 Truckee Airport Rd Suite C', 'Truckee',
   private.area_for(39.3185864, -120.146143), 39.3185864, -120.146143, 'admin', true)
  on conflict (normalized_name, town) do nothing;

update public.venues set address = '10266 Truckee Airport Rd Suite C', verified = true
 where normalized_name = 'lift workspace' and town = 'Truckee'
   and (address is distinct from '10266 Truckee Airport Rd Suite C' or not verified);

do $$ begin
  perform public.svc_set_venue_geocode(v.id, 39.3185864, -120.146143, 'admin')
   from public.venues v
   where v.normalized_name in ('lift workspace', 'lift cowork space') and v.lat is null;
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'lift-workspace') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('lift-workspace', 'Lift Workspace', 'https://members.liftworkspace.com/events',
     array['members.liftworkspace.com'], 'ics_proximity', 'venue'::public.source_class, '24h', 1, 'review'::public.source_trust,
     '{"icsUrl":"https://members.liftworkspace.com/events/ics","tz":"America/Los_Angeles","venue":{"name":"Lift Workspace","address":"10266 Truckee Airport Rd Suite C, Truckee, CA 96161","town":"Truckee"},"defaultCategories":["community","learning"]}'::jsonb);
  perform private.record_source_terms('lift-workspace', 'permitted', array['feed']::text[], 'https://members.liftworkspace.com/robots.txt',
    'e5c4b84484ee4216e9373be99380320c25dd94805f99f0a805846f087636553f', 'conductor', '2026-12-02', '2027-12-02',
    'No terms on the members portal; Proximity posts only a privacy policy; robots allows all; public ICS subscribe feed. Facts + link only.');
  update public.sources set robots_checked_at = '2026-12-02', robots_hash = 'e5c4b84484ee4216e9373be99380320c25dd94805f99f0a805846f087636553f',
         ai_bots_blocked = false where slug = 'lift-workspace';
  update public.sources set enabled = true where slug = 'lift-workspace';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'lift-futurepreneurs') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('lift-futurepreneurs', 'FuturePreneurs Club Monthly Meetup', 'https://members.liftworkspace.com/events/30-sep-2026-futurepreneurs-club-monthly-meetup',
     array['members.liftworkspace.com'], 'curated_dates', 'community'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"Lift event page dates list, checked 2026-12-02","title":"FuturePreneurs Club Monthly Meetup","venueName":"Lift Workspace","address":"10266 Truckee Airport Rd Suite C, Truckee, CA 96161","town":"Truckee","lat":39.3185864,"lng":-120.146143,"url":"https://members.liftworkspace.com/events/30-sep-2026-futurepreneurs-club-monthly-meetup","categories":["learning","community"],"dates":[{"date":"2026-12-16","start":"17:30","end":"18:30"},{"date":"2027-01-27","start":"17:30","end":"18:30"},{"date":"2027-02-24","start":"17:30","end":"18:30"}]}'::jsonb);
  perform private.record_source_terms('lift-futurepreneurs', 'permitted', array['feed']::text[], 'https://members.liftworkspace.com/events/30-sep-2026-futurepreneurs-club-monthly-meetup',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'lift-futurepreneurs'), 'conductor', '2026-12-02', '2027-02-25',
    'Dates listed on Lift''s own event page, checked 2026-12-02; hash is of our config; never fetched by the runner.');
  update public.sources set enabled = (current_date < date '2027-02-25') where slug = 'lift-futurepreneurs';
end $$;

do $$ begin
  if (select count(*) from public.sources s join (values
        ('lift-workspace', 'Lift Workspace', 'https://members.liftworkspace.com/events',
         array['members.liftworkspace.com'], 'ics_proximity', 'venue', 1, array['feed'], 'e5c4b84484ee4216e9373be99380320c25dd94805f99f0a805846f087636553f', false,
         '{"icsUrl":"https://members.liftworkspace.com/events/ics","tz":"America/Los_Angeles","venue":{"name":"Lift Workspace","address":"10266 Truckee Airport Rd Suite C, Truckee, CA 96161","town":"Truckee"},"defaultCategories":["community","learning"]}'::jsonb),
        ('lift-futurepreneurs', 'FuturePreneurs Club Monthly Meetup', 'https://members.liftworkspace.com/events/30-sep-2026-futurepreneurs-club-monthly-meetup',
         array['members.liftworkspace.com'], 'curated_dates', 'community', 1, array['feed'], null, false,
         '{"tz":"America/Los_Angeles","provenance":"Lift event page dates list, checked 2026-12-02","title":"FuturePreneurs Club Monthly Meetup","venueName":"Lift Workspace","address":"10266 Truckee Airport Rd Suite C, Truckee, CA 96161","town":"Truckee","lat":39.3185864,"lng":-120.146143,"url":"https://members.liftworkspace.com/events/30-sep-2026-futurepreneurs-club-monthly-meetup","categories":["learning","community"],"dates":[{"date":"2026-12-16","start":"17:30","end":"18:30"},{"date":"2027-01-27","start":"17:30","end":"18:30"},{"date":"2027-02-24","start":"17:30","end":"18:30"}]}'::jsonb)
      ) e(slug, name, url, hosts, family, class, page_cap, methods, robots, ai, config)
      on s.slug = e.slug and s.name = e.name and s.homepage_url = e.url and s.allowed_hosts = e.hosts and s.family = e.family
         and s.class::text = e.class and s.page_cap = e.page_cap and s.cadence = '24h' and not s.manual_only and not s.strict_auto
         and s.allowed_methods = e.methods and s.config = e.config
         and ((e.slug = 'lift-workspace' and s.trust = 'review' and s.enabled and s.ingest_disposition = 'permitted'
               and s.terms_reviewed_by = 'conductor' and (s.terms_recheck_at at time zone 'UTC')::date = date '2027-12-02'
               and s.robots_hash = e.robots and s.ai_bots_blocked = e.ai)
            or (e.slug = 'lift-futurepreneurs' and s.trust = 'auto'
                and s.enabled = (current_date < date '2027-02-25') and s.ingest_disposition = 'permitted'
                and s.terms_reviewed_by = 'conductor' and (s.terms_recheck_at at time zone 'UTC')::date = date '2027-02-25'
                and s.terms_hash = encode(sha256(convert_to(s.config::text, 'UTF8')), 'hex')))) <> 2
     or not exists (select 1 from public.venues v where v.normalized_name = 'lift workspace' and v.town = 'Truckee'
                       and v.lat = 39.3185864 and v.lng = -120.146143 and v.area = 'truckee' and v.verified) then
    raise exception 'lift_sources_state';
  end if;
end $$;
$mig$), 'OK', 'AC-LW-06 migration applies over the prod-shape venue rows');
select pg_temp.eq($$(select string_agg(normalized_name || ':' || lat::text || '/' || lng::text || '/' || area || '/' || coalesce(address, '-') || '/' || verified::text, ' ; ' order by normalized_name) from public.venues where normalized_name in ('lift workspace', 'lift cowork space'))$$,
  'lift cowork space:39.3185864/-120.146143/truckee/-/false ; lift workspace:39.3185864/-120.146143/truckee/10266 Truckee Airport Rd Suite C/true',
  'AC-LW-06 both prod-shape rows geocoded; Lift Workspace address fixed and verified');

-- AC-LW-06 ingest resolves the seeded venue and lands in review (grants issued once)
create function pg_temp.lift_item() returns jsonb language sql as $$
  select jsonb_build_object(
    'externalKey', 'lift-fixture-lunch#',
    'title', 'Sample Learning Lunch',
    'startsAt', to_char((current_date + 7)::timestamp at time zone 'UTC', 'YYYY-MM-DD"T"20:00:00"Z"'),
    'endsAt', to_char((current_date + 7)::timestamp at time zone 'UTC', 'YYYY-MM-DD"T"21:00:00"Z"'),
    'allDay', false, 'timeKnown', true, 'tz', 'America/Los_Angeles',
    'venueName', 'Lift Workspace', 'address', '10266 Truckee Airport Rd Suite C, Truckee, CA 96161', 'town', 'Truckee',
    'url', 'https://members.liftworkspace.com/events/sample-learning-lunch',
    'categoriesHint', jsonb_build_array('learning', 'community'),
    'priceKind', 'free', 'age', 'unknown'
  )
$$;
update public.sources set next_due_at = now() + interval '1 day' where slug <> 'lift-workspace' and next_due_at <= now();
update public.sources set next_due_at = now() - interval '1 minute' where slug = 'lift-workspace';
create temp table _lw_grants as select public.svc_issue_run_grants() as body;
create temp table _lw_grant as select g ->> 'grant' as tok from jsonb_array_elements((select body -> 'grants' from _lw_grants)) g where g #>> '{source,slug}' = 'lift-workspace';
select pg_temp.t($$(select count(*) = 1 and bool_and(tok is not null) from _lw_grant)$$, 'AC-LW-06 one grant for lift-workspace');
create temp table _lw_batch as select public.svc_ingest_batch((select tok from _lw_grant),
  jsonb_build_object('status', 'ok', 'started_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'http_status', 200, 'parser_version', 'ics_proximity.1'),
  jsonb_build_array(pg_temp.lift_item())) as r;
select pg_temp.eq($$(select r ->> 'status' from _lw_batch)$$, 'ok', 'AC-LW-06 ingest batch ok');
do $$ declare r jsonb; i int := 0; begin
  loop r := public.svc_cluster_and_publish(500); i := i + 1; exit when coalesce((r ->> 'remaining')::int, 0) = 0 or i > 10; end loop;
end $$;
select pg_temp.eq($$(select v.normalized_name || '/' || v.area from public.events e join public.venues v on v.id = e.venue_id join public.source_events se on se.cluster_id = e.id where se.external_key = 'lift-fixture-lunch#')$$,
  'lift workspace/truckee', 'AC-LW-06 event resolves to the Lift Workspace venue in truckee');
select pg_temp.eq($$(select e.status::text from public.events e join public.source_events se on se.cluster_id = e.id where se.external_key = 'lift-fixture-lunch#')$$,
  'pending', 'AC-LW-06 review trust leaves the event pending (not on the list anyone on the internet can see)');

select * from finish();
rollback;