-- Newsletter N2 fixture pack (Spec §5.5–5.7, §10). Hand-maintained; goldens in nl_expected.json are derived from these rows
-- by an independent implementation of §5.5/§5.6 (see the N2a-1 PR notes), never from the SQL under test.
-- Load: \ir fixtures/nl_events.sql in 45_newsletter_issues.test.sql (includes core named events below).

-- Venues
insert into public.venues (id, name, normalized_name, town, address, area, lat, lng, geocoder, verified)
values ('a1500000-0000-4000-8000-000000000010', 'Nl Test Hall', private.normalize_title('Nl Test Hall'),
        'Truckee', '1 Nl Test Ave, Truckee', 'truckee', 39.328, -120.183, 'admin', true)
on conflict (id) do nothing;

insert into public.venues (id, name, normalized_name, town, address, area, lat, lng, geocoder, verified)
values ('a1500000-0000-4000-8000-000000000011', 'Nl Kings Room', private.normalize_title('Nl Kings Room'),
        'Kings Beach', '1 Nl Test Ave, Kings Beach', 'kings_beach_north_shore', 39.237, -120.02, 'admin', true)
on conflict (id) do nothing;

insert into public.venues (id, name, normalized_name, town, address, area, lat, lng, geocoder, verified)
values ('a1500000-0000-4000-8000-000000000012', 'Nl Tahoe Stage', private.normalize_title('Nl Tahoe Stage'),
        'Tahoe City', '1 Nl Test Ave, Tahoe City', 'tahoe_city_west_shore', 39.17, -120.14, 'admin', true)
on conflict (id) do nothing;

insert into public.venues (id, name, normalized_name, town, address, area, lat, lng, geocoder, verified)
values ('a1500000-0000-4000-8000-000000000013', 'Nl Incline Lodge', private.normalize_title('Nl Incline Lodge'),
        'Incline Village', '1 Nl Test Ave, Incline Village', 'incline_crystal_bay', 39.25, -119.95, 'admin', true)
on conflict (id) do nothing;

insert into public.venues (id, name, normalized_name, town, address, area, lat, lng, geocoder, verified)
values ('a1500000-0000-4000-8000-000000000014', 'Nl Reno Outpost', private.normalize_title('Nl Reno Outpost'),
        'Reno', '1 Nl Test Ave, Reno', 'reno_carson', 39.53, -119.81, 'admin', true)
on conflict (id) do nothing;

insert into public.venues (id, name, normalized_name, town, address, area, lat, lng, geocoder, verified)
values ('a1500000-0000-4000-8000-000000000015', 'Nl Donner Deck', private.normalize_title('Nl Donner Deck'),
        'Truckee', '1 Nl Test Ave, Truckee', 'donner_lake', 39.32, -120.28, 'admin', true)
on conflict (id) do nothing;

insert into public.venues (id, name, normalized_name, town, address, area, lat, lng, geocoder, verified)
values ('a1500000-0000-4000-8000-000000000016', 'Nl Olympic Hall', private.normalize_title('Nl Olympic Hall'),
        'Olympic Valley', '1 Nl Test Ave, Olympic Valley', 'olympic_valley_northstar', 39.2, -120.24, 'admin', true)
on conflict (id) do nothing;

-- Series (storytime)
insert into public.series (id, source_id, source_uid, title)
select 'b1500000-0000-4000-8000-000000000099', s.id, 'nl-fixture-story', 'Preschool Storytime'
  from public.sources s where s.slug = 'libcal-truckee' limit 1
on conflict (id) do nothing;

-- Named scoring events (001 Wooten, 002 Storytime)
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000001', r.id, 'nl-ev-000001', 'Wooten Brothers live',
  private.normalize_title('Wooten Brothers live'),
  'Nl fixture event 1.', '2026-12-09 03:00:00+00', true, '2026-12-09',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', true, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000002', r.id, 'nl-ev-000002', 'Preschool Storytime',
  private.normalize_title('Preschool Storytime'),
  'Nl fixture event 2.', '2026-12-11 17:00:00+00', true, '2026-12-11',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'free', 'b1500000-0000-4000-8000-000000000099'
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;

-- Exclusion vectors (003–008)
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000003', r.id, 'nl-ev-000003', 'Ghost Gig',
  private.normalize_title('Ghost Gig'),
  'Nl fixture event 3.', '2026-12-09 18:00:00+00', true, '2026-12-09',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'hidden', null, false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000004', r.id, 'nl-ev-000004', 'Owner Drop Event',
  private.normalize_title('Owner Drop Event'),
  'Nl fixture event 4.', '2026-12-09 18:00:00+00', true, '2026-12-09',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000005', r.id, 'nl-ev-000005', 'Reno Showcase',
  private.normalize_title('Reno Showcase'),
  'Nl fixture event 5.', '2026-12-10 18:00:00+00', true, '2026-12-10',
  'a1500000-0000-4000-8000-000000000014', 'reno_carson', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000006', r.id, 'nl-ev-000006', 'Closed Tonight for repairs',
  private.normalize_title('Closed Tonight for repairs'),
  'Nl fixture event 6.', '2026-12-10 18:00:00+00', true, '2026-12-10',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000007', r.id, 'nl-ev-000007', 'Staff Development Day',
  private.normalize_title('Staff Development Day'),
  'Nl fixture event 7.', '2026-12-11 18:00:00+00', true, '2026-12-11',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000008', r.id, 'nl-ev-000008', 'No School Friday',
  private.normalize_title('No School Friday'),
  'Nl fixture event 8.', '2026-12-12 18:00:00+00', true, '2026-12-12',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;

