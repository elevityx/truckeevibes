-- Coverage Gaps B4 (#98, Spec_Coverage_Gaps_B4). Owner decision 2026-11-30 (verbatim): honest manual reads for restricted sources accepted with C&D risk.
-- Roundhouse Mindbody widget, airport Holiday Block Party (curated_dates), The Discovery Reno (tribe), TDRPD Community Arts Center adult classes.
-- Not built: TTAD calendar (board meetings only), KidZone (403). Data only; no function or grant block changes.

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