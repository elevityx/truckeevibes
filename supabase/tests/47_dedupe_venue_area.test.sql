-- Duplicate cards on Thu 2026-12-03 (#164): regression cases built from the real live rows.
-- Pair 1 "Model Railroad": the Chamber re-listed one occurrence under a new id (84360 -> 84426). The old event's cached `area` was
--   still null: its venue got coordinates later from another source (resolve_venue, TDRPD 2026-10-31), which never re-queues the
--   events already at that venue. The cluster rule compared the event's cached area with the venue's live area, so the new copy
--   (same venue, same start, same title) could not join and became a second card.
-- Pair 2 "Wild Work Reading": Alibi's copy has a venue, the Chamber's copy has none; the rule needs a venue on both sides.
-- Same kind, also live: Holiday Block Party (venue-less Chamber copy first, venued curated copy second) and "The Rescue" (sim 0.61).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- one item for private.apply_items (the real facts shape of source_event_versions.normalized)
create function pg_temp.item(p_key text, p_title text, p_start text, p_end text, p_venue text, p_address text,
                             p_lat double precision default null, p_lng double precision default null) returns jsonb
language sql as $$
  select jsonb_build_array(jsonb_build_object('external_key', p_key, 'facts', jsonb_build_object(
    'address', p_address, 'age', 'unknown', 'all_day', false, 'cancelled', false, 'categories', '[]'::jsonb, 'end_date', null,
    'ends_at', p_end, 'lat', p_lat, 'lng', p_lng, 'price_kind', 'unknown', 'price_max', null, 'price_min', null, 'start_date', null,
    'starts_at', p_start, 'ticket_url', null, 'time_known', true, 'title', p_title, 'town', null,
    'url', 'https://example.org/' || md5(p_key), 'venue_name', p_venue)))
$$;
create function pg_temp.apply(p_slug text, p_items jsonb) returns void language plpgsql as $$
declare src public.sources;
begin
  select * into src from public.sources where slug = p_slug;
  perform private.apply_items(src, gen_random_uuid(), 'test', p_items);
  perform private.cluster_and_publish(500);
end $$;
create function pg_temp.ev(p_slug text, p_key text) returns uuid language sql as $$
  select se.cluster_id from public.source_events se join public.sources s on s.id = se.source_id where s.slug = p_slug and se.external_key = p_key
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Pair 1: Model Railroad (same source, re-listed; the old event's cached area is stale)
-- ---------------------------------------------------------------------------------------------------------------------
-- the venue starts without coordinates (as Truckee Community Recreation Center did on 2026-10-19)
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.84360#', 'Model Railroad', '2027-12-03T23:00:00Z', '2027-12-04T01:00:00Z',
  'Truckee Community Rec Center T47', '10981 Truckee Way, Truckee. The model railroad is located in the north hallway.'));
select is((select e.area from public.events e where e.id = pg_temp.ev('truckee-chamber', 't47.84360#')), null, 'P1 setup: the first copy has no area yet');
-- another source gives the venue coordinates (TDRPD Rec1 did this on 2026-10-31); the Chamber event is not re-queued
select pg_temp.apply('alibi-truckee', pg_temp.item('t47.tdrpd#', 'Open Gym T47', '2027-12-05T18:00:00Z', null,
  'Truckee Community Rec Center T47', '10981 Truckee Way, Truckee, CA 96161', 39.3393187, -120.1720436));
select is((select v.area from public.venues v where v.normalized_name = 'truckee community rec center t47'), 'truckee', 'P1 setup: the venue now has an area');
select is((select e.area from public.events e where e.id = pg_temp.ev('truckee-chamber', 't47.84360#')), null, 'P1 setup: the first event keeps its stale null area');
-- the re-listing: same venue, same start, same title, new id
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.84426#', 'Model Railroad', '2027-12-03T23:00:00Z', '2027-12-04T01:00:00Z',
  'Truckee Community Rec Center T47', '10981 Truckee Way, Truckee. The model railroad is located in the north hallway.'));
select is(pg_temp.ev('truckee-chamber', 't47.84426#'), pg_temp.ev('truckee-chamber', 't47.84360#'), 'P1 the re-listed copy joins the existing event (one card)');

-- ---------------------------------------------------------------------------------------------------------------------
-- Pair 2: Wild Work Reading (Alibi with a venue first, Chamber without a venue second)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.apply('alibi-truckee', pg_temp.item('t47.3479@alibi#', 'Wild Work Reading + Book Signing w/ Dr. Libby Ehlers',
  '2027-12-04T02:00:00Z', '2027-12-04T04:00:00Z', 'Alibi Ale Works - Truckee Public House T47', '10069 Bridge St, Truckee, CA 96161', 39.3291704, -120.1843897));
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.84623#', 'Wild Work Reading + Book Signing w/ Dr. Libby Ehlers',
  '2027-12-04T02:00:00Z', '2027-12-04T04:00:00Z', null, null));