-- Week W-2026-12-07 pool (009+)
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000009', r.id, 'nl-ev-000009', 'New Show Festival',
  private.normalize_title('New Show Festival'),
  'Nl fixture event 9.', '2026-12-09 23:00:00+00', true, '2026-12-09',
  'a1500000-0000-4000-8000-000000000016', 'olympic_valley_northstar', 'pending', null, false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000010', r.id, 'nl-ev-000010', 'Snowplay Festival',
  private.normalize_title('Snowplay Festival'),
  'Nl fixture event 10.', '2026-12-11 20:00:00+00', true, '2026-12-11',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', true, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000011', r.id, 'nl-ev-000011', 'Community Potluck',
  private.normalize_title('Community Potluck'),
  'Nl fixture event 11.', '2026-12-08 19:00:00+00', true, '2026-12-08',
  'a1500000-0000-4000-8000-000000000011', 'kings_beach_north_shore', 'published', '2026-12-01 12:00:00+00', false, 'free', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000012', r.id, 'nl-ev-000012', 'Art Opening Night',
  private.normalize_title('Art Opening Night'),
  'Nl fixture event 12.', '2026-12-10 21:00:00+00', true, '2026-12-10',
  'a1500000-0000-4000-8000-000000000012', 'tahoe_city_west_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000013', r.id, 'nl-ev-000013', 'Kids Science Lab',
  private.normalize_title('Kids Science Lab'),
  'Nl fixture event 13.', '2026-12-12 17:00:00+00', true, '2026-12-12',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'free', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000014', r.id, 'nl-ev-000014', 'Trail Run Series',
  private.normalize_title('Trail Run Series'),
  'Nl fixture event 14.', '2026-12-13 16:00:00+00', true, '2026-12-13',
  'a1500000-0000-4000-8000-000000000013', 'incline_crystal_bay', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000015', r.id, 'nl-ev-000015', 'Trivia Night Live',
  private.normalize_title('Trivia Night Live'),
  'Nl fixture event 15.', '2026-12-07 22:00:00+00', true, '2026-12-07',
  'a1500000-0000-4000-8000-000000000015', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;

