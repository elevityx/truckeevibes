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
select isnt(pg_temp.ev('truckee-chamber', 't47.84619#'), pg_temp.ev('alibi-truckee', 't47.3407@alibi#'), 'P4 a similar but different title (0.61) is not auto-joined (repair-only pair)');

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

-- a short generic title (under 4 words), venue-less, same minute as a venued event: its own event
select pg_temp.apply('alibi-truckee', pg_temp.item('t47.lm1#', 'Live Music T47', '2027-12-09T03:00:00Z', null,
  'Alibi Ale Works - Truckee Public House T47', '10069 Bridge St, Truckee, CA 96161', 39.3291704, -120.1843897));
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.lm2#', 'Live Music T47', '2027-12-09T03:00:00Z', null, null, null));
select isnt(pg_temp.ev('truckee-chamber', 't47.lm2#'), pg_temp.ev('alibi-truckee', 't47.lm1#'), 'N5 a short title (< 4 words) is never joined without a venue');
-- a venue-less copy never joins a hidden event (e.g. a staff-hidden notice)
select pg_temp.apply('alibi-truckee', pg_temp.item('t47.hid#', 'Holiday Craft Night For Everyone', '2027-12-12T02:00:00Z', null,
  'Alibi Ale Works - Truckee Public House T47', '10069 Bridge St, Truckee, CA 96161', 39.3291704, -120.1843897));
update public.events set status = 'hidden', status_by_admin = true where id = pg_temp.ev('alibi-truckee', 't47.hid#');
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.hid2#', 'Holiday Craft Night For Everyone', '2027-12-12T02:00:00Z', null, null, null));
select isnt(pg_temp.ev('truckee-chamber', 't47.hid2#'), pg_temp.ev('alibi-truckee', 't47.hid#'), 'N6 a venue-less copy never joins a hidden event');

-- D1 guard: two venues 50 m apart whose live areas differ stay two cards (fails if the area test is removed)
insert into public.venues (name, normalized_name, address, town, area, lat, lng, geocoder)
values ('Edge Venue A T47', 'edge venue a t47', '1 Edge Rd', 'Truckee', 'truckee', 39.3300, -120.1700, 'admin'),
       ('Edge Venue B T47', 'edge venue b t47', '2 Edge Rd', 'Truckee', 'tahoe_city_west_shore', 39.3304, -120.1700, 'admin');
select pg_temp.apply('alibi-truckee', pg_temp.item('t47.ea#', 'Edge Night T47', '2027-12-13T02:00:00Z', null, 'Edge Venue A T47', '1 Edge Rd'));
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.eb#', 'Edge Night T47', '2027-12-13T02:00:00Z', null, 'Edge Venue B T47', '2 Edge Rd'));
select isnt(pg_temp.ev('truckee-chamber', 't47.eb#'), pg_temp.ev('alibi-truckee', 't47.ea#'), 'N7 venues within 150 m but in different live areas stay apart');

