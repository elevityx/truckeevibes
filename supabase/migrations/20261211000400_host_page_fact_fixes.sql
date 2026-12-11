-- Host-page fact fixes, 2026-12-11 (owner fact checks of Dec 8 and Dec 11; vault ledger Orchestration_Social_Schedule rows 85, 88, 96).
-- Every value below was re-read on the host's own page on 2026-12-11 (honest bot UA, robots.txt read in full):
--   Festive Fridays Downtown, Dec 11 + 18: 4–7 pm (visittruckeetahoe.com/things-to-do/events/festive-fridays-in-downtown-truckee
--     "December 4, 11 & 18 | 4–7 PM"; historictruckee.com confirms the dates). Our only source is the Truckee Chamber listing, which says
--     5–7 pm (read 2026-12-01; the Chamber is behind a bot check, so it has not been re-read since). Not a parse bug: the stored end
--     (7 pm) matches, only the Chamber's start differs. The start is locked so a later Chamber read cannot put 5 pm back.
--   Handel's Messiah, TOCCATA, Truckee, Mon Dec 14: 6:30–8:30 pm (tickets.tahoesymphony.com; the Chamber says 8:00).
--   Messiah, Tahoe Philharmonic, Sat Dec 12, 3–5 pm: Everline Resort & Spa, 400 Resort Rd, Olympic Valley (tickettailor.com/events/
--     tahoephilharmonic). The Chamber listing has no venue. Coordinates: OpenStreetMap "Everline Resort & Spa, 400".
--   Victor Wooten (Fri Dec 11) and Dead Winter Carpenters (Sat Dec 12): Crown Room (the casino's event pages and events list cards).
--   Holly Jolly Strolls Dec 11: no age rule for the stroll. The "18 + only" in visittahoecity.org/event/hollyjolly121126/ belongs to
--     a separate ticketed party listed inside that day's program.
--   Science Distilled, Dec 10 (past): "Ages 21+" (nvdm.org event page; the feed only has the category "Adults-only", mapped to 18+).
--   SHE Workshop, Dec 9 (past): at Tremigo Mexican Kitchen, Olympic Valley, "Advance registration is required. Register at
--     spiritrebel.co/she" (palisadestahoe.com she-mixer-1). Coordinates: OpenStreetMap "Tremigo Mexican Kitchen & Tequila Bar, 1850".
-- Crystal Bay root cause (systematic): the casino's REST text rarely names the room, so most shows arrive as "Crystal Bay Casino"; the
-- only venue row was "Crystal Bay Casino Red Room", and private.resolve_venue step 2 (same spot, name contained / similar) matched
-- both "Crystal Bay Casino" and "Crystal Bay Casino Crown Room" to it and stored them as its aliases. So every Crown Room or roomless
-- show read "Red Room". Repair: a venue row per room plus one for the casino without a room (same address and coordinates), the two
-- wrong aliases removed, and the casino's source rows re-pointed by the venue name they carry. The adapter now reads the room from the
-- casino's events list card (wprest_crystalbay.4), so the next read names the room for every show.
-- Field patches go through private.apply_event_patch (admin_update_event semantics: locked_fields + field_sources 'admin', journaled
-- in event_changes as rule:host_page_fact_check). Guards: an id missing from this database -> notice and skip (local db); a field
-- already at the target and locked -> skip (re-run; at the target but unlocked, e.g. by the recompute above -> patched to lock it); a field at none of the pre-push values listed nor at the target -> raise 22023 (push rolls back).
-- No table, no function, no grant.

do $$
declare
  v_red uuid := '928fd141-f0ae-4414-92fa-00df6d94423e';
  r public.venues;
  v_crown uuid; v_plain uuid; v_ever uuid; v_tremigo uuid;
  v_ids uuid[];
  e record;
  p record;
  v_cur jsonb;
  v_locked boolean;
begin
  perform pg_advisory_xact_lock(7311046001);   -- cluster drain lock first, same order as ingest

  -- 1. Venues -------------------------------------------------------------------------------------------------------------------------
  select * into r from public.venues where id = v_red;
  if r.id is not null then
    insert into public.venues (name, normalized_name, address, town, area, lat, lng, geocoder, verified)
      values ('Crystal Bay Casino Crown Room', private.normalize_title('Crystal Bay Casino Crown Room'), r.address, r.town, r.area, r.lat, r.lng, 'admin', true),
             ('Crystal Bay Casino', private.normalize_title('Crystal Bay Casino'), r.address, r.town, r.area, r.lat, r.lng, 'admin', true)
      on conflict (normalized_name, town) do nothing;
    select id into v_crown from public.venues where normalized_name = private.normalize_title('Crystal Bay Casino Crown Room') and town is not distinct from r.town;
    select id into v_plain from public.venues where normalized_name = private.normalize_title('Crystal Bay Casino') and town is not distinct from r.town;
    update public.venues set aliases = array(select a from unnest(aliases) a
                                              where a not in (private.normalize_title('Crystal Bay Casino'), private.normalize_title('Crystal Bay Casino Crown Room')) order by a)
     where id = v_red and aliases && array[private.normalize_title('Crystal Bay Casino'), private.normalize_title('Crystal Bay Casino Crown Room')];
    -- the casino's source rows follow the venue name they carry
    with moved as (
      update public.source_events se
         set venue_id = case se.facts ->> 'venue_name' when 'Crystal Bay Casino Crown Room' then v_crown else v_plain end
        from public.sources s
       where s.id = se.source_id and s.slug = 'crystal-bay-casino' and se.venue_id = v_red
         and se.facts ->> 'venue_name' in ('Crystal Bay Casino Crown Room', 'Crystal Bay Casino')
      returning se.cluster_id)
    select coalesce(array_agg(distinct cluster_id) filter (where cluster_id is not null), '{}') into v_ids from moved;
    for e in select x.id from public.events x where x.id = any (v_ids) order by x.id loop
      perform private.recompute_event(e.id);
    end loop;
    if v_crown is null or v_plain is null then raise exception 'crystal_bay_rooms: venue rows missing' using errcode = '22023'; end if;
    raise notice 'crystal_bay_rooms: % events recomputed', cardinality(v_ids);
  else
    raise notice 'crystal_bay_rooms: skip (Red Room venue not in this database)';
  end if;

  insert into public.venues (name, normalized_name, address, town, area, lat, lng, geocoder, verified)
    values ('Everline Resort & Spa', private.normalize_title('Everline Resort & Spa'), '400 Resort Rd, Olympic Valley, CA 96146', 'Olympic Valley',
            private.area_for(39.198752, -120.2179323), 39.198752, -120.2179323, 'admin', true),
           ('Tremigo Mexican Kitchen', private.normalize_title('Tremigo Mexican Kitchen'), '1850 Village South Rd, Olympic Valley, CA 96146', 'Olympic Valley',
            private.area_for(39.1970254, -120.2334926), 39.1970254, -120.2334926, 'admin', true)
    on conflict (normalized_name, town) do nothing;
  select id into v_ever from public.venues where normalized_name = private.normalize_title('Everline Resort & Spa') and town = 'Olympic Valley';
  select id into v_tremigo from public.venues where normalized_name = private.normalize_title('Tremigo Mexican Kitchen') and town = 'Olympic Valley';

  -- 2. Event fields: (event, field, pre-push value, target) -------------------------------------------------------------------------
  for p in
    select * from (values
      ('60808001-3a34-4fa9-b18b-a0b26b6fa40d'::uuid, 'starts_at', '["2026-12-12T01:00:00+00:00"]'::jsonb, '"2026-12-12T00:00:00+00:00"'::jsonb), -- Festive Fridays Dec 11, 4 pm
      ('10918552-0a0a-4b16-b475-18cd81ecb135'::uuid, 'starts_at', '["2026-12-19T01:00:00+00:00"]'::jsonb, '"2026-12-19T00:00:00+00:00"'::jsonb), -- Festive Fridays Dec 18, 4 pm
      ('e6c0dc18-b1e9-4b4c-bae7-d098cc0340b5'::uuid, 'ends_at',   '["2026-12-15T04:00:00+00:00"]'::jsonb, '"2026-12-15T04:30:00+00:00"'::jsonb), -- Messiah Truckee ends 8:30 pm
      ('8a7aafa1-4919-4a3b-b845-118b5eeab33e'::uuid, 'venue_id',  '[null]'::jsonb,                      to_jsonb(v_ever)),                     -- Messiah Sat: Everline
      ('4b6b9a7f-93f3-4a97-9c86-e79b3b134b93'::uuid, 'venue_id',  jsonb_build_array(v_red, v_plain),    to_jsonb(v_crown)),                    -- Wooten: Crown Room
      ('71cfb952-678b-459a-943d-4c071b78a29f'::uuid, 'venue_id',  jsonb_build_array(v_red, v_plain),    to_jsonb(v_crown)),                    -- Dead Winter Carpenters: Crown Room
      ('fafab35b-9823-40ef-b0f0-7205f564a89f'::uuid, 'age',       '["18_plus"]'::jsonb,                 '"unknown"'::jsonb),                   -- Holly Jolly Dec 11: no 18+
      ('12a5ef8a-c04e-49c4-a8ad-08b49ea39395'::uuid, 'age',       '["18_plus"]'::jsonb,                 '"21_plus"'::jsonb),                   -- Science Distilled: 21+
      ('d89239db-2821-45fa-9784-1bffa15aa12a'::uuid, 'venue_id',  '["7680e0fb-cb77-48e8-8067-f612eab3b928"]'::jsonb, to_jsonb(v_tremigo)),       -- SHE workshop: Tremigo
      ('d89239db-2821-45fa-9784-1bffa15aa12a'::uuid, 'ticket_url','[null]'::jsonb,                      '"https://www.spiritrebel.co/she"'::jsonb) -- SHE: registration link
    ) t(id, field, pre, target)
  loop
    select to_jsonb(x) -> p.field, p.field = any (x.locked_fields) into v_cur, v_locked
      from public.events x where x.id = p.id and x.merged_into is null for update;
    if not found then
      raise notice 'host_page_fact_check: skip % (not in this database)', p.id;
      continue;
    end if;
    if p.target is null or p.target = 'null'::jsonb then
      raise exception 'host_page_fact_check: no target for % %', p.id, p.field using errcode = '22023';
    end if;
    -- timestamps compare as instants, not as text
    if p.field in ('starts_at', 'ends_at') then
      if (v_cur #>> '{}')::timestamptz = (p.target #>> '{}')::timestamptz then
        if v_locked then continue; end if;   -- done on an earlier run
      elsif v_cur is null or v_cur = 'null'::jsonb or (v_cur #>> '{}')::timestamptz <> (p.pre ->> 0)::timestamptz then
        raise exception 'host_page_fact_check: % % changed since the pre-push read', p.id, p.field using errcode = '22023';
      end if;
    else
      if v_cur is not distinct from p.target then
        if v_locked then continue; end if;   -- done on an earlier run
      elsif not (p.pre @> jsonb_build_array(coalesce(v_cur, 'null'::jsonb))) then
        raise exception 'host_page_fact_check: % % changed since the pre-push read', p.id, p.field using errcode = '22023';
      end if;
    end if;
    perform private.apply_event_patch(p.id, jsonb_build_object(p.field, p.target), 'rule:host_page_fact_check');
  end loop;
end $$;

-- Self-check (only where the rows exist, so a fresh local reset passes)
do $$ begin
  if exists (select 1 from public.venues where id = '928fd141-f0ae-4414-92fa-00df6d94423e')
     and (exists (select 1 from public.venues where id = '928fd141-f0ae-4414-92fa-00df6d94423e'
                   and aliases && array[private.normalize_title('Crystal Bay Casino'), private.normalize_title('Crystal Bay Casino Crown Room')])
          or exists (select 1 from public.source_events se join public.sources s on s.id = se.source_id
                      where s.slug = 'crystal-bay-casino' and se.venue_id = '928fd141-f0ae-4414-92fa-00df6d94423e'
                        and se.facts ->> 'venue_name' in ('Crystal Bay Casino Crown Room', 'Crystal Bay Casino'))) then
    raise exception 'host_page_fact_check_state: crystal bay';
  end if;
  if exists (select 1 from public.events where id = '60808001-3a34-4fa9-b18b-a0b26b6fa40d'
              and (starts_at <> timestamptz '2026-12-12T00:00:00Z' or not ('starts_at' = any (locked_fields)))) then
    raise exception 'host_page_fact_check_state: festive fridays';
  end if;
  if exists (select 1 from public.events where id = '8a7aafa1-4919-4a3b-b845-118b5eeab33e'
              and venue_id is distinct from (select id from public.venues where normalized_name = private.normalize_title('Everline Resort & Spa') and town = 'Olympic Valley')) then
    raise exception 'host_page_fact_check_state: everline';
  end if;
end $$;
