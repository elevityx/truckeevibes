-- Duplicate cards on Thu 2026-12-03 (issue #164). Two causes in private.cluster_and_publish, plus a one-time repair.
-- D1 (Model Railroad, Chamber re-listing 84360 -> 84426): the candidate filter compared the EVENT's cached `area` with the
--    arriving copy's venue area. A venue that gets coordinates later from another source (private.resolve_venue, geocoder
--    'source') never re-queues the events already at it, so those events keep area null and no later copy at the same venue,
--    start and title can join them. Fix: compare the candidate's venue's live area (`ev.area`). Rows that reach this filter
--    always have a venue (the venue test needs one), so venue-less behavior is unchanged.
-- D2 (Wild Work Reading: Alibi with venue + Chamber without): a copy with no venue never matched anything (two null venue
--    ids do not compare equal; dist_m is null without coordinates). Fix: when the place rules find nothing and one side has no
--    venue, join only an event with the SAME normalized title of at least 4 words, the exact same start (all-day: the same
--    start and end date), status pending or published, at least one live contributor and no TTUSD contributor, and only when
--    exactly one such event exists. Anything looser (similar titles like "The Rescue") stays two cards until a person merges.
--    The TTUSD exact-twin path is untouched.
-- Repair: merge the 4 live pairs this left behind (Model Railroad 12-03, Wild Work 12-03, Holiday Block Party 12-10,
--    The Rescue 12-16) with admin_merge_events semantics (survivor = exported else oldest; V7: ids never re-keyed; loser
--    merged_into + hidden + journaled; open event/possible_duplicate cards on the loser closed 'merged'), journaled as
--    rule:dedupe_repair. Takes the cluster drain lock first (same lock order as ingest). A missing id or an already merged
--    pair is skipped (a re-run, or a local database without these rows); a present, unmerged pair whose title, start or
--    status (published, both) has drifted raises, so the push rolls back instead of silently leaving the duplicate.
-- No table, no new function, no grant: `create or replace` keeps private.cluster_and_publish's existing (empty) ACL.

-- cluster_and_publish: verbatim from 20261023000300_ttusd_schools.sql except the marked D1/D2 lines.
create or replace function private.cluster_and_publish(p_limit int) returns jsonb
language plpgsql set search_path = '' as $$
declare
  se public.source_events; src public.sources; best record; v_new uuid; v_area text; v_lat double precision; v_lng double precision;
  v_twin uuid; v_join uuid; v_vu uuid; v_vu_n int;   -- D1/D2: v_join, v_vu, v_vu_n
  v_changed boolean := false; v_processed int := 0; v_remaining int; v_region uuid := private.region_id();
