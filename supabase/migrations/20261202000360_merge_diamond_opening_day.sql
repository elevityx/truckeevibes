-- Diamond Peak opening day, Thu 2026-12-03: one event, two cards (owner decision 2026-12-02 "merge diamond"; follow-up to #164).
-- Diamond Peak lists the day twice: "60th Anniversary $60 Deal Day: Opening Day" (its event 5855) and "Official Opening Day – Dec. 3"
-- (its event 542, first listed as "Projected Opening Day"). Same venue, same all-day date, titles too different for the
-- cluster rule (similarity < 0.45), so ingest keeps them apart by design. The owner says they are the same event.
-- Repair: the #165 repair's admin_merge_events semantics (survivor = exported else oldest; ids never re-keyed; loser merged_into +
-- hidden + journaled; both source rows re-pointed to the survivor; open event/possible_duplicate cards on the loser closed
-- 'merged'), journaled as rule:diamond_merge. Then the survivor's title is set to one title that keeps both facts and is locked
-- (admin_update_event semantics: locked_fields + field_sources 'admin'), so a re-read of either listing cannot rename it.
-- Why it sticks: cluster_and_publish only clusters a source row whose cluster_id is null; no code path clears cluster_id, so the
-- next read of either Diamond Peak listing recomputes the survivor and never makes a second card.
-- Guards: cluster drain lock first (same order as ingest). Missing id or loser already merged -> notice, skip (re-run, local db).
-- Both present and unmerged but title, day, venue or status drifted from the pre-push read -> raise 22023 (push rolls back).
-- No table, no function, no grant.
do $$
declare
  a public.events; b public.events; v_surv public.events; v_loser public.events; s public.events;
  c_a uuid := 'cd67b133-5888-4c6e-bc88-336fb38dee1b';   -- "60th Anniversary $60 Deal Day: Opening Day" (Diamond Peak 5855)
  c_b uuid := 'e7837b53-eeb3-4760-b6ae-f783546e2142';   -- "Official Opening Day – Dec. 3" (Diamond Peak 542)
  c_venue uuid := '9aceb16e-1442-425a-b613-19eefd747ecc';
  c_title text := 'Official Opening Day: 60th Anniversary $60 Deal Day';
begin
  perform pg_advisory_xact_lock(7311046001);
  perform 1 from public.events x where x.id in (c_a, c_b) order by x.id for update;
  select * into a from public.events x where x.id = c_a;
  select * into b from public.events x where x.id = c_b;
  if a.id is null or b.id is null then
    raise notice 'diamond_merge: skip (ids not in this database)';
    return;
  end if;
  if a.merged_into is null and b.merged_into is null then
    if a.normalized_title <> '60th anniversary 60 deal day opening day' or b.normalized_title <> 'official opening day dec 3'
       or a.start_day <> date '2026-12-03' or b.start_day <> date '2026-12-03' or not a.all_day or not b.all_day
       or a.venue_id is distinct from c_venue or b.venue_id is distinct from c_venue
       or a.status <> 'published' or b.status <> 'published' then
      raise exception 'diamond_merge: pair changed since the pre-push read' using errcode = '22023';
    end if;
    if private.event_is_exported(a.id) and not private.event_is_exported(b.id) then v_surv := a; v_loser := b;
    elsif private.event_is_exported(b.id) and not private.event_is_exported(a.id) then v_surv := b; v_loser := a;
    elsif (a.created_at, a.id) <= (b.created_at, b.id) then v_surv := a; v_loser := b;
    else v_surv := b; v_loser := a; end if;
    update public.events set merged_into = v_surv.id, status = 'hidden', status_by_admin = true where id = v_loser.id;
    insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
      values (v_loser.id, 'status', to_jsonb(v_loser.status::text), to_jsonb('hidden'::text), 'rule:diamond_merge'),
             (v_loser.id, 'merged_into', null, to_jsonb(v_surv.id), 'rule:diamond_merge');
    update public.source_events set cluster_id = v_surv.id, needs_cluster = true where cluster_id = v_loser.id;
    update public.review_cards set status = 'closed', decision = 'merged', decided_at = now()
     where status = 'open' and kind in ('event', 'possible_duplicate') and (event_id = v_loser.id or other_event_id = v_loser.id);
    raise notice 'diamond_merge: merged % into %', v_loser.id, v_surv.id;
  elsif a.merged_into is distinct from b.id and b.merged_into is distinct from a.id then
    raise exception 'diamond_merge: one side merged elsewhere' using errcode = '22023';
  end if;
  -- the survivor (whichever row is not merged), title set once and locked
  select * into s from public.events x where x.id in (c_a, c_b) and x.merged_into is null;
  if s.id is null then raise exception 'diamond_merge: no survivor' using errcode = '22023'; end if;
  if s.title is distinct from c_title or not ('title' = any (s.locked_fields)) then
    update public.events set title = c_title,
        locked_fields = array(select distinct f from unnest(locked_fields || array['title']) f order by f),
        field_sources = field_sources || jsonb_build_object('title', 'admin')
      where id = s.id;
    if s.title is distinct from c_title then
      insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
        values (s.id, 'title', to_jsonb(s.title), to_jsonb(c_title), 'rule:diamond_merge');
    end if;
  end if;
  perform private.recompute_event(s.id);
end $$;
