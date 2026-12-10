begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

select ok(exists (select 1 from public.sources
  where slug = 'kidzone-museum' and family = 'tribe' and enabled and not manual_only
    and not automation_restricted and trust = 'review' and cadence = '24h' and page_cap = 3
    and allowed_hosts = array['kidzonemuseum.org'] and allowed_methods = array['api']
    and ingest_disposition = 'permitted' and robots_checked_at is not null), 'scheduled reviewed source uses only the organizer API');
select ok(exists (select 1 from public.sources where slug = 'kidzone-museum'
  and config->>'base' = 'https://kidzonemuseum.org' and jsonb_array_length(config->'venueEventPaths') = 8
  and config->'venueEventPaths' ? '/event/family-room-4-2/' and config->'venueEventPaths' ? '/event/collage-creations/'),
  'venue evidence is limited to the eight reviewed programs');
select ok(exists (select 1 from public.venues where normalized_name = private.normalize_title('KidZone Museum')
  and town = 'Truckee' and area = 'truckee' and address like '11711 Donner Pass Road%' and verified and not outside_region),
  'verified museum address resolves to a Truckee venue');
select * from finish();
rollback;
