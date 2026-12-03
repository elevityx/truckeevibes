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
               and s.robots_hash = e.robots and s.ai_bots_blocked = e.ai and s.robots_checked_at = date '2026-12-02')
            or (e.slug = 'lift-futurepreneurs' and s.trust = 'auto'
                and s.enabled = (current_date < date '2027-02-25') and s.ingest_disposition = 'permitted'
                and s.terms_reviewed_by = 'conductor' and (s.terms_recheck_at at time zone 'UTC')::date = date '2027-02-25'
                and s.terms_hash = encode(sha256(convert_to(s.config::text, 'UTF8')), 'hex')))) <> 2
     or not exists (select 1 from public.venues v where v.normalized_name = 'lift workspace' and v.town = 'Truckee'
                       and v.lat = 39.3185864 and v.lng = -120.146143 and v.area = 'truckee' and v.verified) then
    raise exception 'lift_sources_state';
  end if;
end $$;