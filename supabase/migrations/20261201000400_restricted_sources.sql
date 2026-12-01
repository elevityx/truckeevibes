-- Coverage Gaps B3a (#85, Spec_Coverage_Gaps_B3). Owner decision 2026-11-30 (verbatim): "I say ignore the notice and read them. ... I'm fine with getting a cease and desist." Four manual-only, automation-restricted sources read in honest mode (our crawler UA, robots.txt, facts only). Not built: Northstar (bot wall), Gar Woods (no upcoming events), Homewood (outside the site's region, lat 39.084 < 39.09). Data only: no function, no grant block (precedent 20261031000100_manual_sources.sql).

do $$
declare
  want text[] := array['tribe','ics','ics_chambermaster','ics_civicplus','ics_eventsmanager','rss','squarespace','jsonld','html','llm',
                       'html_finalsite','html_tahoedonner','wprest_crystalbay','curated_dates','rss_libcal','rec1_catalog','elfsight',
                       'alterra_events','parks_ca_cards'];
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
  if exists (select 1 from public.sources where slug = 'palisades-tahoe') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values ('palisades-tahoe', 'Palisades Tahoe', 'https://www.palisadestahoe.com/events-and-activities/events-calendar', '{www.palisadestahoe.com}', 'alterra_events', 'venue'::public.source_class, '24h', 1, 'review'::public.source_trust, '{"mapper":"manual_alterra","readMode":"honest","feedUrl":"https://www.palisadestahoe.com/events-and-activities/events-calendar","link":"https://www.palisadestahoe.com/events-and-activities/events-calendar","tz":"America/Los_Angeles","town":"Olympic Valley","dropTypes":["Camps and Clinics"],"defaultLocation":"The Village at Palisades Tahoe","venues":[{"displayName":"The Village at Palisades Tahoe","name":"The Village at Palisades Tahoe","address":"1750 Village East Rd, Olympic Valley, CA 96146","lat":39.197341,"lng":-120.23277},{"displayName":"Olympic Village Events Center","name":"Olympic Village Events Center","address":"1750 Village East Rd, Olympic Valley, CA 96146","lat":39.197341,"lng":-120.23277},{"displayName":"Palisades Base Area","name":"Palisades Tahoe Base Area","address":"1960 Squaw Valley Rd, Olympic Valley, CA 96146","lat":39.197542,"lng":-120.235695},{"displayName":"Palisades On-Mountain","name":"Palisades Tahoe (on mountain)","address":"1960 Squaw Valley Rd, Olympic Valley, CA 96146","lat":39.197542,"lng":-120.235695},{"displayName":"Palisades High Camp","name":"High Camp, Palisades Tahoe","address":"1960 Squaw Valley Rd, Olympic Valley, CA 96146","lat":39.197542,"lng":-120.235695},{"displayName":"Alpine Base Area","name":"Alpine Base Area, Palisades Tahoe","address":"2600 Alpine Meadows Rd, Alpine Meadows, CA 96146","lat":39.170244,"lng":-120.238773},{"displayName":"Alpine On-Mountain","name":"Alpine Meadows (on mountain), Palisades Tahoe","address":"2600 Alpine Meadows Rd, Alpine Meadows, CA 96146","lat":39.170244,"lng":-120.238773}]}'::jsonb);
  perform private.record_source_terms('palisades-tahoe', 'permitted', array['html']::text[], 'https://www.alterra.co/terms-of-use',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'palisades-tahoe'), 'owner', '2026-12-01', '2027-12-01', 'Manual read only (owner 2026-11-30, C&D risk accepted); Alterra terms forbid bots; facts only, honest UA; no venue OK');
  update public.sources set manual_only = true, automation_restricted = true where slug = 'palisades-tahoe';
  update public.sources set enabled = true where slug = 'palisades-tahoe';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'donner-memorial-sp') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values ('donner-memorial-sp', 'Donner Memorial State Park', 'https://www.parks.ca.gov/?page_id=503', '{www.parks.ca.gov}', 'parks_ca_cards', 'municipal'::public.source_class, '24h', 1, 'review'::public.source_trust, '{"mapper":"manual_parks_ca","readMode":"honest","feedUrl":"https://www.parks.ca.gov/?page_id=503","link":"https://www.parks.ca.gov/?page_id=503","tz":"America/Los_Angeles","town":"Truckee","venue":{"name":"Donner Memorial State Park","address":"12593 Donner Pass Rd, Truckee, CA 96161","lat":39.324649,"lng":-120.232491}}'::jsonb);
  perform private.record_source_terms('donner-memorial-sp', 'permitted', array['html']::text[], 'https://www.parks.ca.gov/ConditionsOfUse',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'donner-memorial-sp'), 'owner', '2026-12-01', '2027-12-01', 'Manual read only (owner 2026-11-30, C&D risk accepted); State Parks terms forbid bots; facts only, honest UA, no republishing beyond facts + link; no venue OK');
  update public.sources set manual_only = true, automation_restricted = true where slug = 'donner-memorial-sp';
  update public.sources set enabled = true where slug = 'donner-memorial-sp';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'clair-tappaan') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values ('clair-tappaan', 'Clair Tappaan Lodge', 'https://www.clairtappaanlodge.com/events-lake-tahoe/', '{www.clairtappaanlodge.com,core.service.elfsight.com}', 'elfsight', 'venue'::public.source_class, '24h', 1, 'review'::public.source_trust, '{"mapper":"manual_elfsight","readMode":"honest","widget":"a28da1af-8568-4882-bce5-7761b39c469a","feedUrl":"https://core.service.elfsight.com/p/boot/?w=a28da1af-8568-4882-bce5-7761b39c469a","link":"https://www.clairtappaanlodge.com/events-lake-tahoe/","locationIds":["c5ff5efb-4eaa-4c13-a637-26dc56621a70"],"tz":"America/Los_Angeles","town":"Norden","venue":{"name":"Clair Tappaan Lodge","address":"19940 Donner Pass Rd, Norden, CA 95724","lat":39.317461,"lng":-120.352414}}'::jsonb);
  perform private.record_source_terms('clair-tappaan', 'permitted', array['feed']::text[], 'https://www.clairtappaanlodge.com/terms/',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'clair-tappaan'), 'owner', '2026-12-01', '2027-12-01', 'Manual read only (owner 2026-11-30, C&D risk accepted); Sierra Club terms forbid bots (unverified); facts only, honest UA; no venue OK');
  update public.sources set manual_only = true, automation_restricted = true where slug = 'clair-tappaan';
  update public.sources set enabled = true where slug = 'clair-tappaan';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'tcpud-rec1') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values ('tcpud-rec1', 'Tahoe City PUD programs', 'https://secure.rec1.com/CA/tahoe-city-public-utility-district-ca/catalog', '{secure.rec1.com}', 'rec1_catalog', 'municipal'::public.source_class, '168h', 12, 'review'::public.source_trust, '{"readMode":"honest","catalogUrl":"https://secure.rec1.com/CA/tahoe-city-public-utility-district-ca/catalog","tabs":["youthprograms"],"tz":"America/Los_Angeles","town":"Tahoe City","venues":[{"match":"winter sports park|ice rink|sled","name":"Tahoe City Winter Sports Park","address":"251 N Lake Blvd, Tahoe City, CA 96145","lat":39.167885,"lng":-120.145061},{"match":"fairway","name":"Fairway Community Center","address":"330 Fairway Dr, Tahoe City, CA 96145","lat":39.169581,"lng":-120.148463}]}'::jsonb);
  perform private.record_source_terms('tcpud-rec1', 'permitted', array['html','api']::text[], 'https://www.civicplus.help/legal-center/docs/civicplus-terms-of-use',
    'b0f1ea35ac30d7127d7b9d38e83fe5d29712a8e5e2d32b1ee6a34031b02ca0b9', 'owner', '2026-12-01', '2027-12-01', 'Manual read only (owner 2026-11-30, C&D risk accepted); CivicPlus terms forbid bots; facts only, honest UA, weekly; no agency OK');
  update public.sources set manual_only = true, automation_restricted = true where slug = 'tcpud-rec1';
  update public.sources set enabled = true where slug = 'tcpud-rec1';
  update public.sources set robots_checked_at = '2026-11-30', robots_hash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', ai_bots_blocked = false where slug = 'tcpud-rec1';