-- ---------------------------------------------------------------------------------------------------------------------
-- Repair block (verbatim copy of the migration's DO body, as a function) against fixture rows with the real ids
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.repair() returns void language plpgsql as $R$
declare
  p record; a public.events; b public.events; v_surv public.events; v_loser public.events;
begin
  perform pg_advisory_xact_lock(7311046001);   -- the cluster drain lock first, as ingest takes it (no deadlock with a drain)
  for p in select * from (values
      ('573fb420-abd2-484c-b4d5-1c1d173efc1c'::uuid, 'model railroad',
       'e665e579-5953-4416-9903-29dddd8d3309'::uuid, 'model railroad', '2026-12-03 23:00:00+00'::timestamptz),
      ('bcf27d8a-1e27-4021-bf9e-9759ecfe4d12'::uuid, 'wild work reading book signing w dr libby ehlers',
       'c018a924-ea64-464e-9061-7961b6f9d7fa'::uuid, 'wild work reading book signing w dr libby ehlers', '2026-12-04 02:00:00+00'::timestamptz),
      ('3526b698-12cf-4329-938a-92686ad6d74c'::uuid, 'holiday block party at nonprofit row',
       '5067b7ba-a4d0-4a1e-a5ca-78539b6cad34'::uuid, 'holiday block party at nonprofit row', '2026-12-11 00:30:00+00'::timestamptz),
      ('b21a7d0a-8a70-46bf-9072-92c3e9fe0289'::uuid, 'the rescue avalanche education series 3',
       'e24614c8-7935-4657-9b70-9cc853d2329a'::uuid, 'the rescue avalanche education series w tahoe mountain sports', '2026-12-17 02:00:00+00'::timestamptz)
    ) as t(a_id, a_title, b_id, b_title, starts)
  loop
    perform 1 from public.events x where x.id in (p.a_id, p.b_id) order by x.id for update;
    select * into a from public.events x where x.id = p.a_id;
    select * into b from public.events x where x.id = p.b_id;
    if a.id is null or b.id is null or a.merged_into is not null or b.merged_into is not null then
      raise notice 'dedupe_repair: skip % / % (missing or already merged)', p.a_id, p.b_id;
      continue;
    end if;
    if a.normalized_title <> p.a_title or b.normalized_title <> p.b_title or a.starts_at <> p.starts or b.starts_at <> p.starts
       or a.status <> 'published' or b.status <> 'published' then
      raise exception 'dedupe_repair: pair % / % changed since the pre-push read', p.a_id, p.b_id using errcode = '22023';
    end if;
    if private.event_is_exported(a.id) and not private.event_is_exported(b.id) then v_surv := a; v_loser := b;
    elsif private.event_is_exported(b.id) and not private.event_is_exported(a.id) then v_surv := b; v_loser := a;
    elsif (a.created_at, a.id) <= (b.created_at, b.id) then v_surv := a; v_loser := b;
    else v_surv := b; v_loser := a; end if;
    update public.events set merged_into = v_surv.id, status = 'hidden', status_by_admin = true where id = v_loser.id;
    insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
      values (v_loser.id, 'status', to_jsonb(v_loser.status::text), to_jsonb('hidden'::text), 'rule:dedupe_repair'),
             (v_loser.id, 'merged_into', null, to_jsonb(v_surv.id), 'rule:dedupe_repair');
    update public.source_events set cluster_id = v_surv.id, needs_cluster = true where cluster_id = v_loser.id;
    update public.review_cards set status = 'closed', decision = 'merged', decided_at = now()
     where status = 'open' and kind in ('event', 'possible_duplicate') and (event_id = v_loser.id or other_event_id = v_loser.id);
    perform private.recompute_event(v_surv.id);
    raise notice 'dedupe_repair: merged % into %', v_loser.id, v_surv.id;
  end loop;
end $R$;

insert into public.events (id, region_id, title, summary, starts_at, ends_at, time_known, status, created_at)
values ('573fb420-abd2-484c-b4d5-1c1d173efc1c', private.region_id(), 'Model Railroad', 'Details on the organizer''s site.', '2026-12-03 23:00:00+00', '2026-12-04 01:00:00+00', true, 'published', '2026-10-19 13:05:09+00'),
       ('e665e579-5953-4416-9903-29dddd8d3309', private.region_id(), 'Model Railroad', 'Details on the organizer''s site.', '2026-12-03 23:00:00+00', '2026-12-04 01:00:00+00', true, 'published', '2026-12-01 23:08:08+00');
select lives_ok($$select pg_temp.repair()$$, 'R1 the repair runs (other pairs missing: skipped)');
select is((select merged_into from public.events where id = 'e665e579-5953-4416-9903-29dddd8d3309'), '573fb420-abd2-484c-b4d5-1c1d173efc1c'::uuid, 'R1 the newer copy merges into the older one');
select is((select status::text from public.events where id = 'e665e579-5953-4416-9903-29dddd8d3309'), 'hidden', 'R1 the loser is hidden');
select is((select count(*)::int from public.event_changes where event_id = 'e665e579-5953-4416-9903-29dddd8d3309' and decided_by = 'rule:dedupe_repair'), 2, 'R1 two journal rows, rule:dedupe_repair');
select lives_ok($$select pg_temp.repair()$$, 'R2 a re-run is a no-op');
select is((select count(*)::int from public.event_changes where decided_by = 'rule:dedupe_repair'), 2, 'R2 the re-run writes nothing');
insert into public.events (id, region_id, title, summary, starts_at, ends_at, time_known, status, created_at)
values ('bcf27d8a-1e27-4021-bf9e-9759ecfe4d12', private.region_id(), 'Wild Work Reading Changed', 'Details on the organizer''s site.', '2026-12-04 02:00:00+00', null, true, 'published', '2026-11-18 00:59:52+00'),
       ('c018a924-ea64-464e-9061-7961b6f9d7fa', private.region_id(), 'Wild Work Reading + Book Signing w/ Dr. Libby Ehlers', 'Details on the organizer''s site.', '2026-12-04 02:00:00+00', null, true, 'published', '2026-12-01 23:08:08+00');
select throws_ok($$select pg_temp.repair()$$, '22023', null, 'R3 a drifted pair raises (the push rolls back)');

select * from finish();
rollback;