-- Monthly spread nl_events_spread: Jan 2027 (021–060)
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000021', r.id, 'nl-ev-000021', 'Winter Concert live 21',
  private.normalize_title('Winter Concert live 21'),
  'Nl fixture event 21.', '2027-01-01 15:00:00+00', true, '2027-01-01',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', true, 'free', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000022', r.id, 'nl-ev-000022', 'Community Meetup 22',
  private.normalize_title('Community Meetup 22'),
  'Nl fixture event 22.', '2027-01-02 16:00:00+00', true, '2027-01-02',
  'a1500000-0000-4000-8000-000000000011', 'kings_beach_north_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000023', r.id, 'nl-ev-000023', 'Trail Day outdoors 23',
  private.normalize_title('Trail Day outdoors 23'),
  'Nl fixture event 23.', '2027-01-03 17:00:00+00', true, '2027-01-03',
  'a1500000-0000-4000-8000-000000000012', 'tahoe_city_west_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000024', r.id, 'nl-ev-000024', 'Preschool Storytime monthly',
  private.normalize_title('Preschool Storytime monthly'),
  'Nl fixture event 24.', '2027-01-04 18:00:00+00', true, '2027-01-04',
  'a1500000-0000-4000-8000-000000000013', 'incline_crystal_bay', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000025', r.id, 'nl-ev-000025', 'Trivia Night 25',
  private.normalize_title('Trivia Night 25'),
  'Nl fixture event 25.', '2027-01-05 19:00:00+00', true, '2027-01-05',
  'a1500000-0000-4000-8000-000000000015', 'donner_lake', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000026', r.id, 'nl-ev-000026', 'Kids Craft afternoon 26',
  private.normalize_title('Kids Craft afternoon 26'),
  'Nl fixture event 26.', '2027-01-06 20:00:00+00', true, '2027-01-06',
  'a1500000-0000-4000-8000-000000000016', 'olympic_valley_northstar', 'published', '2026-12-01 12:00:00+00', false, 'free', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000027', r.id, 'nl-ev-000027', 'Farmers Market 27',
  private.normalize_title('Farmers Market 27'),
  'Nl fixture event 27.', '2027-01-07 21:00:00+00', true, '2027-01-07',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000028', r.id, 'nl-ev-000028', 'Live Music Session 28',
  private.normalize_title('Live Music Session 28'),
  'Nl fixture event 28.', '2027-01-08 22:00:00+00', true, '2027-01-08',
  'a1500000-0000-4000-8000-000000000011', 'kings_beach_north_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000029', r.id, 'nl-ev-000029', 'Yoga in the Park 29',
  private.normalize_title('Yoga in the Park 29'),
  'Nl fixture event 29.', '2027-01-09 15:00:00+00', true, '2027-01-09',
  'a1500000-0000-4000-8000-000000000012', 'tahoe_city_west_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000030', r.id, 'nl-ev-000030', 'Film Night premiere 30',
  private.normalize_title('Film Night premiere 30'),
  'Nl fixture event 30.', '2027-01-10 16:00:00+00', true, '2027-01-10',
  'a1500000-0000-4000-8000-000000000013', 'incline_crystal_bay', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000031', r.id, 'nl-ev-000031', 'Snowshoe trek 31',
  private.normalize_title('Snowshoe trek 31'),
  'Nl fixture event 31.', '2027-01-11 17:00:00+00', true, '2027-01-11',
  'a1500000-0000-4000-8000-000000000015', 'donner_lake', 'published', '2026-12-01 12:00:00+00', false, 'free', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000032', r.id, 'nl-ev-000032', 'Cooking Demo 32',
  private.normalize_title('Cooking Demo 32'),
  'Nl fixture event 32.', '2027-01-12 18:00:00+00', true, '2027-01-12',
  'a1500000-0000-4000-8000-000000000016', 'olympic_valley_northstar', 'published', '2026-12-01 12:00:00+00', true, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000033', r.id, 'nl-ev-000033', 'Book Club talk 33',
  private.normalize_title('Book Club talk 33'),
  'Nl fixture event 33.', '2027-01-13 19:00:00+00', true, '2027-01-13',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000034', r.id, 'nl-ev-000034', 'Dance Night 34',
  private.normalize_title('Dance Night 34'),
  'Nl fixture event 34.', '2027-01-14 20:00:00+00', true, '2027-01-14',
  'a1500000-0000-4000-8000-000000000011', 'kings_beach_north_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000035', r.id, 'nl-ev-000035', 'Festival of Lights 35',
  private.normalize_title('Festival of Lights 35'),
  'Nl fixture event 35.', '2027-01-15 21:00:00+00', true, '2027-01-15',
  'a1500000-0000-4000-8000-000000000012', 'tahoe_city_west_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000036', r.id, 'nl-ev-000036', 'Winter Concert live 36',
  private.normalize_title('Winter Concert live 36'),
  'Nl fixture event 36.', '2027-01-16 22:00:00+00', true, '2027-01-16',
  'a1500000-0000-4000-8000-000000000013', 'incline_crystal_bay', 'published', '2026-12-01 12:00:00+00', false, 'free', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000037', r.id, 'nl-ev-000037', 'Community Meetup 37',
  private.normalize_title('Community Meetup 37'),
  'Nl fixture event 37.', '2027-01-17 15:00:00+00', true, '2027-01-17',
  'a1500000-0000-4000-8000-000000000015', 'donner_lake', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000038', r.id, 'nl-ev-000038', 'Trail Day outdoors 38',
  private.normalize_title('Trail Day outdoors 38'),
  'Nl fixture event 38.', '2027-01-18 16:00:00+00', true, '2027-01-18',
  'a1500000-0000-4000-8000-000000000016', 'olympic_valley_northstar', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000039', r.id, 'nl-ev-000039', 'Art Walk opening 39',
  private.normalize_title('Art Walk opening 39'),
  'Nl fixture event 39.', '2027-01-19 17:00:00+00', true, '2027-01-19',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000040', r.id, 'nl-ev-000040', 'Trivia Night 40',
  private.normalize_title('Trivia Night 40'),
  'Nl fixture event 40.', '2027-01-20 18:00:00+00', true, '2027-01-20',
  'a1500000-0000-4000-8000-000000000011', 'kings_beach_north_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000041', r.id, 'nl-ev-000041', 'Kids Craft afternoon 41',
  private.normalize_title('Kids Craft afternoon 41'),
  'Nl fixture event 41.', '2027-01-21 19:00:00+00', true, '2027-01-21',
  'a1500000-0000-4000-8000-000000000012', 'tahoe_city_west_shore', 'published', '2026-12-01 12:00:00+00', false, 'free', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000042', r.id, 'nl-ev-000042', 'Farmers Market 42',
  private.normalize_title('Farmers Market 42'),
  'Nl fixture event 42.', '2027-01-22 20:00:00+00', true, '2027-01-22',
  'a1500000-0000-4000-8000-000000000013', 'incline_crystal_bay', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000043', r.id, 'nl-ev-000043', 'Live Music Session 43',
  private.normalize_title('Live Music Session 43'),
  'Nl fixture event 43.', '2027-01-23 21:00:00+00', true, '2027-01-23',
  'a1500000-0000-4000-8000-000000000015', 'donner_lake', 'published', '2026-12-01 12:00:00+00', true, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000044', r.id, 'nl-ev-000044', 'Yoga in the Park 44',
  private.normalize_title('Yoga in the Park 44'),
  'Nl fixture event 44.', '2027-01-24 22:00:00+00', true, '2027-01-24',
  'a1500000-0000-4000-8000-000000000016', 'olympic_valley_northstar', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000045', r.id, 'nl-ev-000045', 'Film Night premiere 45',
  private.normalize_title('Film Night premiere 45'),
  'Nl fixture event 45.', '2027-01-25 15:00:00+00', true, '2027-01-25',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000046', r.id, 'nl-ev-000046', 'Snowshoe trek 46',
  private.normalize_title('Snowshoe trek 46'),
  'Nl fixture event 46.', '2027-01-26 16:00:00+00', true, '2027-01-26',
  'a1500000-0000-4000-8000-000000000011', 'kings_beach_north_shore', 'published', '2026-12-01 12:00:00+00', false, 'free', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000047', r.id, 'nl-ev-000047', 'Cooking Demo 47',
  private.normalize_title('Cooking Demo 47'),
  'Nl fixture event 47.', '2027-01-27 17:00:00+00', true, '2027-01-27',
  'a1500000-0000-4000-8000-000000000012', 'tahoe_city_west_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000048', r.id, 'nl-ev-000048', 'Book Club talk 48',
  private.normalize_title('Book Club talk 48'),
  'Nl fixture event 48.', '2027-01-28 18:00:00+00', true, '2027-01-28',
  'a1500000-0000-4000-8000-000000000013', 'incline_crystal_bay', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000049', r.id, 'nl-ev-000049', 'Dance Night 49',
  private.normalize_title('Dance Night 49'),
  'Nl fixture event 49.', '2027-01-01 19:00:00+00', true, '2027-01-01',
  'a1500000-0000-4000-8000-000000000015', 'donner_lake', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000050', r.id, 'nl-ev-000050', 'Festival of Lights 50',
  private.normalize_title('Festival of Lights 50'),
  'Nl fixture event 50.', '2027-01-02 20:00:00+00', true, '2027-01-02',
  'a1500000-0000-4000-8000-000000000016', 'olympic_valley_northstar', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000051', r.id, 'nl-ev-000051', 'Winter Concert live 51',
  private.normalize_title('Winter Concert live 51'),
  'Nl fixture event 51.', '2027-01-03 21:00:00+00', true, '2027-01-03',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'free', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000052', r.id, 'nl-ev-000052', 'Community Meetup 52',
  private.normalize_title('Community Meetup 52'),
  'Nl fixture event 52.', '2027-01-04 22:00:00+00', true, '2027-01-04',
  'a1500000-0000-4000-8000-000000000011', 'kings_beach_north_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000053', r.id, 'nl-ev-000053', 'Trail Day outdoors 53',
  private.normalize_title('Trail Day outdoors 53'),
  'Nl fixture event 53.', '2027-01-05 15:00:00+00', true, '2027-01-05',
  'a1500000-0000-4000-8000-000000000012', 'tahoe_city_west_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000054', r.id, 'nl-ev-000054', 'Art Walk opening 54',
  private.normalize_title('Art Walk opening 54'),
  'Nl fixture event 54.', '2027-01-06 16:00:00+00', true, '2027-01-06',
  'a1500000-0000-4000-8000-000000000013', 'incline_crystal_bay', 'published', '2026-12-01 12:00:00+00', true, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000055', r.id, 'nl-ev-000055', 'Trivia Night 55',
  private.normalize_title('Trivia Night 55'),
  'Nl fixture event 55.', '2027-01-07 17:00:00+00', true, '2027-01-07',
  'a1500000-0000-4000-8000-000000000015', 'donner_lake', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000056', r.id, 'nl-ev-000056', 'Kids Craft afternoon 56',
  private.normalize_title('Kids Craft afternoon 56'),
  'Nl fixture event 56.', '2027-01-08 18:00:00+00', true, '2027-01-08',
  'a1500000-0000-4000-8000-000000000016', 'olympic_valley_northstar', 'published', '2026-12-01 12:00:00+00', false, 'free', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000057', r.id, 'nl-ev-000057', 'Farmers Market 57',
  private.normalize_title('Farmers Market 57'),
  'Nl fixture event 57.', '2027-01-09 19:00:00+00', true, '2027-01-09',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000058', r.id, 'nl-ev-000058', 'Live Music Session 58',
  private.normalize_title('Live Music Session 58'),
  'Nl fixture event 58.', '2027-01-10 20:00:00+00', true, '2027-01-10',
  'a1500000-0000-4000-8000-000000000011', 'kings_beach_north_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000059', r.id, 'nl-ev-000059', 'Yoga in the Park 59',
  private.normalize_title('Yoga in the Park 59'),
  'Nl fixture event 59.', '2027-01-11 21:00:00+00', true, '2027-01-11',
  'a1500000-0000-4000-8000-000000000012', 'tahoe_city_west_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000060', r.id, 'nl-ev-000060', 'Film Night premiere 60',
  private.normalize_title('Film Night premiere 60'),
  'Nl fixture event 60.', '2027-01-12 22:00:00+00', true, '2027-01-12',
  'a1500000-0000-4000-8000-000000000013', 'incline_crystal_bay', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;