end $$;

-- END rows

do $$ begin
  if (select count(*) from public.sources s join (values
        ('palisades-tahoe', 'alterra_events', array['www.palisadestahoe.com'], array['html'], 1, 'manual_alterra'),
        ('donner-memorial-sp', 'parks_ca_cards', array['www.parks.ca.gov'], array['html'], 1, 'manual_parks_ca'),
        ('clair-tappaan', 'elfsight', array['www.clairtappaanlodge.com','core.service.elfsight.com'], array['feed'], 1, 'manual_elfsight'),
        ('tcpud-rec1', 'rec1_catalog', array['secure.rec1.com'], array['html','api'], 12, null)
      ) e(slug, family, hosts, methods, page_cap, mapper)
      on s.slug = e.slug and s.family = e.family and s.allowed_hosts = e.hosts and s.allowed_methods = e.methods and s.page_cap = e.page_cap
         and s.config ->> 'readMode' = 'honest' and s.config ->> 'mapper' is not distinct from e.mapper
         and s.manual_only and s.automation_restricted and not s.strict_auto) <> 4
     or exists (select 1 from public.sources where automation_restricted and not manual_only)
     or exists (select 1 from public.sources where slug = 'tdrpd-rec1' and (config ? 'readMode' or page_cap <> 80))
     or exists (select 1 from public.sources where slug = 'homewood') then
    raise exception 'restricted_sources_state';
  end if;
end $$;
