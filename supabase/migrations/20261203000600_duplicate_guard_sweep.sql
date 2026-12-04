-- Duplicate Guard S2 (#170, Spec_Duplicate_Guard 4 S2): the hourly sweep, the cron job, the ingest guards.
--   2.1 helpers: private.dedupe_negated / dedupe_kept / word_count (immutable, search_path = '')
--   2.2 private.dedupe_pairs(from, to): the pair finder, implements the Spec 3 tier table (A, F3, F1, F2); read only
--   2.3 private.dedupe_sweep(max_merges, max_cards, max_area): area refresh, stale-card close, tier A merge (mode 'on') or card (flag_only),
--       tiers F1-F3 as cards; one subtransaction, busy (held drain lock, lock timeout, deadlock) -> {busy:true}
--   2.4 cron 'tv-dedupe-guard' at minute 40 (unschedule by jobid select, then schedule)
--   2.5 private.cluster_and_publish with the ingest guards G1-G4 (listed rows only, no negated/plain join, containment needs 3 words,
--       the ingest card carries a note and never stacks)
--   2.6 the cumulative EXECUTE allowlist (S1's block incl. admin_unmerge_event and admin_forget_not_duplicate)
-- Why: S1 gave a merge journal, Undo and a memory; this turns them on. Every hour two listings of one event (same day, same place or one with
--   no place, same or similar title) become one card (tier A auto-merges only in mode 'on'; first release is flag_only) or a staff Queue card.
-- Guards: the migration takes the drain lock 7311046001 first (A4-2; 10 s lock_timeout, a busy drain fails the push fast and rolls back). Every new
--   function sets search_path = '' and uses fully qualified names. dedupe_sweep / dedupe_pairs / the helpers have no grant (cron runs them as
--   postgres). No table, no data block: nothing here changes data except the cron job. Sweep caps: 25 merges, 50 cards, 500 area updates.
-- Idempotent: create or replace; the cron block unschedules by jobid select (a no-op when absent) and schedules once; the grant block is the
--   same cumulative revoke + grant list as S1. The control row is not touched (an owner's 'off' survives a re-run).
-- Verbatim copies:
--   private.cluster_and_publish  20261202000350_dedupe_venue_area.sql:22-110 (the newest definition; grep confirmed) except the marked G1-G4 lines
--   grants                       20261203000500_duplicate_guard_core.sql:654-724 (S1's cumulative block incl. its two new grants)

-- A4-2 preamble: the drain lock first (see the S1 migration); held to commit, so every later acquisition here is re-entrant.
select set_config('lock_timeout', '10s', true);
select pg_advisory_xact_lock(7311046001);

-- 2.1 Helpers
create or replace function private.dedupe_negated(t text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(t, '') ~ '\m(no|not|cancelled|canceled|closed|postponed)\M'
$$;

create or replace function private.dedupe_kept(t text) returns text[]
language sql immutable set search_path = '' as $$
  select array(
    select distinct tok from unnest(string_to_array(coalesce(t, ''), ' ')) as tok
     where tok <> ''
       and tok <> all (array['a','an','the','at','of','on','in','for','with','w','and','to','by','from','day','days','night','nights','today','tonight',
         'morning','evening','monday','tuesday','wednesday','thursday','friday','saturday','sunday','mon','tue','tues','wed','thu','thur','thurs',
         'fri','sat','sun','january','february','march','april','may','june','july','august','september','october','november','december',
         'jan','feb','mar','apr','jun','jul','aug','sep','sept','oct','nov','dec','official','annual','event','events']::text[])
       and tok !~ '^[0-9]+(st|nd|rd|th)?$')
$$;

create or replace function private.word_count(t text) returns int
language sql immutable set search_path = '' as $$
  select cardinality(string_to_array(btrim(coalesce(t, '')), ' '))
$$;

-- 2.2 Pair finder (Spec 3 tiers; NOT the S0 evidence file). Read only.
create or replace function private.dedupe_pairs(p_from date, p_to date)
returns table (older uuid, newer uuid, tier text, match text)
language sql stable set search_path = '' as $$
  with ev as materialized (
    -- D3 eligible events
    select e.id, e.created_at, e.normalized_title as nt, e.start_day, e.starts_at, e.all_day, e.start_date, e.end_date, e.venue_id,
           ('title' = any (e.locked_fields)) as tlocked, v.area as v_area, v.lat as v_lat, v.lng as v_lng,
           private.dedupe_negated(e.normalized_title) as neg, private.dedupe_kept(e.normalized_title) as kept,
           private.word_count(e.normalized_title) as wc, private.event_is_exported(e.id) as exported
      from public.events e left join public.venues v on v.id = e.venue_id
     where e.merged_into is null and e.status in ('pending', 'published') and e.start_day between p_from and p_to
       and exists (select 1 from public.source_events s where s.cluster_id = e.id and s.source_status = 'live')
       and not exists (select 1 from public.source_events s join public.sources so on so.id = s.source_id
                        where s.cluster_id = e.id and so.slug like 'ttusd-%')
  ),
  pr as (
    select a.id as a_id, b.id as b_id, a.start_day,
           (a.nt = b.nt) as same_title, ex.exact as exact_start, tm.t as time_match,
           (a.venue_id is not null and a.venue_id = b.venue_id) as same_venue,
           coalesce(a.venue_id is not null and b.venue_id is not null and a.venue_id <> b.venue_id
                    and a.v_area is not null and a.v_area = b.v_area and d.m <= 150, false) as near,
           ((a.venue_id is null) <> (b.venue_id is null)) as venueless,
           d.m as dist, extensions.similarity(a.nt, b.nt) as sim,
           (a.all_day and b.all_day) as both_all_day, a.wc as a_wc,
           case when a.nt = b.nt then
             (select count(*) from ev x where x.start_day = a.start_day and x.nt = a.nt
                 and ((a.all_day and x.all_day and a.start_date = x.start_date and a.end_date is not distinct from x.end_date)
                      or (not a.all_day and not x.all_day and a.starts_at = x.starts_at))) end as gsize,
           case when (a.venue_id is null) <> (b.venue_id is null) then
             (select count(*) from ev y where y.start_day = a.start_day and y.id <> vs.id
                 and extensions.similarity(vs.nt, y.nt) >= 0.45
                 and ((vs.all_day and y.all_day) or abs(extract(epoch from vs.starts_at - y.starts_at)) <= 1800)) end as vl_partners,
           case when b.exported and not a.exported then a.tlocked else b.tlocked end as loser_locked,
           (a.exported and b.exported) as both_exported,
           case when cardinality(a.kept) <= cardinality(b.kept) then a.kept else b.kept end as small_kept,
           case when cardinality(a.kept) <= cardinality(b.kept) then b.kept else a.kept end as large_kept
      from ev a
      join ev b on a.start_day = b.start_day and (a.created_at, a.id) < (b.created_at, b.id) and a.neg = b.neg
      cross join lateral (select ((a.all_day and b.all_day and a.start_date = b.start_date and a.end_date is not distinct from b.end_date)
                                  or (not a.all_day and not b.all_day and a.starts_at = b.starts_at)) as exact) ex
      cross join lateral (select ((a.all_day and b.all_day) or abs(extract(epoch from a.starts_at - b.starts_at)) <= 1800) as t) tm
      cross join lateral (select private.dist_m(a.v_lat, a.v_lng, b.v_lat, b.v_lng) as m) d
      cross join lateral (select case when a.venue_id is null then a.id else b.id end as id,
                                 case when a.venue_id is null then a.nt else b.nt end as nt,
                                 case when a.venue_id is null then a.all_day else b.all_day end as all_day,
                                 case when a.venue_id is null then a.starts_at else b.starts_at end as starts_at) vs
     where not private.is_not_duplicate(a.id, b.id)
  ),
  ti as (
    select pr.*,
           case
             when same_title and exact_start and (same_venue or (venueless and a_wc >= 4)) and gsize = 2
                  and not both_exported and not loser_locked then 'A'
             when same_title and exact_start and (same_venue or near or venueless) then 'F3'
             when sim >= 0.45 and time_match and (same_venue or near or (venueless and vl_partners = 1)) then 'F1'
             when cardinality(small_kept) > 0 and small_kept <@ large_kept
                  and exists (select 1 from unnest(small_kept) w where w ~ '^[a-z]{4,}$')
                  and time_match and (same_venue or near) then 'F2'
           end as tier
      from pr
  )
  select ti.a_id as older, ti.b_id as newer, ti.tier,
         case ti.tier
           when 'A' then case when ti.same_venue then 'same title, place and time' else 'same title and time · one has no place' end
           when 'F3' then 'same title and time · ' ||
                          case when ti.gsize <> 2 then 'more than two copies'
                               when ti.loser_locked then 'title locked'
                               when ti.near then 'different venues ' || round(ti.dist)::int || ' m apart'
                               when ti.venueless then 'one has no place'
                               else 'both listings exported' end
           else case when ti.same_venue then 'same place'
                     when ti.near then round(ti.dist)::int || ' m apart'
                     else 'one has no place' || case when ti.exact_start then ' · same start' else '' end end
                || case when ti.both_all_day then ' · both all day' else '' end
                || ' · title ' || to_char(round(ti.sim::numeric, 2), 'FM0.00')
                || case when ti.tier = 'F2' then ' · shared word "' ||
                          left((select min(w) from unnest(ti.small_kept) w where w ~ '^[a-z]{4,}$'), 20) || '"' else '' end
         end as match
    from ti
   where ti.tier is not null
   order by ti.start_day, ti.a_id, ti.b_id
$$;

-- 2.3 Sweep (plpgsql, not security definer; cron runs it as postgres)
create or replace function private.dedupe_sweep(p_max_merges int default 25, p_max_cards int default 50, p_max_area int default 500)
returns jsonb language plpgsql set search_path = '' as $$
declare
  cap_merge int := least(greatest(coalesce(p_max_merges, 0), 0), 25);
  cap_cards int := least(greatest(coalesce(p_max_cards, 0), 0), 50);
  cap_area  int := least(greatest(coalesce(p_max_area, 0), 0), 500);
  v_mode text; v_today date; p record; v_live boolean; v_found int; v_result jsonb; v_tier text; v_match text; v_day date;
  n_merged int := 0; n_cards int := 0; n_area int := 0; n_expired int := 0; n_stale int := 0; n_pairs int := 0; v_capped boolean := false;
begin
  select c.mode into v_mode from private.dedupe_control c where c.id;
  if v_mode is null or v_mode = 'off' then return jsonb_build_object('skipped', 'off'); end if;   -- writes nothing, last_run_at untouched
  if not pg_try_advisory_xact_lock(7311046001) then return jsonb_build_object('busy', true); end if;   -- the next hour retries
  perform set_config('lock_timeout', '5s', true);
  v_today := (now() at time zone 'America/Los_Angeles')::date;

  -- 1 area refresh (D7): late venue locations fix the cached area of listed events
  with s as (select e.id, v.area from public.events e join public.venues v on v.id = e.venue_id
              where e.merged_into is null and e.status = 'published' and v.area is not null and e.area is distinct from v.area
                and coalesce(e.ends_at, e.starts_at + interval '3 hours') > now() - interval '1 hour'
                and e.starts_at < now() + make_interval(days => 120)
              order by e.starts_at, e.id limit cap_area for update of e skip locked)
  update public.events set area = s.area from s where public.events.id = s.id;
  get diagnostics n_area = row_count;

  -- 2 close stale open dup cards: a side already past -> 'expired'; a side merged or no longer pending/published -> 'stale'
  update public.review_cards c set status = 'closed', decision = 'expired', decided_at = now()
   where c.kind = 'possible_duplicate' and c.status = 'open'
     and exists (select 1 from public.events e where e.id in (c.event_id, c.other_event_id) and e.start_day < v_today);
  get diagnostics n_expired = row_count;
  update public.review_cards c set status = 'closed', decision = 'stale', decided_at = now()
   where c.kind = 'possible_duplicate' and c.status = 'open'
     and exists (select 1 from public.events e where e.id in (c.event_id, c.other_event_id)
                   and (e.merged_into is not null or e.status not in ('pending', 'published')));
  get diagnostics n_stale = row_count;

  -- 3/4 pairs: tier A merges (mode 'on', after the A8-1 re-check under row locks) or becomes a "would merge" card (flag_only); tiers F1-F3 become cards
  for p in select * from private.dedupe_pairs(v_today, v_today + 60) loop
    n_pairs := n_pairs + 1;
    select count(*) = 2 into v_live from public.events e
     where e.id in (p.older, p.newer) and e.merged_into is null and e.status in ('pending', 'published');
    if not v_live then continue; end if;   -- an earlier merge this run took one side
    v_tier := p.tier; v_match := p.match;
    if v_tier = 'A' and v_mode = 'on' then
      if n_merged >= cap_merge then v_capped := true; continue; end if;
      -- A8-1: the pair was read without row locks; an admin edit (title lock, hide) may have committed since. Lock both events (merge_events'
      -- own order), then re-run the finder for that day and act on the refreshed row (READ COMMITTED sees the admin's commit after the wait).
      -- A held row beyond the 5 s lock_timeout -> lock_not_available -> busy (below), as for every other wait.
      perform 1 from public.events x where x.id in (p.older, p.newer) order by x.id for update;
      select e.start_day into v_day from public.events e where e.id = p.older;
      v_tier := null; v_match := null;
      select r.tier, r.match into v_tier, v_match from private.dedupe_pairs(v_day, v_day) r where r.older = p.older and r.newer = p.newer;
      if v_tier = 'A' then
        perform private.merge_events(p.older, p.newer, 'rule:dedupe_guard', left(v_match, 80));
        n_merged := n_merged + 1;
        continue;
      end if;
    end if;
    if v_tier is null then continue; end if;   -- no longer a pair (hidden, merged, remembered...): nothing to say
    if n_cards < cap_cards then
      insert into public.review_cards (kind, event_id, other_event_id, match)
        values ('possible_duplicate', p.newer, p.older, left(case when v_tier = 'A' then 'would merge · ' || v_match else v_match end, 80))
        on conflict do nothing;
      get diagnostics v_found = row_count;
      if v_found > 0 then n_cards := n_cards + 1; end if;
    elsif not exists (select 1 from public.review_cards c where c.kind = 'possible_duplicate' and c.status = 'open'
                       and least(c.event_id, c.other_event_id) = least(p.older, p.newer)
                       and greatest(c.event_id, c.other_event_id) = greatest(p.older, p.newer)) then
      v_capped := true;
    end if;
  end loop;

  v_result := jsonb_build_object('at', now(), 'mode', v_mode, 'merged', n_merged, 'cards', n_cards, 'area', n_area,
                                 'expired', n_expired, 'stale', n_stale, 'pairs', n_pairs, 'capped', v_capped);
  update private.dedupe_control set last_run_at = now(), last_result = v_result where id;
  return v_result;
exception when lock_not_available or deadlock_detected then
  return jsonb_build_object('busy', true);   -- the subtransaction rolls back; last_run_at untouched
end $$;

-- 2.4 Cron (C5): the jobid select is a no-op when the job is absent (cron.unschedule('<name>') would raise on the first apply)
select cron.unschedule(j.jobid) from cron.job j where j.jobname = 'tv-dedupe-guard';
select cron.schedule('tv-dedupe-guard', '40 * * * *', $$select private.dedupe_sweep()$$);

-- 2.5 cluster_and_publish: verbatim from 20261202000350_dedupe_venue_area.sql:22-110 except the marked G1-G4 lines.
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
         -- G1 (A1-P1): listed rows only, except a row a PERSON hid or rejected at the same venue with an identical title
         --   (newest status journal row admin:%), so a re-list of it stays hidden. Autopilot (rule:autopilot_*) and notice
         --   (rule:notice) hides, and rows at another venue within 150 m, never take the join.
         and (e.status in ('pending', 'published')
              or (e.status in ('hidden', 'rejected') and e.status_by_admin
                  and e.venue_id = se.venue_id and e.normalized_title = se.normalized_title
                  and (select ec.decided_by from public.event_changes ec where ec.event_id = e.id and ec.field = 'status'
                        order by ec.at desc, ec.id desc limit 1) like 'admin:%'))
         -- G2: never pair a negated title with a plain one ("No Live Music Tonight" / "Live Music"): no join, no card
         and private.dedupe_negated(e.normalized_title) = private.dedupe_negated(se.normalized_title)
       order by case when e.status in ('pending', 'published') and e.normalized_title = se.normalized_title then 0  -- G1 rank:
                     when e.status in ('hidden', 'rejected') then 1     -- the person-hidden identical title (arm above) beats
                     else 2 end,                                        -- any other listed neighbor
                sim desc, e.created_at, e.id limit 1;
      v_join := null;
      if found and (best.sim >= 0.6
                    or (private.token_contained(best.normalized_title, se.normalized_title)        -- G3: containment needs >= 3 words,
                        and least(private.word_count(best.normalized_title), private.word_count(se.normalized_title)) >= 3)) then  -- checked HERE only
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
          insert into public.review_cards (kind, event_id, other_event_id, source_id, match)      -- G4: never stacks, never rolls back a drain
            values ('possible_duplicate', v_new, best.id, se.source_id, left('ingest · title ' || round(best.sim::numeric, 2), 80))
            on conflict do nothing;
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

-- 2.6 Grants: S1's cumulative block verbatim (20261203000500_duplicate_guard_core.sql:654-724), including admin_unmerge_event and admin_forget_not_duplicate.
-- 9 Grants (cumulative): deny everything, then the exact cumulative allowlist (N2 block + the six N3 svc_nl_* RPCs).
revoke all on all tables    in schema public, private from service_role;
revoke all on all sequences in schema public, private from service_role;
revoke execute on all functions in schema public  from public, anon, authenticated, service_role;
revoke execute on all functions in schema private from public, anon, authenticated, service_role;

grant execute on function public.list_sources_public() to anon, authenticated;
grant execute on function public.list_events(integer) to anon, authenticated;
grant execute on function public.admin_whoami() to authenticated;
grant execute on function public.admin_list_sources() to authenticated;
grant execute on function public.admin_set_source_enabled(text, boolean) to authenticated;
grant execute on function public.admin_set_source_trust(text, text) to authenticated;
grant execute on function public.admin_merge_events(uuid, uuid) to authenticated;
grant execute on function public.admin_queue(text, integer) to authenticated;
grant execute on function public.admin_card_open(uuid) to authenticated;
grant execute on function public.admin_decide_card(uuid, text, text, integer) to authenticated;
grant execute on function public.admin_update_event(uuid, jsonb) to authenticated;
grant execute on function public.admin_set_event_status(uuid, text, text) to authenticated;
grant execute on function public.admin_unlock_field(uuid, text) to authenticated;
grant execute on function public.admin_source_health() to authenticated;
grant execute on function public.admin_add_suppression(text, text, text) to authenticated;
grant execute on function public.admin_log_activity(text, integer) to authenticated;
grant execute on function public.svc_ingest_nonce(text) to service_role;
grant execute on function public.svc_issue_run_grants() to service_role;
grant execute on function public.svc_ingest_batch(text, jsonb, jsonb) to service_role;
grant execute on function public.svc_set_venue_geocode(uuid, double precision, double precision, text) to service_role;
grant execute on function public.svc_cluster_and_publish(integer) to service_role;
grant execute on function public.svc_weekly_report() to service_role;
grant execute on function public.admin_owner_minutes_7d() to authenticated;
grant execute on function public.list_event_pages() to anon, authenticated;
grant execute on function public.api_events_v1(text, text, integer, date, date, text[], text[], integer, text) to anon, authenticated;
grant execute on function public.svc_manual_grant(text) to service_role;
grant execute on function public.admin_set_force_due(text, boolean) to authenticated;
grant execute on function public.admin_set_read_request(text, boolean) to authenticated;
grant execute on function public.admin_jobs(integer) to authenticated;
grant execute on function public.svc_manual_grant_requested(text) to service_role;
grant execute on function public.svc_autopilot_claim(bigint) to service_role;
grant execute on function public.svc_autopilot_mark(bigint, text, text) to service_role;
grant execute on function public.svc_autopilot_state() to service_role;
grant execute on function public.public_nl_enroll_open() to anon, authenticated;
grant execute on function public.public_nl_next_sends() to anon, authenticated;
grant execute on function public.admin_nl_stats() to authenticated;
grant execute on function public.svc_nl_subscribe(text, jsonb, text, bytea, bytea) to service_role;
grant execute on function public.svc_nl_outbox_fill(uuid, text) to service_role;
grant execute on function public.svc_nl_challenge_peek(bytea) to service_role;
grant execute on function public.svc_nl_confirm(bytea) to service_role;
grant execute on function public.svc_nl_get_prefs(uuid, integer, timestamptz) to service_role;
grant execute on function public.svc_nl_peek_unsub(uuid, integer) to service_role;
grant execute on function public.svc_nl_set_prefs(uuid, integer, timestamptz, jsonb) to service_role;
grant execute on function public.svc_nl_pause(uuid, integer, timestamptz, integer) to service_role;
grant execute on function public.svc_nl_unsubscribe(uuid, integer, timestamptz, boolean) to service_role;
grant execute on function public.svc_nl_undo(uuid, integer, uuid) to service_role;
grant execute on function public.svc_nl_delete(uuid, integer, timestamptz) to service_role;
grant execute on function public.svc_nl_fresh_link(uuid, integer, bytea) to service_role;
grant execute on function public.svc_nl_suppress(bytea, text) to service_role;
grant execute on function public.svc_nl_worker_begin(uuid) to service_role;
grant execute on function public.svc_nl_outbox_claim(uuid, integer) to service_role;
grant execute on function public.svc_nl_release(uuid) to service_role;
grant execute on function public.svc_nl_prepare(text, uuid) to service_role;
grant execute on function public.svc_nl_mark(text, uuid, text, text, text, integer) to service_role;
grant execute on function public.svc_nl_provider_event(text, text, text, bytea[], text, text) to service_role;
grant execute on function public.svc_nl_budget_reserve(text, text) to service_role;
grant execute on function public.svc_nl_wake_due() to service_role;
grant execute on function public.svc_nl_issue_due() to service_role;
grant execute on function public.svc_nl_materialize(uuid, text) to service_role;
grant execute on function public.svc_nl_issue_claim(uuid, uuid, integer) to service_role;
grant execute on function public.svc_nl_store_payload(text, uuid, text, bytea) to service_role;
grant execute on function public.svc_nl_issue_skip(uuid, text) to service_role;
grant execute on function public.svc_nl_issue_finalize(uuid) to service_role;
grant execute on function public.admin_unmerge_event(uuid) to authenticated;
grant execute on function public.admin_forget_not_duplicate(uuid, uuid) to authenticated;