insert into public.event_categories (event_id, category) values
  ('00000000-0000-4000-8000-000000000001', 'music'),
  ('00000000-0000-4000-8000-000000000002', 'family'),
  ('00000000-0000-4000-8000-000000000003', 'music'),
  ('00000000-0000-4000-8000-000000000004', 'music'),
  ('00000000-0000-4000-8000-000000000005', 'music'),
  ('00000000-0000-4000-8000-000000000006', 'music'),
  ('00000000-0000-4000-8000-000000000007', 'schools'),
  ('00000000-0000-4000-8000-000000000008', 'community'),
  ('00000000-0000-4000-8000-000000000009', 'music'),
  ('00000000-0000-4000-8000-000000000010', 'family'),
  ('00000000-0000-4000-8000-000000000010', 'outdoors'),
  ('00000000-0000-4000-8000-000000000011', 'community'),
  ('00000000-0000-4000-8000-000000000012', 'arts'),
  ('00000000-0000-4000-8000-000000000013', 'family'),
  ('00000000-0000-4000-8000-000000000013', 'kids'),
  ('00000000-0000-4000-8000-000000000014', 'sports'),
  ('00000000-0000-4000-8000-000000000014', 'outdoors'),
  ('00000000-0000-4000-8000-000000000015', 'nightlife'),
  ('00000000-0000-4000-8000-000000000021', 'music'),
  ('00000000-0000-4000-8000-000000000022', 'family'),
  ('00000000-0000-4000-8000-000000000023', 'community'),
  ('00000000-0000-4000-8000-000000000024', 'outdoors'),
  ('00000000-0000-4000-8000-000000000025', 'food-drink'),
  ('00000000-0000-4000-8000-000000000026', 'arts'),
  ('00000000-0000-4000-8000-000000000027', 'sports'),
  ('00000000-0000-4000-8000-000000000028', 'nightlife'),
  ('00000000-0000-4000-8000-000000000029', 'learning'),
  ('00000000-0000-4000-8000-000000000030', 'family'),
  ('00000000-0000-4000-8000-000000000030', 'kids'),
  ('00000000-0000-4000-8000-000000000031', 'music'),
  ('00000000-0000-4000-8000-000000000031', 'nightlife'),
  ('00000000-0000-4000-8000-000000000032', 'community'),
  ('00000000-0000-4000-8000-000000000032', 'holiday'),
  ('00000000-0000-4000-8000-000000000033', 'outdoors'),
  ('00000000-0000-4000-8000-000000000033', 'sports'),
  ('00000000-0000-4000-8000-000000000034', 'music'),
  ('00000000-0000-4000-8000-000000000035', 'family'),
  ('00000000-0000-4000-8000-000000000036', 'community'),
  ('00000000-0000-4000-8000-000000000037', 'outdoors'),
  ('00000000-0000-4000-8000-000000000038', 'food-drink'),
  ('00000000-0000-4000-8000-000000000039', 'arts'),
  ('00000000-0000-4000-8000-000000000040', 'sports'),
  ('00000000-0000-4000-8000-000000000041', 'nightlife'),
  ('00000000-0000-4000-8000-000000000042', 'learning'),
  ('00000000-0000-4000-8000-000000000043', 'family'),
  ('00000000-0000-4000-8000-000000000043', 'kids'),
  ('00000000-0000-4000-8000-000000000044', 'music'),
  ('00000000-0000-4000-8000-000000000044', 'nightlife'),
  ('00000000-0000-4000-8000-000000000045', 'community'),
  ('00000000-0000-4000-8000-000000000045', 'holiday'),
  ('00000000-0000-4000-8000-000000000046', 'outdoors'),
  ('00000000-0000-4000-8000-000000000046', 'sports'),
  ('00000000-0000-4000-8000-000000000047', 'music'),
  ('00000000-0000-4000-8000-000000000048', 'family'),
  ('00000000-0000-4000-8000-000000000049', 'community'),
  ('00000000-0000-4000-8000-000000000050', 'outdoors'),
  ('00000000-0000-4000-8000-000000000051', 'food-drink'),
  ('00000000-0000-4000-8000-000000000052', 'arts'),
  ('00000000-0000-4000-8000-000000000053', 'sports'),
  ('00000000-0000-4000-8000-000000000054', 'nightlife'),
  ('00000000-0000-4000-8000-000000000055', 'learning'),
  ('00000000-0000-4000-8000-000000000056', 'family'),
  ('00000000-0000-4000-8000-000000000056', 'kids'),
  ('00000000-0000-4000-8000-000000000057', 'music'),
  ('00000000-0000-4000-8000-000000000057', 'nightlife'),
  ('00000000-0000-4000-8000-000000000058', 'community'),
  ('00000000-0000-4000-8000-000000000058', 'holiday'),
  ('00000000-0000-4000-8000-000000000059', 'outdoors'),
  ('00000000-0000-4000-8000-000000000059', 'sports'),
  ('00000000-0000-4000-8000-000000000060', 'music')