select is(pg_temp.ev('truckee-chamber', 't47.84623#'), pg_temp.ev('alibi-truckee', 't47.3479@alibi#'), 'P2 the venue-less copy joins the venued event');
select isnt((select e.venue_id from public.events e where e.id = pg_temp.ev('alibi-truckee', 't47.3479@alibi#')), null, 'P2 the card keeps its venue');

-- ---------------------------------------------------------------------------------------------------------------------
-- Same kind: Holiday Block Party (venue-less Chamber copy first, venued copy second) and The Rescue (similarity 0.61)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.84367#', 'Holiday Block Party at NonProfit Row', '2027-12-11T00:30:00Z', '2027-12-11T04:30:00Z', null, null));
select pg_temp.apply('airport-holiday-block-party', pg_temp.item('t47.curated#2027-12-10', 'Holiday Block Party at Nonprofit Row',
  '2027-12-11T00:30:00Z', '2027-12-11T04:30:00Z', 'Nonprofit Row, Truckee Tahoe Airport T47', '12116 Chandelle Way, Truckee, CA 96161', 39.320445227072, -120.149772863832));
select is(pg_temp.ev('airport-holiday-block-party', 't47.curated#2027-12-10'), pg_temp.ev('truckee-chamber', 't47.84367#'), 'P3 a venued copy joins the venue-less event');
select isnt((select e.venue_id from public.events e where e.id = pg_temp.ev('truckee-chamber', 't47.84367#')), null, 'P3 the card takes the venue');

select pg_temp.apply('alibi-truckee', pg_temp.item('t47.3407@alibi#', 'The Rescue - Avalanche Education Series #3', '2027-12-17T02:00:00Z', '2027-12-17T05:00:00Z',
  'Alibi Ale Works - Truckee Public House T47', '10069 Bridge St, Truckee, CA 96161', 39.3291704, -120.1843897));
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.84619#', 'The Rescue - Avalanche Education Series w/ Tahoe Mountain Sports',
  '2027-12-17T02:00:00Z', '2027-12-17T05:00:00Z', null, null));
select is(pg_temp.ev('truckee-chamber', 't47.84619#'), pg_temp.ev('alibi-truckee', 't47.3407@alibi#'), 'P4 similar title (0.61), same start: joins');

-- ---------------------------------------------------------------------------------------------------------------------
-- Negative cases: never guess
-- ---------------------------------------------------------------------------------------------------------------------
-- two venued "Story Time T47" at two libraries, same minute: stay two events (unchanged rule)
select pg_temp.apply('alibi-truckee', pg_temp.item('t47.st1#', 'Story Time T47', '2027-12-08T18:30:00Z', '2027-12-08T19:00:00Z',
  'Truckee Library T47', '10031 Levon Ave, Truckee, CA 96161', 39.3285, -120.1838));
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.st2#', 'Story Time T47', '2027-12-08T18:30:00Z', '2027-12-08T19:00:00Z',
  'Incline Village Library T47', '845 Alder Ave, Incline Village, NV 89451', 39.2465, -119.9533));
select isnt(pg_temp.ev('truckee-chamber', 't47.st2#'), pg_temp.ev('alibi-truckee', 't47.st1#'), 'N1 two venued copies at different places stay apart');
-- a venue-less "Story Time T47" with two candidates: its own event, no merge
select pg_temp.apply('airport-holiday-block-party', pg_temp.item('t47.st3#', 'Story Time T47', '2027-12-08T18:30:00Z', '2027-12-08T19:00:00Z', null, null));
select ok(pg_temp.ev('airport-holiday-block-party', 't47.st3#') not in (pg_temp.ev('truckee-chamber', 't47.st2#'), pg_temp.ev('alibi-truckee', 't47.st1#')),
  'N2 a venue-less copy with two candidates joins neither');
-- a venue-less copy 30 minutes off: its own event (exact start only when a venue is missing)
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.ww2#', 'Wild Work Reading + Book Signing w/ Dr. Libby Ehlers',
  '2027-12-04T02:30:00Z', '2027-12-04T04:00:00Z', null, null));
select isnt(pg_temp.ev('truckee-chamber', 't47.ww2#'), pg_temp.ev('alibi-truckee', 't47.3479@alibi#'), 'N3 a venue-less copy at another start stays apart');
-- a venue-less copy with an unrelated title at the same minute: its own event
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.other#', 'Snowshoe Tour T47', '2027-12-04T02:00:00Z', '2027-12-04T04:00:00Z', null, null));
select isnt(pg_temp.ev('truckee-chamber', 't47.other#'), pg_temp.ev('alibi-truckee', 't47.3479@alibi#'), 'N4 a different title at the same minute stays apart');

select * from finish();
rollback;
