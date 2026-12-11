begin;
create extension if not exists pgtap with schema extensions;
select plan(5);
select ok(exists (select 1 from public.sources where slug = 'tahoe-xc' and enabled and trust = 'review' and not manual_only
  and ingest_disposition = 'permitted' and allowed_hosts = array['tahoexc.org'] and allowed_methods = array['feed']
  and family = 'ics_eventsmanager' and page_cap = 1 and cadence = '24h' and config->>'icsFormat' = 'tribe_list'),
  'Tahoe XC reads its permitted one-page organizer list at review trust');
select ok(exists (select 1 from public.venues where normalized_name = private.normalize_title('Tahoe XC') and town = 'Tahoe City'
  and area = 'tahoe_city_west_shore' and address like '925 Country Club%' and verified
  and abs(lat - 39.1971686) < 0.000001 and abs(lng + 120.1063621) < 0.000001), 'Tahoe XC resolves to the published lodge location');
select ok(exists (select 1 from public.sources where slug = 'north-tahoe-pud' and not enabled and trust = 'link_only'
  and ingest_disposition = 'permission_required' and allowed_methods = '{}' and terms_url = 'https://ntpud.org/privacy-policy/'),
  'district calendar remains directory-only pending redistribution permission');
select ok(exists (select 1 from public.list_sources_public() where homepage_url = 'https://ntpud.org/recreation-parks/things-to-do/events/'
  and status = 'link_only'), 'the directory links to the district calendar');
select ok(exists (select 1 from public.venues where normalized_name = private.normalize_title('Tahoe Donner Downhill Ski Resort')
  and town = 'Truckee' and area = 'truckee' and verified and abs(lat - 39.35519) < 0.000001 and abs(lng + 120.25904) < 0.000001),
  'the opening-day venue has a verified location and appears in Truckee area searches');
select * from finish();
rollback;