on conflict do nothing;

-- N2a-1 additions: W-2026-12-07 target filler (016) and owner pick (017, score 0); W-2026-12-14 tie pair and
-- owner-category case (018, 019, 070-074); W-2026-12-21 infeasible one-category pool (061-064).
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000016', r.id, 'nl-ev-000016', 'Food Truck Meetup',
  private.normalize_title('Food Truck Meetup'),
  'Nl fixture event 16.', '2026-12-12 19:00:00+00', true, '2026-12-12',
  'a1500000-0000-4000-8000-000000000012', 'tahoe_city_west_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000017', r.id, 'nl-ev-000017', 'Avalanche Safety Talk',
  private.normalize_title('Avalanche Safety Talk'),
  'Nl fixture event 17.', '2026-12-10 20:00:00+00', false, '2026-12-10',
  'a1500000-0000-4000-8000-000000000015', 'donner_lake', 'published', '2026-12-01 12:00:00+00', false, 'paid', 'b1500000-0000-4000-8000-000000000099'
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000018', r.id, 'nl-ev-000018', 'Ice Skate Social',
  private.normalize_title('Ice Skate Social'),
  'Nl fixture event 18.', '2026-12-15 03:00:00+00', true, '2026-12-14',
  'a1500000-0000-4000-8000-000000000011', 'kings_beach_north_shore', 'published', '2026-12-01 12:00:00+00', false, 'free', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000019', r.id, 'nl-ev-000019', 'Ski Swap Social',
  private.normalize_title('Ski Swap Social'),
  'Nl fixture event 19.', '2026-12-15 03:00:00+00', true, '2026-12-14',
  'a1500000-0000-4000-8000-000000000013', 'incline_crystal_bay', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000061', r.id, 'nl-ev-000061', 'Choir Evening One',
  private.normalize_title('Choir Evening One'),
  'Nl fixture event 61.', '2026-12-22 03:00:00+00', true, '2026-12-21',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000062', r.id, 'nl-ev-000062', 'Choir Evening Two',
  private.normalize_title('Choir Evening Two'),
  'Nl fixture event 62.', '2026-12-23 03:00:00+00', true, '2026-12-22',
  'a1500000-0000-4000-8000-000000000011', 'kings_beach_north_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000063', r.id, 'nl-ev-000063', 'Choir Evening Three',
  private.normalize_title('Choir Evening Three'),
  'Nl fixture event 63.', '2026-12-24 03:00:00+00', true, '2026-12-23',
  'a1500000-0000-4000-8000-000000000012', 'tahoe_city_west_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000064', r.id, 'nl-ev-000064', 'Choir Evening Four',
  private.normalize_title('Choir Evening Four'),
  'Nl fixture event 64.', '2026-12-25 03:00:00+00', true, '2026-12-24',
  'a1500000-0000-4000-8000-000000000013', 'incline_crystal_bay', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000070', r.id, 'nl-ev-000070', 'Jazz Night One',
  private.normalize_title('Jazz Night One'),
  'Nl fixture event 70.', '2026-12-15 04:00:00+00', true, '2026-12-14',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000071', r.id, 'nl-ev-000071', 'Jazz Night Two',
  private.normalize_title('Jazz Night Two'),
  'Nl fixture event 71.', '2026-12-16 04:00:00+00', true, '2026-12-15',
  'a1500000-0000-4000-8000-000000000012', 'tahoe_city_west_shore', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000072', r.id, 'nl-ev-000072', 'Jazz Night Three',
  private.normalize_title('Jazz Night Three'),
  'Nl fixture event 72.', '2026-12-17 04:00:00+00', true, '2026-12-16',
  'a1500000-0000-4000-8000-000000000013', 'incline_crystal_bay', 'published', '2026-12-01 12:00:00+00', false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000073', r.id, 'nl-ev-000073', 'Comedy Showcase',
  private.normalize_title('Comedy Showcase'),
  'Nl fixture event 73.', '2026-12-18 04:00:00+00', true, '2026-12-17',
  'a1500000-0000-4000-8000-000000000015', 'donner_lake', 'published', '2026-12-01 12:00:00+00', true, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select '00000000-0000-4000-8000-000000000074', r.id, 'nl-ev-000074', 'Family Sled Day',
  private.normalize_title('Family Sled Day'),
  'Nl fixture event 74.', '2026-12-19 18:00:00+00', true, '2026-12-19',
  'a1500000-0000-4000-8000-000000000016', 'olympic_valley_northstar', 'published', '2026-12-01 12:00:00+00', false, 'free', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
