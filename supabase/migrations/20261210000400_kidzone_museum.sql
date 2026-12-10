-- The museum calendar links to its Tribe REST service. On 2026-12-10 the list's
-- 50 upcoming occurrences matched the API by organizer permalink and start/end.
do $$
declare
  robots_sha constant text := 'cde34ae71325970b29ea4797b3be208e696b21a7e46b45de094ea1b5867dbab4';
begin
  if exists (select 1 from public.sources where slug = 'kidzone-museum') then return; end if;
  -- The museum's hours/directions page identifies this address. Coordinates are
  -- from the US Census address geocoder. Keep any existing reviewed venue.
  insert into public.venues (name, normalized_name, address, town, area, lat, lng, geocoder, verified)
    values ('KidZone Museum', private.normalize_title('KidZone Museum'), '11711 Donner Pass Road, Truckee, CA 96161',
      'Truckee', private.area_for(39.326015771165, -120.214278336622), 39.326015771165, -120.214278336622, 'census', true)
    on conflict (normalized_name, town) do nothing;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config)
    values ('kidzone-museum', 'KidZone Museum', 'https://kidzonemuseum.org/calendar-list/', array['kidzonemuseum.org'],
      'tribe', 'venue', '24h', 3, 'review', '{
        "base":"https://kidzonemuseum.org","tz":"America/Los_Angeles","defaultCategories":["family","kids","learning"],
        "venue":{"name":"KidZone Museum","address":"11711 Donner Pass Road, Truckee, CA 96161","town":"Truckee","lat":39.326015771165,"lng":-120.214278336622},
        "venueEventPaths":[
          "/event/bilingual-singalong-with-music-together-teacher-brooke-chabot-2/",
          "/event/collage-creations/",
          "/event/family-room-4-2/",
          "/event/headwaters-after-school-ecology-program/",
          "/event/headwaters-snow-science-field-camp-grades-3-5/",
          "/event/headwaters-snow-science-field-camp-grades-6-9/",
          "/event/messy-art-and-science-camp-colors-and-chemistry/",
          "/event/puppets-song-and-fingerplay-with-chris-arth/"
        ]}'::jsonb);
  perform private.record_source_terms('kidzone-museum', 'permitted', array['api'], 'https://kidzonemuseum.org/robots.txt',
    robots_sha, 'conductor', '2026-12-10', '2027-12-10',
    'Organizer links its Tribe API. Robots allows the endpoint with a 20s crawl delay. Reviewed linked privacy policy. Event facts and organizer links only.');
  update public.sources set robots_checked_at = '2026-12-10T21:25:38Z', robots_hash = robots_sha, ai_bots_blocked = false
    where slug = 'kidzone-museum';
  update public.sources set enabled = true where slug = 'kidzone-museum';
end $$;
