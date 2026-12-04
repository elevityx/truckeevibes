-- Duplicate Guard S1 (#170, Spec_Duplicate_Guard 4 S1): core. Merge journal + Undo, "Not the same" memory, admin queue additions.
--   1.1 review_cards.match (<= 80 chars) + the unique open-pair index (one open possible_duplicate card per event pair; G1 closes stacked cards first)
--   1.2 private.not_duplicates (the memory) + private.dedupe_control (flag_only | on | off; inert until S2's cron), RLS enabled + forced, no grants
--   1.3 private.merge_events (the one merge body, journals merged_sources), public.admin_merge_events (now a wrapper), public.admin_unmerge_event
--       (Undo), private.unmerge_blocker, private.remember_not_duplicate / is_not_duplicate, public.admin_forget_not_duplicate (Ask again),
--       public.admin_decide_card (drain lock for dup cards; "Not the same" is remembered), public.admin_queue (match, full other_event,
--       other_sources, kind 'dup_history'), private.autopilot_decide / autopilot_undo (drain lock first; no 23505 on the new index),
--       private.dedupe_stats (report line, no grant)
--   1.4 data blocks: G2 seed of the memory from closed `distinct` cards, G3 area backfill for listed events
--   1.5 the exact cumulative EXECUTE allowlist + the two new admin RPCs
-- Why: today two listings of one event stay two cards until a person merges them by hand, a hand merge cannot be undone, and "Not the same"
--   is forgotten. This migration adds the journal, Undo and the memory; the hourly sweep that uses them is S2 (20261203000600).
-- Guards: drain serialization (A7-1). Every path that writes events, source_events merge state or possible_duplicate/event cards (ingest drain,
--   sweep, admin_decide_card for every kind, admin_merge_events, admin_unmerge_event, autopilot_decide, autopilot_undo) takes 7311046001 BEFORE its
--   first row lock, so at most one of them holds row locks at a time and their internal row-lock order cannot deadlock against each other.
--   "Events by id -> source rows -> cards" is the order the NEW code uses inside the drain (merge_events, admin_unmerge_event, sweep); it is not
--   required of the copied card-first bodies (admin_decide_card, held-run acceptance, autopilot_undo). Paths outside the drain touch at most one
--   event row and no card (admin_set_event_status, geocode re-queue), so they cannot form a cycle. The migration itself takes the drain lock
--   before its first ALTER (A4-2).
--   The data blocks take the drain lock first and raise unless the live counts equal the S0 census (0 stacked cards, 0 closed `distinct`
--   cards, 0 stale listed areas, spec 0, 2026-12-03); a push that raises rolls back. Every new function sets search_path = '' and uses
--   fully qualified names. No grant on any private.* object; service_role gets nothing new.
-- Idempotent: add column / create index / create table if not exists, create or replace, the control row is `on conflict (id) do nothing`
--   (a re-run never resets an owner's 'off'), and each data block is a no-op on a re-run (applied twice in a transaction by the fixture).
-- Verbatim copies (the replaced bodies are the newest definitions in supabase/migrations, plus only the lines marked G-*):
--   admin_decide_card  20261020000300_queue_admin.sql:65-116      admin_queue (replaced)  20261020000300_queue_admin.sql:20-63
--   admin_merge_events 20261020000200_ingest_rpcs.sql:1013-1040 (semantics, now in private.merge_events)
--   autopilot_decide   20261201000100_autopilot.sql:73-204         autopilot_undo          20261201000100_autopilot.sql:210-253
--   grants             20261202000300_newsletter_send.sql:871-939 (+ admin_unmerge_event, admin_forget_not_duplicate)

-- A4-2 preamble: the drain lock BEFORE the first ALTER TABLE (a table lock taken first can deadlock with an ingest drain that holds the
-- drain lock and then needs review_cards). Held to commit, so every later acquisition in this migration is re-entrant. A busy drain makes
-- the push fail fast (10 s) and roll back; retry after the drain.
select set_config('lock_timeout', '10s', true);
select pg_advisory_xact_lock(7311046001);

-- 1.1 Card column + pair index (C3)
alter table public.review_cards add column if not exists match text check (char_length(match) <= 80);
-- G1 (A2): close stacked open dup cards before the index exists (S0: 0 extra)
do $$
declare c_expect_stacked int := 0;   -- S0, or the AC-S0-02 re-run value
        n int;
begin
  perform pg_advisory_xact_lock(7311046001);
  select count(*) into n from (select c.id, row_number() over (partition by least(c.event_id, c.other_event_id), greatest(c.event_id, c.other_event_id)
                                                               order by c.created_at, c.id) rn
                                 from public.review_cards c where c.kind = 'possible_duplicate' and c.status = 'open'
                                  and c.event_id is not null and c.other_event_id is not null) x where rn > 1;
  if n not in (0, c_expect_stacked) then
    raise exception 'duplicate_guard: % stacked open cards, expected 0 or %', n, c_expect_stacked using errcode = '22023';
  end if;
  update public.review_cards set status = 'closed', decision = 'stacked', decided_at = now() where id in (
    select x.id from (select c.id, row_number() over (partition by least(c.event_id, c.other_event_id), greatest(c.event_id, c.other_event_id)
                                                      order by c.created_at, c.id) rn
                        from public.review_cards c where c.kind = 'possible_duplicate' and c.status = 'open'
                         and c.event_id is not null and c.other_event_id is not null) x where x.rn > 1);
  raise notice 'duplicate_guard: stacked closed %', n;
end $$;
create unique index if not exists review_cards_open_dup_pair_idx on public.review_cards
  (least(event_id, other_event_id), greatest(event_id, other_event_id)) where status = 'open' and kind = 'possible_duplicate';

-- 1.2 Tables (C2, control): RLS enabled + forced, no policies, no grants
create table if not exists private.not_duplicates (
  event_lo uuid not null references public.events(id) on delete cascade,
  event_hi uuid not null references public.events(id) on delete cascade,
  title_lo text not null check (char_length(title_lo) between 1 and 200),   -- least of the two normalized titles at decision time
  title_hi text not null check (char_length(title_hi) between 1 and 200),   -- greatest
  venue_key uuid,                                                           -- the shared venue, or null
  scope text not null check (scope in ('pair','titles_at_venue')),
  decided_by text not null check (decided_by ~ '^(admin:[0-9a-f-]{36}|rule:[a-z_]{1,40})$'),
  decided_at timestamptz not null default now(),
  reason text check (char_length(reason) <= 200),
  primary key (event_lo, event_hi), check (event_lo < event_hi),
  check (scope = 'pair' or (venue_key is not null and title_lo <> title_hi)));
create index if not exists not_duplicates_titles_idx on private.not_duplicates (venue_key, title_lo, title_hi) where scope = 'titles_at_venue';
create table if not exists private.dedupe_control (
  id boolean primary key default true check (id),
  mode text not null default 'flag_only' check (mode in ('off','flag_only','on')),
  last_run_at timestamptz, last_result jsonb,
  changed_by text not null default 'migration' check (changed_by ~ '^(owner_chat|cc|conductor|migration)$'),
  changed_at timestamptz not null default now());
insert into private.dedupe_control (id, mode, changed_by) values (true, 'flag_only', 'migration') on conflict (id) do nothing;   -- A1-P2-A: a re-run never resets an owner's 'off'
alter table private.not_duplicates enable row level security;  alter table private.not_duplicates force row level security;
alter table private.dedupe_control enable row level security;  alter table private.dedupe_control force row level security;

-- 1.3 Functions
-- remember_not_duplicate: one row per pair; titles_at_venue when the pair shares a venue and the titles differ (and not p_pair_only), else pair.
create or replace function private.remember_not_duplicate(p_a uuid, p_b uuid, p_by text, p_reason text, p_pair_only boolean) returns text
language plpgsql set search_path = '' as $$
declare a public.events; b public.events; lo public.events; hi public.events; v_venue uuid; v_scope text;
begin
  select * into a from public.events x where x.id = p_a;
  select * into b from public.events x where x.id = p_b;
  if a.id is null or b.id is null then raise exception 'not_found' using errcode = 'P0002', detail = 'event'; end if;
  if a.id = b.id then raise exception 'invalid_input' using errcode = '22023', detail = 'events'; end if;
  if a.id < b.id then lo := a; hi := b; else lo := b; hi := a; end if;
  v_venue := case when a.venue_id is not null and a.venue_id = b.venue_id then a.venue_id end;
  v_scope := case when not coalesce(p_pair_only, false) and v_venue is not null and a.normalized_title <> b.normalized_title
                  then 'titles_at_venue' else 'pair' end;
  insert into private.not_duplicates (event_lo, event_hi, title_lo, title_hi, venue_key, scope, decided_by, decided_at, reason)
    values (lo.id, hi.id, least(a.normalized_title, b.normalized_title), greatest(a.normalized_title, b.normalized_title),
            v_venue, v_scope, p_by, now(), left(p_reason, 200))
    on conflict (event_lo, event_hi) do update
      set scope = excluded.scope, title_lo = excluded.title_lo, title_hi = excluded.title_hi, venue_key = excluded.venue_key,
          decided_by = excluded.decided_by, decided_at = now(), reason = excluded.reason;
  return v_scope;
end $$;

-- is_not_duplicate: rule 1 = the pair row; rule 2 = a titles_at_venue row for these two (different) titles at their shared venue.
create or replace function private.is_not_duplicate(p_a uuid, p_b uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from private.not_duplicates n where n.event_lo = least(p_a, p_b) and n.event_hi = greatest(p_a, p_b))
      or exists (select 1 from public.events a, public.events b, private.not_duplicates n
                  where a.id = p_a and b.id = p_b and a.venue_id is not null and a.venue_id = b.venue_id
                    and a.normalized_title <> b.normalized_title
                    and n.scope = 'titles_at_venue' and n.venue_key = a.venue_id
                    and n.title_lo = least(a.normalized_title, b.normalized_title) and n.title_hi = greatest(a.normalized_title, b.normalized_title))
$$;

-- merge_events: the one merge body (survivor = exported, else oldest). Drain lock first (re-entrant), then both events by id, then the
-- loser's source rows. Journals status, merged_into and merged_sources (the Undo record) as p_by (rule:dedupe_guard or admin:<uid>).
create or replace function private.merge_events(p_a uuid, p_b uuid, p_by text, p_match text default null) returns uuid
language plpgsql set search_path = '' as $$
declare a public.events; b public.events; v_surv public.events; v_loser public.events; v_src uuid[];
begin
  perform pg_advisory_xact_lock(7311046001);   -- re-entrant for the sweep; the admin wrapper already set lock_timeout
  if p_a is null or p_b is null or p_a = p_b then raise exception 'invalid_input' using errcode = '22023', detail = 'events'; end if;
  perform 1 from public.events x where x.id in (p_a, p_b) order by x.id for update;
  select * into a from public.events x where x.id = p_a;
  select * into b from public.events x where x.id = p_b;
  if a.id is null or b.id is null then raise exception 'not_found' using errcode = 'P0002', detail = 'event'; end if;
  if a.merged_into is not null or b.merged_into is not null then raise exception 'invalid_input' using errcode = '22023', detail = 'already_merged'; end if;
  if private.event_is_exported(a.id) and not private.event_is_exported(b.id) then v_surv := a; v_loser := b;
  elsif private.event_is_exported(b.id) and not private.event_is_exported(a.id) then v_surv := b; v_loser := a;
  elsif (a.created_at, a.id) <= (b.created_at, b.id) then v_surv := a; v_loser := b;
  else v_surv := b; v_loser := a; end if;
  v_src := array(select se.id from public.source_events se where se.cluster_id = v_loser.id order by se.id for update);
  update public.events set merged_into = v_surv.id, status = 'hidden', status_by_admin = true where id = v_loser.id;
  insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
    values (v_loser.id, 'status', to_jsonb(v_loser.status::text), to_jsonb('hidden'::text), p_by),
           (v_loser.id, 'merged_into', null, to_jsonb(v_surv.id), p_by),
           (v_loser.id, 'merged_sources', null,
            jsonb_build_object('survivor', v_surv.id, 'source_ids', to_jsonb(v_src), 'prev_status', v_loser.status::text,
                               'prev_status_by_admin', v_loser.status_by_admin, 'match', left(p_match, 80)), p_by);
  update public.source_events set cluster_id = v_surv.id, needs_cluster = true where id = any (v_src);
  update public.review_cards set status = 'closed', decision = 'merged', decided_at = now()
   where status = 'open' and kind in ('event', 'possible_duplicate') and (event_id = v_loser.id or other_event_id = v_loser.id);
  perform private.recompute_event(v_surv.id);
  return v_surv.id;
end $$;

-- admin_merge_events: same signature (create or replace drops omitted clauses, so security definer + search_path are restated).
create or replace function public.admin_merge_events(p_a uuid, p_b uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  perform set_config('lock_timeout', '5s', true);
  return private.merge_events(p_a, p_b, 'admin:' || auth.uid()::text, 'merged by hand');
exception when lock_not_available then
  raise exception 'busy' using errcode = 'P0001';
end $$;

-- unmerge_blocker: null when the merge can be undone, else the reason.
create or replace function private.unmerge_blocker(p_loser uuid) returns text
language plpgsql stable set search_path = '' as $$
declare l public.events; s public.events; j public.event_changes;
begin
  select * into l from public.events x where x.id = p_loser;
  if l.id is null or l.merged_into is null then return 'not_merged'; end if;
  select * into j from public.event_changes ec
   where ec.event_id = l.id and ec.field = 'merged_sources' and ec.new_value ->> 'survivor' = l.merged_into::text
   order by ec.at desc, ec.id desc limit 1;
  if j.id is null then return 'no_journal'; end if;
  select * into s from public.events x where x.id = l.merged_into;
  if s.id is null or s.merged_into is not null then return 'survivor_merged'; end if;
  if exists (select 1 from jsonb_array_elements_text(j.new_value -> 'source_ids') sid(x)
               left join public.source_events se on se.id = sid.x::uuid
              where se.id is null or se.cluster_id is distinct from s.id) then
    return 'sources_moved';
  end if;
  -- a staff merge's own admin: rows share the merge's timestamp and never block (A1-P2-B); sev:/rule: rows are ignored
  if exists (select 1 from public.event_changes ec where ec.event_id = l.id and ec.decided_by like 'admin:%' and ec.at > j.at) then
    return 'admin_changed';
  end if;
  return null;
end $$;

-- admin_unmerge_event: Undo. Lock order: drain lock -> events by id -> source rows.
create or replace function public.admin_unmerge_event(p_loser uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_by text; l public.events; s uuid; b text; j jsonb; v_ids uuid[]; v_prev text; v_prev_admin boolean;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_loser is null then raise exception 'invalid_input' using errcode = '22023', detail = 'event'; end if;
  v_by := 'admin:' || v_uid::text;
  perform set_config('lock_timeout', '5s', true);
  perform pg_advisory_xact_lock(7311046001);
  select x.merged_into into s from public.events x where x.id = p_loser;
  perform 1 from public.events x where x.id in (p_loser, s) order by x.id for update;
  select * into l from public.events x where x.id = p_loser;
  if l.id is null then raise exception 'not_found' using errcode = 'P0002', detail = 'event'; end if;
  if l.merged_into is distinct from s then raise exception 'stale' using errcode = 'P0001'; end if;
  b := private.unmerge_blocker(p_loser);
  if b is not null then raise exception 'not_undoable' using errcode = 'P0001', detail = b; end if;
  select ec.new_value into j from public.event_changes ec
   where ec.event_id = p_loser and ec.field = 'merged_sources' and ec.new_value ->> 'survivor' = s::text
   order by ec.at desc, ec.id desc limit 1;
  v_ids := array(select sid.x::uuid from jsonb_array_elements_text(j -> 'source_ids') sid(x));
  perform 1 from public.source_events se where se.id = any (v_ids) order by se.id for update;
  v_prev := j ->> 'prev_status'; v_prev_admin := coalesce((j ->> 'prev_status_by_admin')::boolean, false);
  update public.events set status = v_prev::public.event_status, status_by_admin = v_prev_admin, merged_into = null where id = p_loser;   -- admin bit before recompute
  update public.source_events set cluster_id = p_loser where id = any (v_ids);                                                             -- needs_cluster untouched
  insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
    values (p_loser, 'merged_into', to_jsonb(s), null, v_by),
           (p_loser, 'status', to_jsonb('hidden'::text), to_jsonb(v_prev), v_by);
  perform private.remember_not_duplicate(p_loser, s, v_by, 'undo', true);   -- pair scope: never re-merged
  perform private.recompute_event(p_loser);
  perform private.recompute_event(s);
  return s;
exception when lock_not_available then
  raise exception 'busy' using errcode = 'P0001';
end $$;

-- admin_forget_not_duplicate: Ask again. Definer, because the caller cannot delete from private.not_duplicates.
create or replace function public.admin_forget_not_duplicate(p_a uuid, p_b uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_a is null or p_b is null or p_a = p_b then raise exception 'invalid_input' using errcode = '22023', detail = 'events'; end if;
  delete from private.not_duplicates n where n.event_lo = least(p_a, p_b) and n.event_hi = greatest(p_a, p_b);
  return found;
end $$;

-- admin_event_json: the event object the queue shows (event and other_event are built by this one helper).
create or replace function private.admin_event_json(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
      'id', e.id, 'slug', e.slug, 'title', e.title, 'summary', e.summary, 'status', e.status, 'starts_at', e.starts_at,
      'ends_at', e.ends_at, 'all_day', e.all_day, 'time_known', e.time_known, 'confidence', e.confidence,
      'venue', v.name, 'address', v.address, 'town', v.town, 'area', e.area,
      'categories', (select coalesce(jsonb_agg(ec.category order by ec.category), '[]') from public.event_categories ec where ec.event_id = e.id),
      'price_kind', e.price_kind, 'age', e.age, 'organizer_url', e.organizer_url, 'ticket_url', e.ticket_url,
      'locked_fields', to_jsonb(e.locked_fields))
    from public.events e left join public.venues v on v.id = e.venue_id
   where e.id = p_id
$$;

-- admin_decide_card: VERBATIM 20261020000300_queue_admin.sql:65-116 except the lines marked G-lock and G-distinct (and the not-found pre-read).
create or replace function public.admin_decide_card(p_card uuid, p_decision text, p_reason text, p_review_seconds integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c public.review_cards; h public.held_runs; s public.sources; v_uid uuid := auth.uid(); v_secs int; v_reason text;
  v_parser text; v_r jsonb; i int; v_held_at timestamptz;
  v_kind text;   -- G-lock
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  -- G-lock (A4-1/A4-5): EVERY card kind takes the drain lock BEFORE its row lock (event approvals and held-run acceptance write events or
  -- reach the drain, so the order must be the sweep's); the whole body maps lock_not_available (drain, card, event, source rows) to busy.
  select x.kind into v_kind from public.review_cards x where x.id = p_card;   -- unlocked pre-read: the not-found check
  if v_kind is null then raise exception 'not_found' using errcode = 'P0002', detail = 'card'; end if;
  perform set_config('lock_timeout', '5s', true);   -- G-lock
  perform pg_advisory_xact_lock(7311046001);        -- G-lock
  select * into c from public.review_cards x where x.id = p_card for update;
  if not found then raise exception 'not_found' using errcode = 'P0002', detail = 'card'; end if;
  if c.status <> 'open' then raise exception 'not_pending' using errcode = 'P0001'; end if;
  v_secs := least(greatest(coalesce(p_review_seconds, 0), 0), 600);
  v_reason := left(p_reason, 200);

  if c.kind = 'event' then
    if p_decision not in ('approve', 'reject') then raise exception 'invalid_input' using errcode = '22023', detail = 'decision'; end if;
    perform private.admin_set_status(c.event_id, case p_decision when 'approve' then 'published' else 'rejected' end::public.event_status, v_reason, v_uid);
  elsif c.kind = 'possible_duplicate' then
    if p_decision not in ('merge', 'distinct') then raise exception 'invalid_input' using errcode = '22023', detail = 'decision'; end if;
    if p_decision = 'merge' then perform public.admin_merge_events(c.event_id, c.other_event_id);
    elsif c.event_id is not null and c.other_event_id is not null then   -- G-distinct: "Not the same" is remembered
      perform private.remember_not_duplicate(c.event_id, c.other_event_id, 'admin:' || v_uid::text, v_reason, false);
    end if;
  elsif c.kind = 'held_run' then
    if p_decision not in ('accept', 'discard') then raise exception 'invalid_input' using errcode = '22023', detail = 'decision'; end if;
    select * into h from public.held_runs x where x.run_id = c.held_run_id for update;
    if not found or h.status <> 'pending' then raise exception 'not_pending' using errcode = 'P0001'; end if;
    if p_decision = 'accept' then
      select * into s from public.sources x where x.id = h.source_id for update;   -- A5-3: lock FIRST, hold to commit
      select r0.finished_at into v_held_at from public.source_runs r0 where r0.id = h.run_id;
      if exists (select 1 from public.source_runs r
                  where r.source_id = h.source_id and r.id <> h.run_id and r.status in ('anomaly', 'ok')
                    and r.finished_at >= v_held_at) then
        raise exception 'stale' using errcode = 'P0001', detail = 'newer_run';
      end if;
      if not private.source_ingest_permitted(s) then
        raise exception 'source_not_permitted' using errcode = '23514';
      end if;
      select r.parser_version into v_parser from public.source_runs r where r.id = h.run_id;
      perform private.apply_items(s, h.run_id, v_parser, h.items);
      update public.held_runs set status = 'accepted', decided_by = v_uid, decided_at = now() where run_id = h.run_id;
      for i in 1 .. 20 loop
        v_r := private.cluster_and_publish(500);
        exit when (v_r ->> 'remaining')::int = 0;
      end loop;
    else
      update public.held_runs set status = 'discarded', decided_by = v_uid, decided_at = now() where run_id = h.run_id;
    end if;
  else
    if p_decision <> 'ack' then raise exception 'invalid_input' using errcode = '22023', detail = 'decision'; end if;
  end if;

  update public.review_cards set status = 'closed', decided_at = now(), review_seconds = v_secs, decision = p_decision,
      reason = v_reason, decided_by = v_uid
    where id = c.id;
exception when lock_not_available then   -- G-lock (A4-5)
  raise exception 'busy' using errcode = 'P0001';
end $$;

-- admin_queue: existing keys unchanged (replaces 20261020000300_queue_admin.sql:20-63), plus match, the full other_event
-- (private.admin_event_json, same keys as event), other_sources, and p_kind = 'dup_history' (merged-automatically + remembered rows).
create or replace function public.admin_queue(p_kind text default null, p_limit integer default 50) returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind = 'dup_history' then
    return query
    select jsonb_build_object('kind', 'auto_merged', 'at', h.at,
             'loser', jsonb_build_object('id', l.id, 'title', l.title, 'starts_at', l.starts_at, 'ends_at', l.ends_at, 'all_day', l.all_day, 'venue', v.name),
             'survivor_id', l.merged_into, 'note', h.new_value ->> 'match', 'undoable', private.unmerge_blocker(l.id) is null)
      from public.event_changes h
      join public.events l on l.id = h.event_id
      left join public.venues v on v.id = l.venue_id
     where h.field = 'merged_sources' and h.decided_by = 'rule:dedupe_guard' and h.at > now() - interval '14 days'
       and l.merged_into is not null and l.merged_into::text = h.new_value ->> 'survivor'
       and not exists (select 1 from public.event_changes h2 where h2.event_id = h.event_id and h2.field = 'merged_sources'
                          and (h2.at, h2.id) > (h.at, h.id))
     order by h.at desc, h.id desc
     limit 50;
    return query
    select jsonb_build_object('kind', 'remembered', 'event_lo', n.event_lo, 'event_hi', n.event_hi,
             'title_a', ea.title, 'title_b', eb.title,
             'venue', coalesce(vk.name, va.name), 'scope', n.scope, 'decided_at', n.decided_at)
      from private.not_duplicates n
      join public.events ea on ea.id = n.event_lo
      join public.events eb on eb.id = n.event_hi
      left join public.venues vk on vk.id = n.venue_key
      left join public.venues va on va.id = ea.venue_id
     order by n.decided_at desc, n.event_lo, n.event_hi
     limit 50;
    return;
  end if;
  return query
  select jsonb_build_object(
      'id', c.id, 'kind', c.kind, 'created_at', c.created_at, 'opened_at', c.opened_at, 'source_id', c.source_id,
      'match', c.match,
      'event', private.admin_event_json(c.event_id),
      'sources', case when e.id is null then '[]'::jsonb else
          (select coalesce(jsonb_agg(jsonb_build_object('name', s.name, 'class', s.class, 'trust', s.trust, 'source_url', se.url)
                                     order by s.priority desc, se.first_seen_at), '[]')
             from public.source_events se join public.sources s on s.id = se.source_id
            where se.cluster_id = e.id and se.source_status <> 'gone') end,
      'duplicates', case when e.id is null then '[]'::jsonb else
          (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'title', d.title, 'starts_at', d.starts_at, 'status', d.status)), '[]')
             from (select x.id, x.title, x.starts_at, x.status from public.events x
                    where x.id <> e.id and x.start_day = e.start_day and x.merged_into is null order by x.starts_at limit 5) d) end,
      'other_event', private.admin_event_json(c.other_event_id),
      'other_sources', case when o.id is null then '[]'::jsonb else
          (select coalesce(jsonb_agg(jsonb_build_object('name', s.name, 'class', s.class, 'trust', s.trust, 'source_url', se.url)
                                     order by s.priority desc, se.first_seen_at), '[]')
             from public.source_events se join public.sources s on s.id = se.source_id
            where se.cluster_id = o.id and se.source_status <> 'gone') end,
      'held_run', case when h.run_id is null then null else jsonb_build_object(
          'run_id', h.run_id, 'status', h.status, 'summary', h.summary, 'item_count', jsonb_array_length(h.items),
          'sample', (select coalesce(jsonb_agg(i #>> '{facts,title}'), '[]') from (select i from jsonb_array_elements(h.items) i limit 5) q)) end)
    from public.review_cards c
    left join public.events e on e.id = c.event_id
    left join public.events o on o.id = c.other_event_id
    left join public.held_runs h on h.run_id = c.held_run_id
   where c.status = 'open' and (coalesce(p_kind, '') in ('', 'all') or c.kind = p_kind)
   order by e.starts_at nulls last, c.created_at
   limit least(greatest(coalesce(p_limit, 50), 1), 100);
end $$;

-- autopilot_decide: VERBATIM 20261201000100_autopilot.sql:73-204 except the line marked G-lock.
create or replace function private.autopilot_decide(p_target text, p_id uuid, p_action text, p_rule text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_day date := (now() at time zone 'America/Los_Angeles')::date;
  v_res text; v_src uuid; v_prev_status text; v_prev_reason text; v_last text; v_state_ok boolean; v_dup uuid;
  v_new public.event_status; v_held_at timestamptz;
  ctl private.autopilot_control; e public.events; h public.held_runs; c public.review_cards;
begin
  perform pg_advisory_xact_lock(7311046101);   -- serializes decisions, so the caps hold under concurrency
  begin
    perform set_config('lock_timeout','5s',true); perform pg_advisory_xact_lock(7311046001);   -- G-lock: the drain lock precedes the card and event locks
    select * into ctl from private.autopilot_control x where x.id;
    if not found or not (ctl.enabled and ctl.mode = 'live') then
      v_res := 'off';
    elsif not coalesce((p_target, p_action, p_rule) in (
            ('event', 'publish', 'linked'), ('event', 'publish', 'opening'), ('event', 'publish', 'regional'),
            ('event', 'reject', 'nolink'), ('event', 'reject', 'tv'), ('event', 'reject', 'promo'), ('event', 'reject', 'closed'),
            ('event', 'hide', 'dup'), ('card', 'dismiss', 'dup'), ('held_run', 'accept', 'noop')), false) then
      v_res := 'bad_rule';
    elsif (select count(*) from private.autopilot_log l where l.day = v_day and l.result = 'ok') >= 50 then
      v_res := 'cap_day';

    elsif p_target = 'event' then
      select * into e from public.events x where x.id = p_id for update;
      if not found then
        v_res := 'not_found';
      elsif e.merged_into is not null then
        v_res := 'merged';
      else
        v_prev_status := e.status::text; v_prev_reason := e.reject_reason;
        -- the winning contributor (svc_weekly_report uncarded_pending lateral)
        select se.source_id into v_src
          from public.source_events se join public.sources s2 on s2.id = se.source_id
         where se.cluster_id = e.id and se.source_status <> 'gone'
         order by s2.priority desc, se.first_seen_at, se.id limit 1;
        select ec.decided_by into v_last from public.event_changes ec
         where ec.event_id = e.id and ec.field = 'status' order by ec.at desc, ec.id desc limit 1;
        v_state_ok := coalesce(case p_action
            when 'publish' then case when p_rule = 'regional' then e.status = 'rejected' and e.reject_reason = 'out_of_region'
                                     else e.status = 'pending' end
            when 'reject' then e.status = 'pending'
            else e.status in ('pending', 'published') end, false);
        if v_last like 'admin:%' then
          v_res := 'owner_row';
        elsif not v_state_ok then
          v_res := 'bad_state';
        elsif p_action = 'publish' and e.organizer_url is null and e.ticket_url is null then
          v_res := 'no_link';
        elsif p_action = 'publish' and coalesce(e.ends_at, e.starts_at) <= now() then
          v_res := 'past';
        elsif p_action = 'reject' and (select count(*) from private.autopilot_log l
                                        where l.day = v_day and l.result = 'ok' and l.action = 'reject' and l.source_id = v_src) >= 10 then
          v_res := 'cap_source';
        else
          if p_action = 'hide' then
            select x.id into v_dup from public.review_cards x
             where x.kind = 'possible_duplicate' and x.status = 'open' and (x.event_id = e.id or x.other_event_id = e.id)
             order by x.created_at, x.id limit 1 for update;
            if v_dup is null then v_res := 'no_dup_card'; end if;
          end if;
          if v_res is null then
            v_new := case p_action when 'publish' then 'published' when 'reject' then 'rejected' else 'hidden' end;
            if v_dup is not null then
              update public.review_cards set status = 'closed', decision = 'autopilot_dup', decided_at = now() where id = v_dup;
            end if;
            -- published_at only on publish (the R2a trigger refuses it otherwise); status_by_admin keeps recompute_event off the row
            update public.events
               set status = v_new, status_by_admin = true,
                   reject_reason = case when p_action in ('reject', 'hide') then 'autopilot_' || p_rule end,
                   moderated_by = null, moderated_at = now(),
                   published_at = case when p_action = 'publish' then coalesce(published_at, now()) else published_at end
             where id = e.id;
            insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
              values (e.id, 'status', to_jsonb(e.status::text), to_jsonb(v_new::text), 'rule:autopilot_' || p_rule);
            update public.review_cards set status = 'closed', decision = 'autopilot_' || p_rule, decided_at = now()
             where event_id = e.id and kind = 'event' and status = 'open';
            v_res := 'ok';
          end if;
        end if;
      end if;

    elsif p_target = 'held_run' then
      select * into h from public.held_runs x where x.run_id = p_id for update;
      if not found then
        v_res := 'not_found';
      else
        v_src := h.source_id; v_prev_status := h.status;
        if h.status <> 'pending' then
          v_res := 'bad_state';
        elsif not coalesce(h.summary -> 'new' = '0'::jsonb and h.summary -> 'changed' = '0'::jsonb
                           and h.summary -> 'gone_candidates' = '0'::jsonb, false) then
          v_res := 'has_effects';
        else
          select r0.finished_at into v_held_at from public.source_runs r0 where r0.id = h.run_id;
          if exists (select 1 from public.source_runs r
                      where r.source_id = h.source_id and r.id <> h.run_id and r.status in ('anomaly', 'ok')
                        and r.finished_at >= v_held_at) then
            v_res := 'stale';
          else
            -- accepted without applying anything: no apply_items, no cluster drain
            update public.held_runs set status = 'accepted', decided_at = now(), decided_by = null where run_id = h.run_id;
            update public.review_cards set status = 'closed', decision = 'autopilot_noop', decided_at = now()
             where held_run_id = h.run_id and kind = 'held_run' and status = 'open';
            v_res := 'ok';
          end if;
        end if;
      end if;

    else   -- card: dismiss an open possible_duplicate card
      select * into c from public.review_cards x where x.id = p_id for update;
      if not found then
        v_res := 'not_found';
      else
        v_src := c.source_id; v_prev_status := c.status;
        if c.kind <> 'possible_duplicate' or c.status <> 'open' then
          v_res := 'bad_state';
        else
          update public.review_cards set status = 'closed', decision = 'autopilot_dup', decided_at = now() where id = c.id;
          v_res := 'ok';
        end if;
      end if;
    end if;
  exception when others then
    v_res := 'error';
  end;
  insert into private.autopilot_log (day, target, target_id, action, rule, source_id, result, prev_status, prev_reason)
    values (v_day,
            case when p_target in ('event', 'card', 'held_run') then p_target end, p_id,
            case when p_action in ('publish', 'reject', 'hide', 'dismiss', 'accept') then p_action end,
            case when p_rule ~ '^[a-z]{1,20}$' then p_rule end,
            v_src, v_res, v_prev_status, v_prev_reason);
  return v_res;
end $$;

-- autopilot_undo: VERBATIM 20261201000100_autopilot.sql:210-253 except the lines marked G-lock and G-conflict.
create or replace function private.autopilot_undo(p_day date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare l private.autopilot_log; e public.events; v_set text; v_cand uuid; v_reverted int := 0; v_kept int := 0; v_conflicts jsonb := '[]'::jsonb;
begin
  if p_day is null then raise exception 'invalid_input' using errcode = '22023', detail = 'day'; end if;
  perform pg_advisory_xact_lock(7311046101);
  begin   -- G-lock / A4-5: the drain lock precedes the event and card locks; a lock timeout ANYWHERE below (drain, log, event, card) -> busy
  perform set_config('lock_timeout','5s',true); perform pg_advisory_xact_lock(7311046001);
  for l in
    select * from private.autopilot_log x where x.day = p_day and x.result = 'ok' and x.undone_at is null order by x.at desc, x.id desc for update
  loop
    if l.target = 'held_run' then
      v_kept := v_kept + 1;
    elsif l.target = 'card' then
      update public.review_cards c set status = 'open', decision = null, decided_at = null   -- G-conflict: not while an open card holds the pair
       where c.id = l.target_id and c.kind = 'possible_duplicate' and c.status = 'closed' and c.decision = 'autopilot_dup'
         and not exists (select 1 from public.review_cards o where o.kind = 'possible_duplicate' and o.status = 'open'
                          and least(o.event_id, o.other_event_id) = least(c.event_id, c.other_event_id)
                          and greatest(o.event_id, o.other_event_id) = greatest(c.event_id, c.other_event_id));
      if found then v_reverted := v_reverted + 1; else v_conflicts := v_conflicts || to_jsonb(l.target_id); end if;
    else
      v_set := case l.action when 'publish' then 'published' when 'reject' then 'rejected' else 'hidden' end;
      select * into e from public.events x where x.id = l.target_id for update;
      if found and e.status::text = v_set
         and not exists (select 1 from public.event_changes ec where ec.event_id = e.id and ec.field = 'status' and ec.at > l.at) then
        update public.events set status = l.prev_status::public.event_status, reject_reason = l.prev_reason, status_by_admin = false
         where id = e.id;
        insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
          values (e.id, 'status', to_jsonb(e.status::text), to_jsonb(l.prev_status), 'rule:autopilot_undo');
        update public.review_cards set status = 'open', decision = null, decided_at = null
         where id = (select c.id from public.review_cards c
                      where c.event_id = e.id and c.kind = 'event' and c.status = 'closed' and c.decision = 'autopilot_' || l.rule
                        and c.decided_at = l.at order by c.created_at desc, c.id limit 1)
           and not exists (select 1 from public.review_cards o where o.event_id = e.id and o.kind = 'event' and o.status = 'open');
        if l.action = 'hide' then
          -- A4-4: the ORIGINAL candidate (unchanged filters, ordering, limit 1) is selected first; the open-pair conflict check applies to
          -- that one card only (a conflict reopens nothing and never falls through to a different historical card)
          select c.id into v_cand from public.review_cards c
           where c.kind = 'possible_duplicate' and c.status = 'closed' and c.decision = 'autopilot_dup' and c.decided_at = l.at
             and (c.event_id = e.id or c.other_event_id = e.id)
           order by c.created_at, c.id limit 1;
          if v_cand is not null then
            update public.review_cards r set status = 'open', decision = null, decided_at = null
             where r.id = v_cand
               and not exists (select 1 from public.review_cards o where o.kind = 'possible_duplicate' and o.status = 'open'   -- G-conflict
                                and least(o.event_id, o.other_event_id) = least(r.event_id, r.other_event_id)
                                and greatest(o.event_id, o.other_event_id) = greatest(r.event_id, r.other_event_id));
            -- A7-2: report the conflict (same shape as the card branch); the event restoration and the log mark below still proceed
            if not found then v_conflicts := v_conflicts || to_jsonb(l.target_id); end if;
          end if;
        end if;
        v_reverted := v_reverted + 1;
      else
        v_conflicts := v_conflicts || to_jsonb(l.target_id);
      end if;
    end if;
    update private.autopilot_log set undone_at = now() where id = l.id;
  end loop;
  return jsonb_build_object('reverted', v_reverted, 'conflicts', v_conflicts, 'kept', v_kept);
  exception when lock_not_available then
    raise exception 'busy' using errcode = 'P0001';
  end;
end $$;

-- dedupe_stats: the report line's numbers. No grant (the mini reads it as postgres through the linked SQL).
create or replace function private.dedupe_stats(p_since timestamptz) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'merged_auto', (select count(*) from public.event_changes ec
                     where ec.field = 'merged_sources' and ec.decided_by = 'rule:dedupe_guard' and ec.at >= p_since),
    'merged', (select coalesce(jsonb_agg(m.j order by m.at desc, m.id desc), '[]'::jsonb)
                 from (select ec.at, ec.id,
                              jsonb_build_object('loser_id', l.id, 'survivor_id', s.id, 'title', s.title, 'day', l.start_day) j
                         from public.event_changes ec
                         join public.events l on l.id = ec.event_id
                         join public.events s on s.id = (ec.new_value ->> 'survivor')::uuid
                        where ec.field = 'merged_sources' and ec.decided_by = 'rule:dedupe_guard' and ec.at >= p_since
                        order by ec.at desc, ec.id desc limit 10) m),
    'waiting', (select count(*) from public.review_cards c where c.kind = 'possible_duplicate' and c.status = 'open'),
    'not_same', (select count(*) from private.not_duplicates n where n.decided_by like 'admin:%' and n.decided_at >= p_since),
    'mode', (select d.mode from private.dedupe_control d where d.id),
    'last_run_at', (select d.last_run_at from private.dedupe_control d where d.id),
    'hours_since_run', (select round((extract(epoch from now() - d.last_run_at) / 3600)::numeric, 1) from private.dedupe_control d where d.id))
$$;

-- 1.4 Data blocks (each takes the drain lock first; values from the S0 census, Spec_Duplicate_Guard 0)
-- G2 seed: closed `distinct` cards (both events exist) -> pair-scope memory rows.
do $$
declare c_expect_seed int := 0;   -- S0: 0
        n_c int;
begin
  perform pg_advisory_xact_lock(7311046001);
  select count(*) into n_c from (select distinct least(c.event_id, c.other_event_id) lo, greatest(c.event_id, c.other_event_id) hi
                                   from public.review_cards c
                                  where c.kind = 'possible_duplicate' and c.status = 'closed' and c.decision = 'distinct'
                                    and exists (select 1 from public.events e where e.id = c.event_id)
                                    and exists (select 1 from public.events e where e.id = c.other_event_id)) x;
  if n_c <> c_expect_seed then
    raise exception 'duplicate_guard: % closed distinct pairs, expected %', n_c, c_expect_seed using errcode = '22023';
  end if;
  -- A4-6: the INSERT's candidate set is exactly the census's (both ids non-null and both events exist) BEFORE least/greatest
  -- (least/greatest ignore NULL, so a card with one null id would otherwise become lo = hi and abort the migration)
  insert into private.not_duplicates (event_lo, event_hi, title_lo, title_hi, venue_key, scope, decided_by, reason)
    select x.lo, x.hi, least(ea.normalized_title, eb.normalized_title), greatest(ea.normalized_title, eb.normalized_title), null, 'pair', 'rule:dedupe_seed', 'seeded from closed distinct cards'
      from (select distinct least(c.event_id, c.other_event_id) lo, greatest(c.event_id, c.other_event_id) hi
              from public.review_cards c
             where c.kind = 'possible_duplicate' and c.status = 'closed' and c.decision = 'distinct'
               and c.event_id is not null and c.other_event_id is not null
               and exists (select 1 from public.events e where e.id = c.event_id)
               and exists (select 1 from public.events e where e.id = c.other_event_id)) x
      join public.events ea on ea.id = x.lo join public.events eb on eb.id = x.hi
    on conflict do nothing;
  if (select count(*) from private.not_duplicates where decided_by = 'rule:dedupe_seed') <> n_c then
    raise exception 'duplicate_guard: seed verify failed' using errcode = '22023';
  end if;
  raise notice 'duplicate_guard: seeded %', n_c;
end $$;

-- G3 area backfill (D7): listed events take their venue's live area (the list_events window).
do $$
declare c_expect_stale int := 0;   -- S0: 0
        n0 int; p0 int; n_upd int; n1 int; p1 int;
begin
  perform pg_advisory_xact_lock(7311046001);
  select count(*) into n0 from public.events e join public.venues v on v.id = e.venue_id
   where e.status = 'published' and e.merged_into is null and v.area is not null and v.area is distinct from e.area
     and coalesce(e.ends_at, e.starts_at + interval '3 hours') > now() - interval '1 hour'
     and e.starts_at < now() + make_interval(days => 120);
  if n0 not in (0, c_expect_stale) then
    raise exception 'duplicate_guard: % stale area rows, expected 0 or %', n0, c_expect_stale using errcode = '22023';
  end if;
  select count(*) into p0 from public.events e where e.status = 'published' and e.merged_into is null;
  update public.events e set area = v.area from public.venues v
   where v.id = e.venue_id and e.status = 'published' and e.merged_into is null and v.area is not null and v.area is distinct from e.area
     and coalesce(e.ends_at, e.starts_at + interval '3 hours') > now() - interval '1 hour'
     and e.starts_at < now() + make_interval(days => 120);
  get diagnostics n_upd = row_count;
  if n_upd <> n0 then raise exception 'duplicate_guard: updated % rows, expected %', n_upd, n0 using errcode = '22023'; end if;
  select count(*) into n1 from public.events e join public.venues v on v.id = e.venue_id
   where e.status = 'published' and e.merged_into is null and v.area is not null and v.area is distinct from e.area
     and coalesce(e.ends_at, e.starts_at + interval '3 hours') > now() - interval '1 hour'
     and e.starts_at < now() + make_interval(days => 120);
  select count(*) into p1 from public.events e where e.status = 'published' and e.merged_into is null;
  if n1 <> 0 or p1 <> p0 then raise exception 'duplicate_guard: area backfill check failed (stale % published %/%)', n1, p0, p1 using errcode = '22023'; end if;
  raise notice 'duplicate_guard: area % published %', n_upd, p1;
end $$;

-- 1.5 Grants: the cumulative block from 20261202000300_newsletter_send.sql:871-939 verbatim, plus the two new admin RPCs.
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