insert into public.event_categories (event_id, category) values
  ('00000000-0000-4000-8000-000000000016', 'food-drink'),
  ('00000000-0000-4000-8000-000000000017', 'learning'),
  ('00000000-0000-4000-8000-000000000018', 'sports'),
  ('00000000-0000-4000-8000-000000000019', 'community'),
  ('00000000-0000-4000-8000-000000000061', 'music'),
  ('00000000-0000-4000-8000-000000000062', 'music'),
  ('00000000-0000-4000-8000-000000000063', 'music'),
  ('00000000-0000-4000-8000-000000000064', 'music'),
  ('00000000-0000-4000-8000-000000000070', 'nightlife'),
  ('00000000-0000-4000-8000-000000000071', 'nightlife'),
  ('00000000-0000-4000-8000-000000000072', 'nightlife'),
  ('00000000-0000-4000-8000-000000000073', 'nightlife'),
  ('00000000-0000-4000-8000-000000000074', 'family')
on conflict do nothing;

-- Source events (corroboration)
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000001', s.id, 'nl-fix-a', '{}'::jsonb, repeat('b', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000001'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000001'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000001'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000001'),
  '00000000-0000-4000-8000-000000000001', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000002', s.id, 'nl-fix-b', '{}'::jsonb, repeat('c', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000001'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000001'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000001'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000001'),
  '00000000-0000-4000-8000-000000000001', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000003', s.id, 'nl-fix-9-a', '{}'::jsonb, repeat('d', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000009'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000009'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000009'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000009'),
  '00000000-0000-4000-8000-000000000009', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000004', s.id, 'nl-fix-9-b', '{}'::jsonb, repeat('e', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000009'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000009'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000009'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000009'),
  '00000000-0000-4000-8000-000000000009', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000005', s.id, 'nl-fix-10', '{}'::jsonb, repeat('f', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000010'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000010'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000010'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000010'),
  '00000000-0000-4000-8000-000000000010', false
  from public.sources s where s.slug = 'visit-tahoe-city' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000006', s.id, 'nl-fix-11', '{}'::jsonb, repeat('g', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000011'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000011'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000011'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000011'),
  '00000000-0000-4000-8000-000000000011', false
  from public.sources s where s.slug = 'tahoe-donner' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000007', s.id, 'nl-fix-12', '{}'::jsonb, repeat('h', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000012'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000012'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000012'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000012'),
  '00000000-0000-4000-8000-000000000012', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000008', s.id, 'nl-fix-13', '{}'::jsonb, repeat('i', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000013'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000013'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000013'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000013'),
  '00000000-0000-4000-8000-000000000013', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000009', s.id, 'nl-fix-14', '{}'::jsonb, repeat('j', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000014'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000014'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000014'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000014'),
  '00000000-0000-4000-8000-000000000014', false
  from public.sources s where s.slug = 'libcal-truckee' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000010', s.id, 'nl-fix-15', '{}'::jsonb, repeat('k', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000015'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000015'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000015'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000015'),
  '00000000-0000-4000-8000-000000000015', false
  from public.sources s where s.slug = 'libcal-kings-beach' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000011', s.id, 'nl-sp-21-a', '{}'::jsonb, repeat('l', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000021'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000021'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000021'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000021'),
  '00000000-0000-4000-8000-000000000021', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000012', s.id, 'nl-sp-21-b', '{}'::jsonb, repeat('m', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000021'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000021'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000021'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000021'),
  '00000000-0000-4000-8000-000000000021', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000013', s.id, 'nl-sp-22', '{}'::jsonb, repeat('n', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000022'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000022'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000022'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000022'),
  '00000000-0000-4000-8000-000000000022', false
  from public.sources s where s.slug = 'visit-tahoe-city' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000014', s.id, 'nl-sp-23', '{}'::jsonb, repeat('o', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000023'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000023'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000023'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000023'),
  '00000000-0000-4000-8000-000000000023', false
  from public.sources s where s.slug = 'tahoe-donner' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000015', s.id, 'nl-sp-24', '{}'::jsonb, repeat('p', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000024'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000024'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000024'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000024'),
  '00000000-0000-4000-8000-000000000024', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000016', s.id, 'nl-sp-25', '{}'::jsonb, repeat('q', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000025'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000025'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000025'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000025'),
  '00000000-0000-4000-8000-000000000025', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000017', s.id, 'nl-sp-26', '{}'::jsonb, repeat('r', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000026'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000026'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000026'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000026'),
  '00000000-0000-4000-8000-000000000026', false
  from public.sources s where s.slug = 'libcal-truckee' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000018', s.id, 'nl-sp-27', '{}'::jsonb, repeat('s', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000027'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000027'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000027'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000027'),
  '00000000-0000-4000-8000-000000000027', false
  from public.sources s where s.slug = 'libcal-kings-beach' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000019', s.id, 'nl-sp-28-a', '{}'::jsonb, repeat('t', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000028'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000028'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000028'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000028'),
  '00000000-0000-4000-8000-000000000028', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000020', s.id, 'nl-sp-28-b', '{}'::jsonb, repeat('u', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000028'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000028'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000028'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000028'),
  '00000000-0000-4000-8000-000000000028', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000021', s.id, 'nl-sp-29', '{}'::jsonb, repeat('v', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000029'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000029'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000029'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000029'),
  '00000000-0000-4000-8000-000000000029', false
  from public.sources s where s.slug = 'tahoe-donner' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000022', s.id, 'nl-sp-30', '{}'::jsonb, repeat('w', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000030'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000030'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000030'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000030'),
  '00000000-0000-4000-8000-000000000030', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000023', s.id, 'nl-sp-31', '{}'::jsonb, repeat('x', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000031'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000031'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000031'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000031'),
  '00000000-0000-4000-8000-000000000031', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000024', s.id, 'nl-sp-32', '{}'::jsonb, repeat('y', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000032'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000032'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000032'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000032'),
  '00000000-0000-4000-8000-000000000032', false
  from public.sources s where s.slug = 'libcal-truckee' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000025', s.id, 'nl-sp-33', '{}'::jsonb, repeat('z', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000033'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000033'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000033'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000033'),
  '00000000-0000-4000-8000-000000000033', false
  from public.sources s where s.slug = 'libcal-kings-beach' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000026', s.id, 'nl-sp-34', '{}'::jsonb, repeat('a', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000034'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000034'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000034'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000034'),
  '00000000-0000-4000-8000-000000000034', false
  from public.sources s where s.slug = 'visit-tahoe-city' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000027', s.id, 'nl-sp-35-a', '{}'::jsonb, repeat('b', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000035'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000035'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000035'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000035'),
  '00000000-0000-4000-8000-000000000035', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000028', s.id, 'nl-sp-35-b', '{}'::jsonb, repeat('c', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000035'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000035'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000035'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000035'),
  '00000000-0000-4000-8000-000000000035', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000029', s.id, 'nl-sp-36', '{}'::jsonb, repeat('d', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000036'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000036'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000036'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000036'),
  '00000000-0000-4000-8000-000000000036', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000030', s.id, 'nl-sp-37', '{}'::jsonb, repeat('e', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000037'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000037'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000037'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000037'),
  '00000000-0000-4000-8000-000000000037', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000031', s.id, 'nl-sp-38', '{}'::jsonb, repeat('f', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000038'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000038'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000038'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000038'),
  '00000000-0000-4000-8000-000000000038', false
  from public.sources s where s.slug = 'libcal-truckee' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000032', s.id, 'nl-sp-39', '{}'::jsonb, repeat('g', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000039'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000039'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000039'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000039'),
  '00000000-0000-4000-8000-000000000039', false
  from public.sources s where s.slug = 'libcal-kings-beach' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000033', s.id, 'nl-sp-40', '{}'::jsonb, repeat('h', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000040'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000040'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000040'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000040'),
  '00000000-0000-4000-8000-000000000040', false
  from public.sources s where s.slug = 'visit-tahoe-city' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000034', s.id, 'nl-sp-41', '{}'::jsonb, repeat('i', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000041'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000041'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000041'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000041'),
  '00000000-0000-4000-8000-000000000041', false
  from public.sources s where s.slug = 'tahoe-donner' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000035', s.id, 'nl-sp-42-a', '{}'::jsonb, repeat('j', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000042'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000042'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000042'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000042'),
  '00000000-0000-4000-8000-000000000042', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000036', s.id, 'nl-sp-42-b', '{}'::jsonb, repeat('k', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000042'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000042'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000042'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000042'),
  '00000000-0000-4000-8000-000000000042', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000037', s.id, 'nl-sp-43', '{}'::jsonb, repeat('l', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000043'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000043'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000043'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000043'),
  '00000000-0000-4000-8000-000000000043', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000038', s.id, 'nl-sp-44', '{}'::jsonb, repeat('m', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000044'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000044'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000044'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000044'),
  '00000000-0000-4000-8000-000000000044', false
  from public.sources s where s.slug = 'libcal-truckee' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000039', s.id, 'nl-sp-45', '{}'::jsonb, repeat('n', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000045'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000045'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000045'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000045'),
  '00000000-0000-4000-8000-000000000045', false
  from public.sources s where s.slug = 'libcal-kings-beach' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000040', s.id, 'nl-sp-46', '{}'::jsonb, repeat('o', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000046'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000046'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000046'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000046'),
  '00000000-0000-4000-8000-000000000046', false
  from public.sources s where s.slug = 'visit-tahoe-city' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000041', s.id, 'nl-sp-47', '{}'::jsonb, repeat('p', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000047'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000047'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000047'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000047'),
  '00000000-0000-4000-8000-000000000047', false
  from public.sources s where s.slug = 'tahoe-donner' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000042', s.id, 'nl-sp-48', '{}'::jsonb, repeat('q', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000048'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000048'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000048'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000048'),
  '00000000-0000-4000-8000-000000000048', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000043', s.id, 'nl-sp-49-a', '{}'::jsonb, repeat('r', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000049'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000049'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000049'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000049'),
  '00000000-0000-4000-8000-000000000049', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000044', s.id, 'nl-sp-49-b', '{}'::jsonb, repeat('s', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000049'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000049'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000049'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000049'),
  '00000000-0000-4000-8000-000000000049', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000045', s.id, 'nl-sp-50', '{}'::jsonb, repeat('t', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000050'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000050'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000050'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000050'),
  '00000000-0000-4000-8000-000000000050', false
  from public.sources s where s.slug = 'libcal-truckee' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000046', s.id, 'nl-sp-51', '{}'::jsonb, repeat('u', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000051'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000051'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000051'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000051'),
  '00000000-0000-4000-8000-000000000051', false
  from public.sources s where s.slug = 'libcal-kings-beach' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000047', s.id, 'nl-sp-52', '{}'::jsonb, repeat('v', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000052'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000052'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000052'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000052'),
  '00000000-0000-4000-8000-000000000052', false
  from public.sources s where s.slug = 'visit-tahoe-city' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000048', s.id, 'nl-sp-53', '{}'::jsonb, repeat('w', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000053'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000053'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000053'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000053'),
  '00000000-0000-4000-8000-000000000053', false
  from public.sources s where s.slug = 'tahoe-donner' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000049', s.id, 'nl-sp-54', '{}'::jsonb, repeat('x', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000054'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000054'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000054'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000054'),
  '00000000-0000-4000-8000-000000000054', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000050', s.id, 'nl-sp-55', '{}'::jsonb, repeat('y', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000055'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000055'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000055'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000055'),
  '00000000-0000-4000-8000-000000000055', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000051', s.id, 'nl-sp-56-a', '{}'::jsonb, repeat('z', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000056'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000056'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000056'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000056'),
  '00000000-0000-4000-8000-000000000056', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000052', s.id, 'nl-sp-56-b', '{}'::jsonb, repeat('a', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000056'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000056'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000056'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000056'),
  '00000000-0000-4000-8000-000000000056', false
  from public.sources s where s.slug = 'moodys-bistro' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000053', s.id, 'nl-sp-57', '{}'::jsonb, repeat('b', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000057'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000057'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000057'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000057'),
  '00000000-0000-4000-8000-000000000057', false
  from public.sources s where s.slug = 'libcal-kings-beach' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000054', s.id, 'nl-sp-58', '{}'::jsonb, repeat('c', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000058'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000058'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000058'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000058'),
  '00000000-0000-4000-8000-000000000058', false
  from public.sources s where s.slug = 'visit-tahoe-city' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000055', s.id, 'nl-sp-59', '{}'::jsonb, repeat('d', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000059'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000059'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000059'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000059'),
  '00000000-0000-4000-8000-000000000059', false
  from public.sources s where s.slug = 'tahoe-donner' limit 1
on conflict (id) do nothing;
insert into public.source_events (id, source_id, external_key, facts, content_hash, title, normalized_title,
  starts_at, all_day, time_known, start_day, cluster_id, needs_cluster)
select 'd1500000-0000-4000-8000-000000000056', s.id, 'nl-sp-60', '{}'::jsonb, repeat('e', 64),
  (select title from public.events where id = '00000000-0000-4000-8000-000000000060'), (select normalized_title from public.events where id = '00000000-0000-4000-8000-000000000060'),
  (select starts_at from public.events where id = '00000000-0000-4000-8000-000000000060'), false, true, (select start_day from public.events where id = '00000000-0000-4000-8000-000000000060'),
  '00000000-0000-4000-8000-000000000060', false
  from public.sources s where s.slug = 'crystal-bay-casino' limit 1
on conflict (id) do nothing;