begin
  perform pg_advisory_xact_lock(7311046001);   -- cluster drain lock (A5-2); held to commit, re-entrant inside one transaction
  for se in select * from public.source_events x where x.needs_cluster order by x.id limit least(greatest(coalesce(p_limit, 500), 1), 500)
              for update skip locked
  loop
    v_processed := v_processed + 1;
    select * into src from public.sources s where s.id = se.source_id;
    if src.trust = 'link_only' then
      update public.source_events set needs_cluster = false where id = se.id;
      continue;
    end if;
    if se.cluster_id is null then
      select v.area, v.lat, v.lng into v_area, v_lat, v_lng from public.venues v where v.id = se.venue_id;
      -- A12 begin: a TTUSD item joins only an exact-key twin (private.ttusd_twin); it never uses similarity or the 30-minute window.
      if src.slug like 'ttusd-%' then
        v_twin := private.ttusd_twin(se);
        if v_twin is not null then
          update public.source_events set cluster_id = v_twin where id = se.id;
          se.cluster_id := v_twin;
        else
            insert into public.events (region_id, title, summary, starts_at, ends_at, all_day, start_date, end_date, time_known, venue_id,
                area, price_kind, price_min, price_max, age, organizer_url, ticket_url, series_id, status, origin)
              values (v_region, se.title, 'Details on the organizer''s site.', se.starts_at, se.ends_at, se.all_day, se.start_date,
                      se.end_date, se.time_known, se.venue_id, v_area, se.price_kind, se.price_min, se.price_max, se.age, se.url,
                      se.ticket_url, se.series_id, 'pending', 'ingest')
              returning id into v_new;
            update public.source_events set cluster_id = v_new where id = se.id;
            se.cluster_id := v_new;
        end if;
      else
      -- A12 end
      select e.id, e.normalized_title, extensions.similarity(e.normalized_title, se.normalized_title) as sim into best
        from public.events e left join public.venues ev on ev.id = e.venue_id
       where e.merged_into is null and e.start_day = se.start_day
         and ev.area is not distinct from v_area   -- D1: the venue's live area, not the event's cached copy (stale after a late geocode)
         and (e.venue_id = se.venue_id or private.dist_m(ev.lat, ev.lng, v_lat, v_lng) <= 150)
         and ((e.all_day and se.all_day) or abs(extract(epoch from e.starts_at - se.starts_at)) <= 1800)
       order by sim desc, e.created_at, e.id limit 1;
      v_join := null;
      if found and (best.sim >= 0.6 or private.token_contained(best.normalized_title, se.normalized_title)) then
        v_join := best.id;
      else
        -- D2 begin: venue-unknown join. When this copy or an existing event has no venue, the place rules above can never match.
        -- Same normalized title (>= 4 words), exact start, a listed live non-TTUSD event, and exactly one such event.
        select (array_agg(e.id order by e.id))[1], count(*) into v_vu, v_vu_n
          from public.events e
         where e.merged_into is null and e.start_day = se.start_day
           and (se.venue_id is null or e.venue_id is null)
           and e.normalized_title = se.normalized_title
           and cardinality(regexp_split_to_array(btrim(se.normalized_title), '\s+')) >= 4
           and e.status in ('pending', 'published')
           and ((e.all_day and se.all_day and e.end_date is not distinct from se.end_date)
                or (not e.all_day and not se.all_day and e.starts_at = se.starts_at))
           and exists (select 1 from public.source_events z where z.cluster_id = e.id and z.source_status = 'live')
           and not exists (select 1 from public.source_events z join public.sources zs on zs.id = z.source_id
                            where z.cluster_id = e.id and zs.slug like 'ttusd-%');
        if v_vu_n = 1 then v_join := v_vu; end if;
        -- D2 end
      end if;
      if v_join is not null then
        update public.source_events set cluster_id = v_join where id = se.id;
        se.cluster_id := v_join;
      else
        insert into public.events (region_id, title, summary, starts_at, ends_at, all_day, start_date, end_date, time_known, venue_id,
            area, price_kind, price_min, price_max, age, organizer_url, ticket_url, series_id, status, origin)
          values (v_region, se.title, 'Details on the organizer''s site.', se.starts_at, se.ends_at, se.all_day, se.start_date,
                  se.end_date, se.time_known, se.venue_id, v_area, se.price_kind, se.price_min, se.price_max, se.age, se.url,
                  se.ticket_url, se.series_id, 'pending', 'ingest')
          returning id into v_new;
        update public.source_events set cluster_id = v_new where id = se.id;
        se.cluster_id := v_new;
        if best.id is not null and best.sim between 0.45 and 0.6 then
          insert into public.review_cards (kind, event_id, other_event_id, source_id) values ('possible_duplicate', v_new, best.id, se.source_id);
        end if;
      end if;
      end if;   -- A12
    end if;
    v_changed := private.recompute_event(se.cluster_id) or v_changed;
    update public.source_events set needs_cluster = false where id = se.id;
  end loop;
  select count(*) into v_remaining from public.source_events x where x.needs_cluster;
  return jsonb_build_object('processed', v_processed, 'remaining', v_remaining, 'public_changed', v_changed);
end $$;

-- BEGIN repair (idempotent; ids + expected values)
do $$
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
end $$;
-- END repair
