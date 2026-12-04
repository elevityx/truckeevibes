-- Duplicate Guard (#170), part 1 = slice S1 (core): merge journal + Undo, Not-the-same memory, admin_queue additions, data blocks,
-- ACL, autopilot_undo conflict. Written FIRST (TDD): every check fails until migration 20261203000500_duplicate_guard_core.sql exists.
-- Part 2 (S2: sweep, cron, ingest guards) is below the marker at the end of this file (appended by the S2 test phase).
-- AC map: S1-01 T1, S1-02 T2, S1-03 T3, S1-04 T4, S1-05 T5, S1-06 T6, S1-07 T7, S1-08 T8, S1-09 T9, S1-10 scripts/dedupe-busy.dbtest.mjs.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- ---------------------------------------------------------------------------------------------------------------------
-- Helpers. ctx/v/x/q/err/errm/snap/n/eq/t/jb and mk_admin: verbatim from 13_cluster_publish.test.sql (every call into code under
-- test goes through them, so a missing object fails one assertion instead of aborting the file).
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.ctx(p_ctx text) returns void language plpgsql as $$
begin
  if p_ctx in ('admin', 'user') then
    perform set_config('request.jwt.claims', jsonb_build_object(
      'sub', case p_ctx when 'admin' then 'e1500000-0000-4000-a000-000000000001' else 'e1500000-0000-4000-a000-000000000002' end,
      'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal2',
      'amr', '[{"method":"totp","timestamp":1791564301},{"method":"password","timestamp":1791564300}]'::jsonb)::text, true);
    perform set_config('role', 'authenticated', true);
  elsif p_ctx in ('anon', 'service_role') then
    perform set_config('request.jwt.claims', jsonb_build_object('role', p_ctx)::text, true);
    perform set_config('role', p_ctx, true);
  end if;
end $$;
-- scalar expression -> text as ctx in (postgres, anon, authenticated-user, admin, service_role); error -> 'ERR:<state>|<msg>|<detail>'
create function pg_temp.v(p_ctx text, p_expr text) returns text language plpgsql as $$
declare r text; v_msg text; v_detail text;
begin
  perform pg_temp.ctx(p_ctx);
  execute 'select (' || p_expr || ')::text' into r;
  perform set_config('role', 'postgres', true);
  return coalesce(r, '<null>');
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  perform set_config('role', 'postgres', true);
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '') || '|' || coalesce(v_detail, '');
end $$;
-- statement -> 'OK' or the same ERR text
create function pg_temp.x(p_ctx text, p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  perform pg_temp.ctx(p_ctx);
  execute p_sql;
  perform set_config('role', 'postgres', true);
  return 'OK';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  perform set_config('role', 'postgres', true);
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '') || '|' || coalesce(v_detail, '');
end $$;
create function pg_temp.q(p_expr text) returns text language sql as $$ select pg_temp.v('postgres', p_expr) $$;
-- an ERR text carries this SQLSTATE / this exact message / this detail
create function pg_temp.err(p_x text, p_state text, p_msg text, p_detail text default null) returns boolean language sql as $$
  select p_x like 'ERR:' || p_state || '|' || p_msg || '|' || coalesce(p_detail, '') || case when p_detail is null then '%' else '' end
$$;
create function pg_temp.errm(p_x text, p_msg text) returns boolean language sql as $$
  select p_x like 'ERR:%|' || p_msg || '|%' $$;
-- md5 over a whole table / query (row text sorted), '-' when empty
create function pg_temp.snap(p_from text) returns text language plpgsql as $$
declare r text;
begin
  execute format('select coalesce(md5(string_agg(t::text, ''|'' order by t::text)), ''-'') from %s t', p_from) into r;
  return r;
exception when others then return 'ERR:' || sqlstate;
end $$;
create function pg_temp.n(p_from text) returns bigint language plpgsql as $$
declare r bigint;
begin
  execute 'select count(*) from ' || p_from into r;
  return r;
exception when others then return -1;
end $$;

-- assertion wrappers: the expression is evaluated through pg_temp.q, so a missing object fails this assertion only
create function pg_temp.eq(p_expr text, p_expected text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), p_expected, p_desc) $$;
create function pg_temp.t(p_expr text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), 'true', p_desc) $$;
create function pg_temp.jb(p_t text) returns jsonb language plpgsql as $$
begin return p_t::jsonb; exception when others then return null; end $$;

-- local-time helpers: an ISO UTC timestamp for "<days> from today at hh:mm Pacific (+ plus minutes)"

create function pg_temp.mk_admin() returns void language plpgsql as $$
begin
  insert into auth.users (id, aud, role, email)
    select ('e1500000-0000-4000-a000-00000000000' || n)::uuid, 'authenticated', 'authenticated', 'm1fx' || n || '@example.test'
      from generate_series(1, 2) n on conflict do nothing;
  insert into public.admins (user_id, note) values ('e1500000-0000-4000-a000-000000000001', 'm1 test') on conflict do nothing;
end $$;

-- item / apply / ev: verbatim from 47_dedupe_venue_area.test.sql:13-31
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
  -- every fixture listing is a real listing that stays on its source: a real run re-lists it, so it is never "missing".
  -- apply_items counts a missed run against every live row of the source the batch does not mention (3 misses = gone), and
  -- this helper sends one single-item batch per fixture on a shared source. Reset that counter so only the fixtures the test
  -- itself marks gone/cancelled leave the live set (the sweep and dedupe_pairs rightly ignore events with no live contributor).
  update public.source_events set missing_runs = 0 where source_id = src.id and source_status = 'live';
  perform private.cluster_and_publish(500);
end $$;
create function pg_temp.ev(p_slug text, p_key text) returns uuid language sql as $$
  select se.cluster_id from public.source_events se join public.sources s on s.id = se.source_id where s.slug = p_slug and se.external_key = p_key
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Part 1 helpers (A2-P1: every fixture row is dated from Pacific today)
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.d(p_n int) returns date language sql as $$ select (now() at time zone 'America/Los_Angeles')::date + p_n $$;
create function pg_temp.at(p_n int, p_hhmm text) returns timestamptz language sql as $$
  select (pg_temp.d(p_n) + p_hhmm::time) at time zone 'America/Los_Angeles' $$;
create function pg_temp.iso(p_n int, p_hhmm text, p_plus int default 0) returns text language sql as $$
  select to_char((pg_temp.at(p_n, p_hhmm) + make_interval(mins => p_plus)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') $$;

create temp table ids (k text primary key, id uuid);
create function pg_temp.id(p text) returns uuid language sql as $$ select id from pg_temp.ids where k = p $$;
-- names -> quoted uuid literals, in argument order
create function pg_temp.lit(p_names text[]) returns text[] language sql as $$
  select coalesce(array_agg(quote_literal(pg_temp.id(n)) || '::uuid' order by o), '{}') from unnest(p_names) with ordinality t(n, o) $$;
create function pg_temp.xs(p_ctx text, p_fmt text, variadic p_names text[]) returns text language sql as $$
  select pg_temp.x(p_ctx, format(p_fmt, variadic pg_temp.lit(p_names))) $$;
create function pg_temp.vs(p_ctx text, p_fmt text, variadic p_names text[]) returns text language sql as $$
  select pg_temp.v(p_ctx, format(p_fmt, variadic pg_temp.lit(p_names))) $$;
-- assertions: statement runs OK / expression equals / expression is true
create function pg_temp.go(p_desc text, p_ctx text, p_fmt text, variadic p_names text[]) returns text language sql as $$
  select is(pg_temp.xs(p_ctx, p_fmt, variadic p_names), 'OK', p_desc) $$;
create function pg_temp.eqs(p_expected text, p_desc text, p_fmt text, variadic p_names text[]) returns text language sql as $$
  select is(pg_temp.vs('postgres', p_fmt, variadic p_names), p_expected, p_desc) $$;
create function pg_temp.ts_(p_desc text, p_fmt text, variadic p_names text[]) returns text language sql as $$
  select is(pg_temp.vs('postgres', p_fmt, variadic p_names), 'true', p_desc) $$;

-- an event through the real ingest path. venue 1 = Alibi (Truckee), 2 = Incline Village Library (far away), 3 = no venue.
-- slug 'alibi-truckee' / 'truckee-chamber' / 'airport-holiday-block-party'. p_older back-dates created_at (survivor = the older one).
create function pg_temp.mkev(p_name text, p_slug text, p_title text, p_day int, p_hhmm text, p_venue int, p_older boolean default false)
returns void language plpgsql as $$
declare v_id uuid;
begin
  perform pg_temp.apply(p_slug, pg_temp.item(p_name || '#', p_title, pg_temp.iso(p_day, p_hhmm), pg_temp.iso(p_day, p_hhmm, 120),
    case p_venue when 1 then 'Alibi Ale Works - Truckee Public House T48' when 2 then 'Incline Village Library T48' end,
    case p_venue when 1 then '10069 Bridge St, Truckee, CA 96161' when 2 then '845 Alder Ave, Incline Village, NV 89451' end,
    case p_venue when 1 then 39.3291704 when 2 then 39.2465 end::double precision,
    case p_venue when 1 then -120.1843897 when 2 then -119.9533 end::double precision));
  v_id := pg_temp.ev(p_slug, p_name || '#');
  if p_older then update public.events set created_at = now() - interval '3 days' where id = v_id; end if;
  insert into pg_temp.ids values (p_name, v_id);
end $$;
-- an open possible_duplicate card (event = newer, other = older)
create function pg_temp.mkcard(p_name text, p_ev text, p_other text) returns void language plpgsql as $$
declare v_id uuid;
begin
  insert into public.review_cards (kind, event_id, other_event_id) values ('possible_duplicate', pg_temp.id(p_ev), pg_temp.id(p_other)) returning id into v_id;
  insert into pg_temp.ids values (p_name, v_id);
end $$;
-- two events (survivor s = older, loser l), venue 1 vs venue 2 so ingest never joins them; merged by rule through merge_events
create function pg_temp.mkpair(p_tag text, p_day int) returns void language plpgsql as $$
begin
  perform pg_temp.mkev(p_tag || 's', 'alibi-truckee', 'Dupe T48 ' || p_tag || ' Survivor Gathering', p_day, '19:00', 1, true);
  perform pg_temp.mkev(p_tag || 'l', 'truckee-chamber', 'Dupe T48 ' || p_tag || ' Loser Festival', p_day, '19:00', 2, false);
end $$;
create function pg_temp.mrg(p_tag text) returns text language sql as $$
  select pg_temp.xs('postgres', $f$select private.merge_events(%s, %s, 'rule:dedupe_guard', 't48 merge note')$f$, p_tag || 's', p_tag || 'l') $$;

select pg_temp.mk_admin();

-- ---------------------------------------------------------------------------------------------------------------------
-- (0) Objects exist (TDD: these fail first, one assertion each)
-- ---------------------------------------------------------------------------------------------------------------------
select has_table('private', 'not_duplicates', 'S1 table private.not_duplicates exists');
select has_table('private', 'dedupe_control', 'S1 table private.dedupe_control exists');
select has_column('public', 'review_cards', 'match', 'S1 column public.review_cards.match exists');
select has_index('public', 'review_cards', 'review_cards_open_dup_pair_idx', 'S1 index review_cards_open_dup_pair_idx exists');
select has_index('private', 'not_duplicates', 'not_duplicates_titles_idx', 'S1 index not_duplicates_titles_idx exists');
select has_function('private', 'merge_events', array['uuid', 'uuid', 'text', 'text'], 'S1 private.merge_events(uuid, uuid, text, text)');
select has_function('private', 'unmerge_blocker', array['uuid'], 'S1 private.unmerge_blocker(uuid)');
select has_function('private', 'remember_not_duplicate', array['uuid', 'uuid', 'text', 'text', 'boolean'], 'S1 private.remember_not_duplicate(uuid, uuid, text, text, boolean)');
select has_function('private', 'is_not_duplicate', array['uuid', 'uuid'], 'S1 private.is_not_duplicate(uuid, uuid)');
select has_function('private', 'dedupe_stats', array['timestamp with time zone'], 'S1 private.dedupe_stats(timestamptz)');
select has_function('private', 'admin_event_json', array['uuid'], 'S1 private.admin_event_json(uuid)');
select has_function('public', 'admin_unmerge_event', array['uuid'], 'S1 public.admin_unmerge_event(uuid)');
select has_function('public', 'admin_forget_not_duplicate', array['uuid', 'uuid'], 'S1 public.admin_forget_not_duplicate(uuid, uuid)');
select has_function('public', 'admin_merge_events', array['uuid', 'uuid'], 'admin_merge_events keeps its signature');

select pg_temp.t($$(select relrowsecurity and relforcerowsecurity from pg_class where oid = 'private.not_duplicates'::regclass)$$, 'AC-S1-06 private.not_duplicates has RLS enabled and forced');
select pg_temp.t($$(select relrowsecurity and relforcerowsecurity from pg_class where oid = 'private.dedupe_control'::regclass)$$, 'AC-S1-06 private.dedupe_control has RLS enabled and forced');
select pg_temp.eq($$(select string_agg(mode || '|' || changed_by, ',') from private.dedupe_control)$$, 'flag_only|migration', 'the control row is flag_only, changed_by migration (one row)');
select pg_temp.eq($$(select count(*) from private.dedupe_control)$$, '1', 'dedupe_control has exactly one row');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where ((n.nspname = 'private' and p.proname in ('merge_events', 'unmerge_blocker', 'remember_not_duplicate', 'is_not_duplicate', 'dedupe_stats', 'admin_event_json'))
       or (n.nspname = 'public' and p.proname in ('admin_unmerge_event', 'admin_forget_not_duplicate', 'admin_merge_events')))
     and 'search_path=""' = any (p.proconfig))$$, '9', 'every new function (and the admin_merge_events replacement) sets search_path = ''''');
select pg_temp.eq($$(select string_agg(p.proname, ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('admin_unmerge_event', 'admin_forget_not_duplicate', 'admin_merge_events') and p.prosecdef)$$,
  'admin_forget_not_duplicate,admin_merge_events,admin_unmerge_event', 'the two new admin RPCs and admin_merge_events are security definer');
-- lock order (spec 3): the drain lock comes before the first row lock in every path that writes events or dup cards
select pg_temp.t($$(select strpos(d, '7311046001') > 0 and strpos(d, '7311046001') < strpos(lower(d), 'for update') from (select pg_get_functiondef('private.merge_events(uuid,uuid,text,text)'::regprocedure) d) x)$$, 'lock order: private.merge_events takes 7311046001 before its first FOR UPDATE');
select pg_temp.t($$(select strpos(d, '7311046001') > 0 and strpos(d, '7311046001') < strpos(lower(d), 'for update') from (select pg_get_functiondef('public.admin_unmerge_event(uuid)'::regprocedure) d) x)$$, 'lock order: public.admin_unmerge_event takes 7311046001 before its first FOR UPDATE');
select pg_temp.t($$(select strpos(d, '7311046001') > 0 and strpos(d, '7311046001') < strpos(lower(d), 'for update') from (select pg_get_functiondef('public.admin_decide_card(uuid,text,text,integer)'::regprocedure) d) x)$$, 'lock order: public.admin_decide_card takes 7311046001 before its first FOR UPDATE (G-lock)');
-- A7-1: the public wrapper takes no row lock of its own (no FOR UPDATE) and hands straight to private.merge_events, whose own position check is above
select pg_temp.t($$(select strpos(lower(d), 'for update') = 0 and strpos(d, 'private.merge_events(') > 0 from (select pg_get_functiondef('public.admin_merge_events(uuid,uuid)'::regprocedure) d) x)$$, 'lock order: public.admin_merge_events takes no row lock itself and delegates to private.merge_events (A7-1)');
select pg_temp.t($$(select strpos(d, '7311046001') > 0 and strpos(d, '7311046001') < strpos(lower(d), 'for update') from (select pg_get_functiondef('private.autopilot_decide(text,uuid,text,text)'::regprocedure) d) x)$$, 'lock order: private.autopilot_decide takes 7311046001 before its first FOR UPDATE');
select pg_temp.t($$(select strpos(d, '7311046001') > 0 and strpos(d, '7311046001') < strpos(lower(d), 'for update') from (select pg_get_functiondef('private.autopilot_undo(date)'::regprocedure) d) x)$$, 'lock order: private.autopilot_undo takes 7311046001 before its first FOR UPDATE');
-- the match column is capped at 80 characters
select pg_temp.eq($$(select split_part(pg_temp.x('postgres', $y$insert into public.review_cards (kind, match) values ('possible_duplicate', repeat('m', 81))$y$), '|', 1))$$,
  'ERR:23514', 'review_cards.match longer than 80 characters is refused (check)');

-- ---------------------------------------------------------------------------------------------------------------------
-- T8 data blocks (run first: the seed block counts every closed `distinct` card, later tests create more)
-- Each block is the migration's `do $$` body pasted into a function whose c_expect_* is a parameter (spec 1.1 / 1.4).
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.g1(p_expect int) returns void language plpgsql as $G1$
declare c_expect_stacked int := p_expect;   -- S0, or the AC-S0-02 re-run value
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
end $G1$;
create function pg_temp.g2(p_expect int) returns void language plpgsql as $G2$
declare c_expect_seed int := p_expect;   -- S0: 0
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
end $G2$;
create function pg_temp.g3(p_expect int) returns void language plpgsql as $G3$
declare c_expect_stale int := p_expect;   -- S0: 0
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
end $G3$;

-- G2 seed: one closed `distinct` card -> one `pair` row; wrong expectation raises; re-run adds 0
select pg_temp.mkev('sd1', 'alibi-truckee', 'Seed Show T48 Alpha', 12, '19:00', 1);
select pg_temp.mkev('sd2', 'alibi-truckee', 'Seed Lecture T48 Omega', 12, '21:30', 1);
select pg_temp.eqs('published', 'T8 setup: a seed event is published (listed)', $$(select status::text from public.events where id = %s)$$, 'sd1');
select pg_temp.go('T8 setup: a closed distinct card exists for the pair', 'postgres',
  $$insert into public.review_cards (kind, event_id, other_event_id, status, decision, decided_at) values ('possible_duplicate', %s, %s, 'closed', 'distinct', now())$$, 'sd2', 'sd1');
select is(pg_temp.x('postgres', 'select pg_temp.g2(0)') like 'ERR:22023|%', true, 'AC-S1-08 G2 raises when the candidate count differs from c_expect_seed (1 <> 0)');
select pg_temp.eq($$(select count(*) from private.not_duplicates)$$, '0', 'AC-S1-08 G2: the failed run wrote nothing');
select is(pg_temp.x('postgres', 'select pg_temp.g2(1)'), 'OK', 'AC-S1-08 G2 seed runs (c_expect_seed = 1)');
select pg_temp.eqs('pair|rule:dedupe_seed|1', 'AC-S1-08 G2 inserted one pair-scope seed row',
  $$(select string_agg(scope || '|' || decided_by || '|' || (event_lo = least(%s, %s) and event_hi = greatest(%s, %s))::int, ',') from private.not_duplicates)$$, 'sd1', 'sd2', 'sd1', 'sd2');
select is(pg_temp.x('postgres', 'select pg_temp.g2(1)'), 'OK', 'AC-S1-08 G2 re-run passes');
select pg_temp.eq($$(select count(*) from private.not_duplicates where decided_by = 'rule:dedupe_seed')$$, '1', 'AC-S1-08 G2 re-run adds no row (seeded rows = candidates)');
-- A4-6: closed `distinct` cards with one or both event ids null are not candidates: seed 0 rows, never lo = hi, the block passes
select pg_temp.go('T8 setup: closed distinct cards with only event_id, only other_event_id, and neither id', 'postgres',
  $$insert into public.review_cards (kind, event_id, other_event_id, status, decision, decided_at)
    values ('possible_duplicate', %s, null, 'closed', 'distinct', now()),
           ('possible_duplicate', null, %s, 'closed', 'distinct', now()),
           ('possible_duplicate', null, null, 'closed', 'distinct', now())$$, 'sd1', 'sd2');
select is(pg_temp.x('postgres', 'select pg_temp.g2(1)'), 'OK', 'AC-S1-08 G2 with null-id distinct cards: census still 1, the INSERT does not hit lo = hi (A4-6)');
select pg_temp.eq($$(select count(*) from private.not_duplicates where decided_by = 'rule:dedupe_seed')$$, '1', 'AC-S1-08 G2: the null-id cards seeded no row');
select is(pg_temp.x('postgres', 'select pg_temp.g2(0)') like 'ERR:22023|%', true, 'AC-S1-08 G2 still raises on a wrong expectation with null-id cards present');
select is(pg_temp.x('postgres', $$delete from public.review_cards where kind = 'possible_duplicate' and decision = 'distinct' and (event_id is null or other_event_id is null)$$), 'OK', 'T8 setup: remove the null-id distinct cards');
-- both ids null, nothing else: a fresh expectation of 1 still holds and a both-null-only table seeds nothing
select is(pg_temp.x('postgres', $$insert into public.review_cards (kind, event_id, other_event_id, status, decision, decided_at) values ('possible_duplicate', null, null, 'closed', 'distinct', now())$$), 'OK', 'T8 setup: a both-null distinct card alone');
select is(pg_temp.x('postgres', 'select pg_temp.g2(1)'), 'OK', 'AC-S1-08 G2 with a both-null distinct card: passes');
select is(pg_temp.x('postgres', $$delete from public.review_cards where kind = 'possible_duplicate' and decision = 'distinct' and event_id is null and other_event_id is null$$), 'OK', 'T8 setup: remove it');

-- G1 stacked close: two open cards on one pair (index dropped in-test) -> 1 closed `stacked`, index back
select pg_temp.mkev('st1', 'alibi-truckee', 'Stack Show T48 Alpha', 13, '19:00', 1);
select pg_temp.mkev('st2', 'alibi-truckee', 'Stack Lecture T48 Omega', 13, '21:30', 1);
select is(pg_temp.x('postgres', $$drop index public.review_cards_open_dup_pair_idx$$), 'OK', 'T8 setup: drop the pair index');
select pg_temp.go('T8 setup: two open cards on one pair (reverse order too)', 'postgres',
  $$insert into public.review_cards (kind, event_id, other_event_id, created_at) values ('possible_duplicate', %s, %s, now() - interval '2 hours'), ('possible_duplicate', %s, %s, now() - interval '1 hour')$$, 'st2', 'st1', 'st1', 'st2');
select is(pg_temp.x('postgres', 'select pg_temp.g1(0)') like 'ERR:22023|%', true, 'AC-S1-08 G1 raises when stacked count differs from c_expect_stacked (1 <> 0)');
select is(pg_temp.x('postgres', 'select pg_temp.g1(1)'), 'OK', 'AC-S1-08 G1 stacked close runs (c_expect_stacked = 1)');
select pg_temp.eqs('1|1', 'AC-S1-08 G1: one card closed `stacked`, the older one stays open',
  $$(select count(*) filter (where status = 'closed' and decision = 'stacked') || '|' || count(*) filter (where status = 'open')
       from public.review_cards where kind = 'possible_duplicate' and least(event_id, other_event_id) = least(%s, %s) and greatest(event_id, other_event_id) = greatest(%s, %s))$$, 'st1', 'st2', 'st1', 'st2');
select pg_temp.eqs('true', 'AC-S1-08 G1: the older card is the one kept open',
  $$(select (select created_at from public.review_cards where kind = 'possible_duplicate' and status = 'open' and event_id in (%s, %s)) = (select min(created_at) from public.review_cards where kind = 'possible_duplicate' and event_id in (%s, %s)))$$, 'st1', 'st2', 'st1', 'st2');
select is(pg_temp.x('postgres', 'select pg_temp.g1(1)'), 'OK', 'AC-S1-08 G1 re-run passes (nothing left to close)');
select pg_temp.eqs('1', 'AC-S1-08 G1 re-run closes nothing more',
  $$(select count(*) from public.review_cards where kind = 'possible_duplicate' and decision = 'stacked' and event_id in (%s, %s))$$, 'st1', 'st2');
select is(pg_temp.x('postgres', $$create unique index if not exists review_cards_open_dup_pair_idx on public.review_cards
     (least(event_id, other_event_id), greatest(event_id, other_event_id)) where status = 'open' and kind = 'possible_duplicate'$$), 'OK', 'T8: the migration index statement recreates the index');
select has_index('public', 'review_cards', 'review_cards_open_dup_pair_idx', 'AC-S1-08 the unique open-pair index is back');

-- G3 area backfill: a stale listed event is fixed, an ended event is untouched, re-run changes 0
select pg_temp.mkev('ar1', 'alibi-truckee', 'Area Show T48 Alpha', 14, '19:00', 1);
select pg_temp.mkev('ar2', 'alibi-truckee', 'Area Past T48 Omega', 15, '19:00', 1);
select pg_temp.go('T8 setup: ar1 has a stale cached area; ar2 (ended) too', 'postgres',
  $$update public.events set area = 'incline_crystal_bay' where id in (%s, %s)$$, 'ar1', 'ar2');
select pg_temp.go('T8 setup: ar2 ended 5 days ago', 'postgres',
  $$update public.events set starts_at = now() - interval '5 days', ends_at = now() - interval '5 days' + interval '2 hours', start_day = pg_temp.d(-5) where id = %s$$, 'ar2');
select pg_temp.eq($$(select count(*) from public.events e join public.venues v on v.id = e.venue_id
   where e.status = 'published' and e.merged_into is null and v.area is not null and v.area is distinct from e.area
     and coalesce(e.ends_at, e.starts_at + interval '3 hours') > now() - interval '1 hour' and e.starts_at < now() + make_interval(days => 120))$$,
  '1', 'T8 setup: exactly one stale listed row (the ended one is outside the window)');
select is(pg_temp.x('postgres', 'select pg_temp.g3(0)') like 'ERR:22023|%', true, 'AC-S1-08 G3 raises when the stale count differs from c_expect_stale (1 <> 0)');
select is(pg_temp.x('postgres', 'select pg_temp.g3(1)'), 'OK', 'AC-S1-08 G3 area backfill runs (c_expect_stale = 1)');
select pg_temp.eqs('truckee|incline_crystal_bay', 'AC-S1-08 G3: the listed event takes the venue area, the ended event is untouched',
  $$(select (select area from public.events where id = %s) || '|' || (select area from public.events where id = %s))$$, 'ar1', 'ar2');
select is(pg_temp.x('postgres', 'select pg_temp.g3(1)'), 'OK', 'AC-S1-08 G3 re-run passes (count 0)');
select pg_temp.eqs('truckee', 'AC-S1-08 G3 re-run changes nothing', $$(select area from public.events where id = %s)$$, 'ar1');

-- ---------------------------------------------------------------------------------------------------------------------
-- T1 merge journal (AC-S1-01)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.mkpair('t1', 20);
select pg_temp.eqs('published|published', 'T1 setup: both events are published', $$(select (select status::text from public.events where id = %s) || '|' || (select status::text from public.events where id = %s))$$, 't1s', 't1l');
select pg_temp.mkcard('t1c', 't1l', 't1s');
create temp table t1_src as select jsonb_agg(se.id order by se.id) as ids from public.source_events se where se.cluster_id = pg_temp.id('t1l');
select is(pg_temp.mrg('t1'), 'OK', 'AC-S1-01 private.merge_events(a, b, rule:dedupe_guard, note) runs');
select pg_temp.eqs('hidden|true|true', 'AC-S1-01 the loser is hidden, admin-held, merged into the survivor',
  $$(select status::text || '|' || status_by_admin || '|' || (merged_into = %s) from public.events where id = %s)$$, 't1s', 't1l');
select pg_temp.eqs('3', 'AC-S1-01 three journal rows for the loser, all rule:dedupe_guard',
  $$(select count(*) from public.event_changes where event_id = %s and decided_by = 'rule:dedupe_guard')$$, 't1l');
select pg_temp.eqs('status,merged_into,merged_sources', 'AC-S1-01 the rows are status, merged_into, merged_sources',
  $$(select string_agg(field, ',' order by id) from public.event_changes where event_id = %s and decided_by = 'rule:dedupe_guard')$$, 't1l');
select pg_temp.eqs('true', 'AC-S1-01 merged_sources carries survivor, source_ids, prev_status, prev_status_by_admin, match',
  $$(select (new_value->>'survivor') = %s::text and new_value->'prev_status' = '"published"'::jsonb and new_value->'prev_status_by_admin' = 'false'::jsonb
          and new_value->>'match' = 't48 merge note' and new_value->'source_ids' = (select ids from t1_src)
       from public.event_changes where event_id = %s and field = 'merged_sources')$$, 't1s', 't1l');
select pg_temp.eqs('0|merged', 'AC-S1-01 open cards on the loser are closed `merged`',
  $$(select (select count(*) from public.review_cards where status = 'open' and (event_id = %s or other_event_id = %s)) || '|' || (select decision from public.review_cards where id = %s))$$, 't1l', 't1l', 't1c');
select pg_temp.eqs('0', 'AC-S1-01 the loser has no source rows left (all journaled sources moved to the survivor)',
  $$(select count(*) from public.source_events where cluster_id = %s)$$, 't1l');
select pg_temp.eqs('true', 'AC-S1-01 the journaled source rows now belong to the survivor',
  $$(select (select jsonb_agg(id order by id) from public.source_events where id in (select jsonb_array_elements_text(ids)::uuid from t1_src)) = (select ids from t1_src)
         and not exists (select 1 from public.source_events where id in (select jsonb_array_elements_text(ids)::uuid from t1_src) and cluster_id <> %s))$$, 't1s');
-- the long note is cut to 80 characters in the journal (spec 1.3: left(p_match, 80))
select pg_temp.mkpair('t1b', 21);
select pg_temp.go('AC-S1-01 a 200-character note does not abort the merge', 'postgres',
  $$select private.merge_events(%s, %s, 'rule:dedupe_guard', repeat('n', 200))$$, 't1bs', 't1bl');
select pg_temp.eqs('80', 'AC-S1-01 the journaled match is cut to 80 characters',
  $$(select char_length(new_value->>'match') from public.event_changes where event_id = %s and field = 'merged_sources')$$, 't1bl');
-- admin_merge_events keeps its signature and survivor rule, and now journals through merge_events
select pg_temp.mkpair('t1a', 22);
select pg_temp.go('AC-S1-01 admin_merge_events(loser, survivor) runs as admin', 'admin', $$select public.admin_merge_events(%s, %s)$$, 't1al', 't1as');
select pg_temp.eqs('true', 'AC-S1-01 admin_merge_events(loser, survivor) returns the survivor (older) id and merges',
  $$(select (select merged_into from public.events where id = %s) = %s)$$, 't1al', 't1as');
select pg_temp.eqs('3', 'AC-S1-01 admin_merge_events journals 3 rows, decided_by admin:<uid>',
  $$(select count(*) from public.event_changes where event_id = %s and decided_by = 'admin:e1500000-0000-4000-a000-000000000001')$$, 't1al');
select pg_temp.eqs('merged by hand', 'AC-S1-01 admin_merge_events journals the note `merged by hand`',
  $$(select new_value->>'match' from public.event_changes where event_id = %s and field = 'merged_sources')$$, 't1al');
select is(pg_temp.v('user', format('public.admin_merge_events(%L, %L)', pg_temp.id('t1s'), pg_temp.id('t1l'))), 'ERR:42501|forbidden|', 'AC-S1-01 admin_merge_events as a non-admin -> 42501 forbidden');

-- ---------------------------------------------------------------------------------------------------------------------
-- T2 undo round-trip (AC-S1-02)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.mkpair('t2', 23);
create temp table t2_pre as select (select slug from public.events where id = pg_temp.id('t2s')) as s_slug, (select slug from public.events where id = pg_temp.id('t2l')) as l_slug,
  (select jsonb_agg(id order by id) from public.source_events where cluster_id = pg_temp.id('t2l')) as l_src,
  (select jsonb_agg(id order by id) from public.source_events where cluster_id = pg_temp.id('t2s')) as s_src;
select is(pg_temp.mrg('t2'), 'OK', 'T2 setup: the pair is merged by the guard');
select pg_temp.go('T2 setup: survivor recomputed and the cluster run executed (as the drain would)', 'postgres',
  $$select private.recompute_event(%s), private.cluster_and_publish(500)$$, 't2s');
select pg_temp.go('Undo of t2l runs as admin', 'admin', $$select public.admin_unmerge_event(%s)$$, 't2l');
select pg_temp.eqs('published|false|<null>', 'AC-S1-02 Undo restores status published, admin bit false, merged_into null',
  $$(select status::text || '|' || status_by_admin || '|' || coalesce(merged_into::text, '<null>') from public.events where id = %s)$$, 't2l');
select pg_temp.eqs('true', 'AC-S1-02 Undo re-points exactly the journaled sources back to the loser',
  $$(select (select jsonb_agg(id order by id) from public.source_events where cluster_id = %s) = (select l_src from t2_pre))$$, 't2l');
select pg_temp.eqs('true', 'AC-S1-02 the survivor keeps exactly its own sources',
  $$(select (select jsonb_agg(id order by id) from public.source_events where cluster_id = %s) = (select s_src from t2_pre))$$, 't2s');
select pg_temp.eqs('true', 'AC-S1-02 both slugs are unchanged',
  $$(select (select slug from public.events where id = %s) = (select s_slug from t2_pre) and (select slug from public.events where id = %s) = (select l_slug from t2_pre))$$, 't2s', 't2l');
select pg_temp.eqs('pair|true', 'AC-S1-02 a pair memory row exists (never re-merged by the guard)',
  $$(select scope || '|' || (event_lo = least(%s, %s) and event_hi = greatest(%s, %s) and decided_by like 'admin:%%') from private.not_duplicates where event_lo = least(%s, %s) and event_hi = greatest(%s, %s))$$,
  't2s', 't2l', 't2s', 't2l', 't2s', 't2l', 't2s', 't2l');
select pg_temp.eqs('true', 'AC-S1-02 is_not_duplicate is true for the undone pair', $$private.is_not_duplicate(%s, %s)$$, 't2s', 't2l');
select pg_temp.eqs('published', 'AC-S1-02 the survivor is still published after Undo', $$(select status::text from public.events where id = %s)$$, 't2s');
select pg_temp.eqs('2', 'AC-S1-02 Undo journals merged_into and status as admin:<uid>',
  $$(select count(*) from public.event_changes where event_id = %s and decided_by = 'admin:e1500000-0000-4000-a000-000000000001')$$, 't2l');
-- a loser that was admin-hidden before the merge stays hidden with the admin bit
select pg_temp.mkpair('t2h', 24);
select pg_temp.go('T2 setup: the loser is hidden by a person before the merge', 'postgres',
  $$update public.events set status = 'hidden', status_by_admin = true where id = %s$$, 't2hl');
select is(pg_temp.mrg('t2h'), 'OK', 'T2 setup: the admin-hidden loser is merged');
select pg_temp.go('Undo of t2hl runs as admin', 'admin', $$select public.admin_unmerge_event(%s)$$, 't2hl');
select pg_temp.eqs('hidden|true|<null>', 'AC-S1-02 an admin-hidden loser is restored hidden with the admin bit',
  $$(select status::text || '|' || status_by_admin || '|' || coalesce(merged_into::text, '<null>') from public.events where id = %s)$$, 't2hl');
-- Undo returns the survivor id
select pg_temp.mkpair('t2r', 25);
select is(pg_temp.mrg('t2r'), 'OK', 'T2 setup: pair merged');
select is(pg_temp.vs('admin', $$public.admin_unmerge_event(%s)$$, 't2rl'), pg_temp.id('t2rs')::text, 'AC-S1-02 admin_unmerge_event returns the survivor id');

-- ---------------------------------------------------------------------------------------------------------------------
-- T3 refusals (AC-S1-03): not_undoable + detail
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.eqs('not_merged', 'AC-S1-03 unmerge_blocker of an unmerged event is not_merged', $$private.unmerge_blocker(%s)$$, 't1s');
select pg_temp.ts_('AC-S1-03 unmerge_blocker is null for a clean guard merge (t1)', $$private.unmerge_blocker(%s) is null$$, 't1l');
-- no_journal: a repair-style merge (rule:dedupe_repair rows, no merged_sources)
select pg_temp.mkpair('t3n', 26);
select pg_temp.go('T3 setup: a repair-style merge without the journal row', 'postgres',
  $$update public.events set merged_into = %s, status = 'hidden', status_by_admin = true where id = %s$$, 't3ns', 't3nl');
select pg_temp.eqs('no_journal', 'AC-S1-03 no_journal: unmerge_blocker', $$private.unmerge_blocker(%s)$$, 't3nl');
select ok(pg_temp.err(pg_temp.vs('admin', $$public.admin_unmerge_event(%s)$$, 't3nl'), 'P0001', 'not_undoable', 'no_journal'), 'AC-S1-03 no_journal: not_undoable with detail no_journal');
-- survivor_merged: s2 merged into s1 after l2 was merged into s2
select pg_temp.mkev('t3sm0', 'alibi-truckee', 'Moonlight Bingo Hour T48', 27, '21:30', 1, true);
select pg_temp.go('T3 setup: the root is older than the survivor', 'postgres', $$update public.events set created_at = now() - interval '5 days' where id = %s$$, 't3sm0');
select pg_temp.mkpair('t3sm', 27);
select is(pg_temp.mrg('t3sm'), 'OK', 'T3 setup: l merged into s');
select pg_temp.go('T3 setup: s merged into the older root', 'postgres', $$select private.merge_events(%s, %s, 'rule:dedupe_guard', 'root')$$, 't3sm0', 't3sms');
select pg_temp.eqs('survivor_merged', 'AC-S1-03 survivor_merged: unmerge_blocker', $$private.unmerge_blocker(%s)$$, 't3sml');
select ok(pg_temp.err(pg_temp.vs('admin', $$public.admin_unmerge_event(%s)$$, 't3sml'), 'P0001', 'not_undoable', 'survivor_merged'), 'AC-S1-03 survivor_merged: not_undoable with detail');
-- sources_moved
select pg_temp.mkpair('t3m', 28);
select pg_temp.mkev('t3m3', 'alibi-truckee', 'Dupe T48 t3m Third Wheel Jam', 28, '21:30', 1);
select is(pg_temp.mrg('t3m'), 'OK', 'T3 setup: pair merged');
select pg_temp.go('T3 setup: one journaled source is moved to a third event', 'postgres',
  $$update public.source_events set cluster_id = %s where id = (select (new_value->'source_ids'->>0)::uuid from public.event_changes where event_id = %s and field = 'merged_sources')$$, 't3m3', 't3ml');
select pg_temp.eqs('sources_moved', 'AC-S1-03 sources_moved: unmerge_blocker', $$private.unmerge_blocker(%s)$$, 't3ml');
select ok(pg_temp.err(pg_temp.vs('admin', $$public.admin_unmerge_event(%s)$$, 't3ml'), 'P0001', 'not_undoable', 'sources_moved'), 'AC-S1-03 sources_moved: not_undoable with detail');
select pg_temp.eqs('hidden', 'AC-S1-03 a refused Undo leaves the loser merged and hidden', $$(select status::text from public.events where id = %s)$$, 't3ml');
-- sources_moved, NULL cluster (A4-3): a journaled source whose cluster_id is now null no longer belongs to the survivor
select pg_temp.mkpair('t3z', 36);
select is(pg_temp.mrg('t3z'), 'OK', 'T3 setup: pair merged');
select pg_temp.go('T3 setup: one journaled source has its cluster_id cleared to NULL', 'postgres',
  $$update public.source_events set cluster_id = null where id = (select (new_value->'source_ids'->>0)::uuid from public.event_changes where event_id = %s and field = 'merged_sources')$$, 't3zl');
select pg_temp.eqs('sources_moved', 'AC-S1-03 a NULL cluster_id is sources_moved: unmerge_blocker (A4-3)', $$private.unmerge_blocker(%s)$$, 't3zl');
select ok(pg_temp.err(pg_temp.vs('admin', $$public.admin_unmerge_event(%s)$$, 't3zl'), 'P0001', 'not_undoable', 'sources_moved'), 'AC-S1-03 NULL cluster_id: not_undoable with detail sources_moved');
select pg_temp.eqs('hidden|1|0', 'AC-S1-03 the refused Undo changed nothing: loser still hidden and merged, the source still unassigned',
  $$(select e.status::text || '|' || (e.merged_into is not null)::int || '|' || (select count(*) from public.source_events se where se.cluster_id = e.id) from public.events e where e.id = %s)$$, 't3zl');
select pg_temp.eqs('0', 'AC-S1-03 the refused Undo wrote no event_changes row (no merged_into reversal)',
  $$(select count(*) from public.event_changes where event_id = %s and field = 'merged_into' and new_value is null)$$, 't3zl');
-- admin_changed: a later admin: row (explicit at; now() is frozen in this file and `at` cannot be updated)
select pg_temp.mkpair('t3a', 29);
select is(pg_temp.mrg('t3a'), 'OK', 'T3 setup: pair merged');
select pg_temp.go('T3 setup: a person changes the loser one minute after the merge', 'postgres',
  $$insert into public.event_changes (event_id, field, old_value, new_value, decided_by, at)
    values (%s, 'summary', to_jsonb('a'::text), to_jsonb('b'::text), 'admin:e1500000-0000-4000-a000-000000000001', now() + interval '1 minute')$$, 't3al');
select pg_temp.eqs('admin_changed', 'AC-S1-03 admin_changed: unmerge_blocker', $$private.unmerge_blocker(%s)$$, 't3al');
select ok(pg_temp.err(pg_temp.vs('admin', $$public.admin_unmerge_event(%s)$$, 't3al'), 'P0001', 'not_undoable', 'admin_changed'), 'AC-S1-03 admin_changed: not_undoable with detail');
-- a later sev:/rule: row does not block
select pg_temp.mkpair('t3r', 30);
select is(pg_temp.mrg('t3r'), 'OK', 'T3 setup: pair merged');
select pg_temp.go('T3 setup: a later sev: row and a later rule: row on the loser', 'postgres',
  $$insert into public.event_changes (event_id, field, old_value, new_value, decided_by, at)
    values (%s, 'summary', to_jsonb('a'::text), to_jsonb('b'::text), 'sev:1', now() + interval '1 minute'),
           (%s, 'summary', to_jsonb('b'::text), to_jsonb('c'::text), 'rule:lifecycle', now() + interval '2 minutes')$$, 't3rl', 't3rl');
select pg_temp.ts_('AC-S1-03 later sev:/rule: rows do not block (blocker is null)', $$private.unmerge_blocker(%s) is null$$, 't3rl');
select pg_temp.go('Undo of t3rl runs as admin', 'admin', $$select public.admin_unmerge_event(%s)$$, 't3rl');
select pg_temp.eqs('published|<null>', 'AC-S1-03 ... and Undo succeeds',
  $$(select status::text || '|' || coalesce(merged_into::text, '<null>') from public.events where id = %s)$$, 't3rl');
-- a staff merge's own admin: rows (same `at`) never block
select pg_temp.mkpair('t3s', 31);
select pg_temp.go('T3 setup: a staff merge', 'admin', $$select public.admin_merge_events(%s, %s)$$, 't3ss', 't3sl');
select pg_temp.ts_('AC-S1-03 an admin merge''s own admin: rows do not block (A1-P2-B)', $$private.unmerge_blocker(%s) is null$$, 't3sl');
select pg_temp.go('Undo of t3sl runs as admin', 'admin', $$select public.admin_unmerge_event(%s)$$, 't3sl');
select pg_temp.eqs('published|<null>', 'AC-S1-03 ... and Undo of a staff merge succeeds',
  $$(select status::text || '|' || coalesce(merged_into::text, '<null>') from public.events where id = %s)$$, 't3sl');
-- not_merged through the RPC
select ok(pg_temp.err(pg_temp.vs('admin', $$public.admin_unmerge_event(%s)$$, 't3ss'), 'P0001', 'not_undoable', 'not_merged'), 'AC-S1-03 Undo of an event that is not merged: not_undoable / not_merged');

-- ---------------------------------------------------------------------------------------------------------------------
-- T4 Not the same: memory scopes (AC-S1-04), via admin_decide_card(card, 'distinct')
-- ---------------------------------------------------------------------------------------------------------------------
-- 4a: different titles at one venue -> titles_at_venue
select pg_temp.mkev('k1', 'alibi-truckee', 'Comedy Night T48', 3, '19:00', 1);
select pg_temp.mkev('k2', 'alibi-truckee', 'Quilting Circle T48', 3, '21:30', 1);
select pg_temp.mkcard('k12', 'k2', 'k1');
select pg_temp.go('AC-S1-04 Not the same (distinct) on a card with different titles at one venue', 'admin', $$select public.admin_decide_card(%s, 'distinct', 't48 reason', 5)$$, 'k12');
select pg_temp.eqs('closed|distinct', 'AC-S1-04 the card closes with decision `distinct`', $$(select status || '|' || decision from public.review_cards where id = %s)$$, 'k12');
select pg_temp.eqs('titles_at_venue|true|true|t48 reason', 'AC-S1-04 scope titles_at_venue, venue_key = the shared venue, admin:<uid>, reason kept',
  $$(select scope || '|' || (venue_key = (select venue_id from public.events where id = %s)) || '|' || (decided_by = 'admin:e1500000-0000-4000-a000-000000000001') || '|' || reason
       from private.not_duplicates where event_lo = least(%s, %s) and event_hi = greatest(%s, %s))$$, 'k1', 'k1', 'k2', 'k1', 'k2');
select pg_temp.eqs('true', 'AC-S1-04 title_lo / title_hi are the least / greatest normalized titles',
  $$(select title_lo = least(a.normalized_title, b.normalized_title) and title_hi = greatest(a.normalized_title, b.normalized_title)
       from private.not_duplicates n, public.events a, public.events b where a.id = %s and b.id = %s and n.event_lo = least(a.id, b.id) and n.event_hi = greatest(a.id, b.id))$$, 'k1', 'k2');
select pg_temp.ts_('AC-S1-04 is_not_duplicate is true for the pair, in both orders', $$private.is_not_duplicate(%s, %s) and private.is_not_duplicate(%s, %s)$$, 'k1', 'k2', 'k2', 'k1');
-- rule 2: the same two titles at that venue on another date
select pg_temp.mkev('k3', 'alibi-truckee', 'Comedy Night T48', 4, '19:00', 1);
select pg_temp.mkev('k4', 'alibi-truckee', 'Quilting Circle T48', 4, '21:30', 1);
select pg_temp.ts_('AC-S1-04 rule 2: the same two titles at that venue on another date are remembered too', $$private.is_not_duplicate(%s, %s)$$, 'k3', 'k4');
select pg_temp.mkev('k5', 'alibi-truckee', 'Comedy Night T48', 5, '19:00', 1);
select pg_temp.mkev('k6', 'truckee-chamber', 'Quilting Circle T48', 5, '21:30', 2);
select pg_temp.eqs('false', 'AC-S1-04 rule 2 needs the shared venue: the same titles at two different venues are not remembered', $$private.is_not_duplicate(%s, %s)$$, 'k5', 'k6');
-- 4b: identical titles -> pair
select pg_temp.mkev('p1', 'alibi-truckee', 'Repeat Show T48', 6, '19:00', 1);
select pg_temp.mkev('p2', 'alibi-truckee', 'Repeat Show T48', 6, '21:30', 1);
select pg_temp.mkcard('p12', 'p2', 'p1');
select pg_temp.go('AC-S1-04 Not the same on a card with identical titles', 'admin', $$select public.admin_decide_card(%s, 'distinct', null, 5)$$, 'p12');
select pg_temp.eqs('pair', 'AC-S1-04 identical titles -> scope pair',
  $$(select scope from private.not_duplicates where event_lo = least(%s, %s) and event_hi = greatest(%s, %s))$$, 'p1', 'p2', 'p1', 'p2');
select pg_temp.ts_('AC-S1-04 is_not_duplicate true for the pair', $$private.is_not_duplicate(%s, %s)$$, 'p1', 'p2');
select pg_temp.mkev('p3', 'alibi-truckee', 'Repeat Show T48', 7, '19:00', 1);
select pg_temp.mkev('p4', 'alibi-truckee', 'Repeat Show T48', 7, '21:30', 1);
select pg_temp.eqs('false', 'AC-S1-04 identical titles on another date are NOT remembered (pair scope only)', $$private.is_not_duplicate(%s, %s)$$, 'p3', 'p4');
-- 4c: one side without a venue -> pair
select pg_temp.mkev('q1', 'alibi-truckee', 'Ski Swap T48', 8, '19:00', 1);
select pg_temp.mkev('q2', 'airport-holiday-block-party', 'Gear Sale T48 Community Market Day', 8, '21:30', 3);
select pg_temp.mkcard('q12', 'q2', 'q1');
select pg_temp.go('AC-S1-04 Not the same with one side venue-less', 'admin', $$select public.admin_decide_card(%s, 'distinct', null, 5)$$, 'q12');
select pg_temp.eqs('pair|<null>', 'AC-S1-04 one side venue-less -> scope pair, venue_key null',
  $$(select scope || '|' || coalesce(venue_key::text, '<null>') from private.not_duplicates where event_lo = least(%s, %s) and event_hi = greatest(%s, %s))$$, 'q1', 'q2', 'q1', 'q2');
-- remember_not_duplicate unit checks
select pg_temp.mkev('m1', 'alibi-truckee', 'Trivia Night T48', 9, '19:00', 1);
select pg_temp.mkev('m2', 'alibi-truckee', 'Pottery Class T48', 9, '21:30', 1);
select pg_temp.eqs('pair', 'AC-S1-04 remember_not_duplicate(pair_only = true) returns scope pair even for different titles at one venue',
  $$private.remember_not_duplicate(%s, %s, 'admin:e1500000-0000-4000-a000-000000000001', 'unit', true)$$, 'm1', 'm2');
select pg_temp.eqs('titles_at_venue', 'AC-S1-04 ... and the same call with pair_only = false upgrades the row (on conflict update)',
  $$private.remember_not_duplicate(%s, %s, 'admin:e1500000-0000-4000-a000-000000000001', 'unit 2', false)$$, 'm1', 'm2');
select pg_temp.eqs('1|unit 2', 'AC-S1-04 ... one row per pair, reason updated',
  $$(select count(*) || '|' || max(reason) from private.not_duplicates where event_lo = least(%s, %s) and event_hi = greatest(%s, %s))$$, 'm1', 'm2', 'm1', 'm2');
select is(pg_temp.q($$private.remember_not_duplicate(gen_random_uuid(), gen_random_uuid(), 'admin:e1500000-0000-4000-a000-000000000001', 'x', false)$$) like 'ERR:P0002|%', true, 'AC-S1-04 remember_not_duplicate of unknown events -> P0002 not_found');

-- ---------------------------------------------------------------------------------------------------------------------
-- T5 Ask again (AC-S1-05)
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.vs('admin', $$public.admin_forget_not_duplicate(%s, %s)$$, 'p2', 'p1'), 'true', 'AC-S1-05 admin_forget_not_duplicate (reverse order) returns true');
select pg_temp.eqs('0', 'AC-S1-05 the row is gone', $$(select count(*) from private.not_duplicates where event_lo = least(%s, %s) and event_hi = greatest(%s, %s))$$, 'p1', 'p2', 'p1', 'p2');
select is(pg_temp.vs('admin', $$public.admin_forget_not_duplicate(%s, %s)$$, 'p1', 'p2'), 'false', 'AC-S1-05 a second call returns false');
select pg_temp.eqs('false', 'AC-S1-05 is_not_duplicate is false again', $$private.is_not_duplicate(%s, %s)$$, 'p1', 'p2');
select pg_temp.ts_('AC-S1-05 invalid input: equal ids -> invalid_input', $$pg_temp.errm(pg_temp.v('admin', format('public.admin_forget_not_duplicate(%%L, %%L)', %s, %s)), 'invalid_input')$$, 'p1', 'p1');
select ok(pg_temp.errm(pg_temp.v('admin', 'public.admin_forget_not_duplicate(null, gen_random_uuid())'), 'invalid_input'), 'AC-S1-05 invalid input: null id -> invalid_input');

-- ---------------------------------------------------------------------------------------------------------------------
-- T6 ACL (AC-S1-06)
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.v('user', 'public.admin_unmerge_event(gen_random_uuid())'), 'ERR:42501|forbidden|', 'AC-S1-06 admin_unmerge_event as a non-admin -> 42501 forbidden');
select is(pg_temp.v('user', 'public.admin_forget_not_duplicate(gen_random_uuid(), gen_random_uuid())'), 'ERR:42501|forbidden|', 'AC-S1-06 admin_forget_not_duplicate as a non-admin -> 42501 forbidden');
select is(pg_temp.v('user', $$public.admin_queue('dup_history', 10)$$), 'ERR:42501|forbidden|', 'AC-S1-06 admin_queue(dup_history) as a non-admin -> 42501 forbidden');
select ok(pg_temp.v('anon', 'public.admin_unmerge_event(gen_random_uuid())') like 'ERR:42501|%', 'AC-S1-06 admin_unmerge_event as anon -> 42501');
select ok(pg_temp.v('anon', 'public.admin_forget_not_duplicate(gen_random_uuid(), gen_random_uuid())') like 'ERR:42501|%', 'AC-S1-06 admin_forget_not_duplicate as anon -> 42501');
select ok(pg_temp.v('anon', $$public.admin_queue('dup_history', 10)$$) like 'ERR:42501|%', 'AC-S1-06 admin_queue(dup_history) as anon -> 42501');
select ok(pg_temp.v('user', '(select count(*) from private.not_duplicates)') like 'ERR:42501|%',
  'AC-S1-06 authenticated cannot read private.not_duplicates (42501)');
select ok(pg_temp.v('user', '(select count(*) from private.dedupe_control)') like 'ERR:42501|%', 'AC-S1-06 authenticated cannot read private.dedupe_control (42501)');
select pg_temp.t($$has_function_privilege('authenticated', 'public.admin_unmerge_event(uuid)', 'execute') and has_function_privilege('authenticated', 'public.admin_forget_not_duplicate(uuid, uuid)', 'execute')$$,
  'AC-S1-06 authenticated executes both new RPCs');
select pg_temp.eq($$(has_function_privilege('anon', 'public.admin_unmerge_event(uuid)', 'execute') or has_function_privilege('anon', 'public.admin_forget_not_duplicate(uuid, uuid)', 'execute')
   or has_function_privilege('service_role', 'public.admin_unmerge_event(uuid)', 'execute') or has_function_privilege('service_role', 'public.admin_forget_not_duplicate(uuid, uuid)', 'execute'))$$,
  'false', 'AC-S1-06 anon and service_role execute neither new RPC');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private'
   and p.proname in ('merge_events', 'unmerge_blocker', 'remember_not_duplicate', 'is_not_duplicate', 'dedupe_stats', 'admin_event_json'))$$, '6', 'AC-S1-06 setup: the six new private functions exist');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private'
   and p.proname in ('merge_events', 'unmerge_blocker', 'remember_not_duplicate', 'is_not_duplicate', 'dedupe_stats', 'admin_event_json')
   and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute')))$$,
  '0', 'AC-S1-06 no private.* function is executable by anon, authenticated or service_role');
select pg_temp.eq($$(select count(*) from pg_class c where c.oid in ('private.not_duplicates'::regclass, 'private.dedupe_control'::regclass)
   and (has_table_privilege('anon', c.oid, 'select,insert,update,delete') or has_table_privilege('authenticated', c.oid, 'select,insert,update,delete') or has_table_privilege('service_role', c.oid, 'select,insert,update,delete')))$$,
  '0', 'AC-S1-06 the new tables have no privilege for anon, authenticated or service_role');

-- ---------------------------------------------------------------------------------------------------------------------
-- T7 admin_queue (AC-S1-07)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.mkpair('t7', 32);
select pg_temp.mkcard('t7c', 't7l', 't7s');
select pg_temp.go('T7 setup: the dup card carries a match note', 'postgres', $$update public.review_cards set match = 'same title and time · one has no place' where id = %s$$, 't7c');
-- (admin_queue is queried through pg_temp.v as admin; the expression names the row as r)
create function pg_temp.qr(p_card uuid, p_expr text) returns text language sql as $$
  select pg_temp.v('admin', format($f$(select %s from public.admin_queue('possible_duplicate', 100) r where (r->>'id')::uuid = %L::uuid)$f$, p_expr, p_card)) $$;
select is(pg_temp.qr(pg_temp.id('t7c'), $$r->>'match'$$), 'same title and time · one has no place', 'AC-S1-07 a dup card row carries match');
select is(pg_temp.qr(pg_temp.id('t7c'), $$r->'other_event'->>'id'$$), pg_temp.id('t7s')::text, 'AC-S1-07 other_event is the other event (full object: id)');
select is(pg_temp.qr(pg_temp.id('t7c'), $$(select array(select jsonb_object_keys(r->'event') order by 1) = array(select jsonb_object_keys(r->'other_event') order by 1))$$), 'true',
  'AC-S1-07 other_event has the same keys as event (built by one helper)');
select is(pg_temp.qr(pg_temp.id('t7c'), $$jsonb_exists_all(r->'other_event', array['id', 'slug', 'title', 'summary', 'status', 'starts_at', 'ends_at', 'all_day', 'venue', 'address', 'town', 'area', 'categories', 'organizer_url', 'ticket_url', 'locked_fields'])$$), 'true',
  'AC-S1-07 other_event is the full event object');
select is(pg_temp.qr(pg_temp.id('t7c'), $$r->'other_event'->>'venue'$$), 'Alibi Ale Works - Truckee Public House T48', 'AC-S1-07 other_event.venue is the venue name');
select is(pg_temp.qr(pg_temp.id('t7c'), $$jsonb_typeof(r->'other_sources') || '|' || jsonb_array_length(r->'other_sources') || '|' || jsonb_exists_all(r->'other_sources'->0, array['name', 'class', 'trust', 'source_url'])$$),
  'array|1|true', 'AC-S1-07 other_sources is the other event''s sources (same shape as sources)');
select is(pg_temp.qr(pg_temp.id('t7c'), $$jsonb_exists_all(r, array['id', 'kind', 'created_at', 'opened_at', 'source_id', 'event', 'sources', 'duplicates', 'other_event', 'held_run', 'match', 'other_sources'])$$), 'true',
  'AC-S1-07 existing keys are unchanged, plus match and other_sources');
select is(pg_temp.qr(pg_temp.id('t7c'), $$jsonb_array_length(r->'sources')$$), '1', 'AC-S1-07 sources keeps its shape (the loser''s own source)');
select pg_temp.ts_('private.admin_event_json returns the event object (categories is an array)', $$jsonb_typeof(private.admin_event_json(%s)->'categories') = 'array' and private.admin_event_json(%s)->>'id' = %s::text$$, 't7s', 't7s', 't7s');
-- dup_history: the auto-merged row (undoable) and the remembered row
select pg_temp.mkpair('t7h', 33);
select is(pg_temp.mrg('t7h'), 'OK', 'T7 setup: an automatic merge to list');
create function pg_temp.hist(p_kind text, p_expr text, p_where text) returns text language sql as $$
  select pg_temp.v('admin', format($f$(select %s from public.admin_queue(%L, 100) r where %s)$f$, p_expr, p_kind, p_where)) $$;
select is(pg_temp.hist('dup_history', 'count(*)', format($$r->>'kind' = 'auto_merged' and r->>'survivor_id' = %L and r->'loser'->>'id' = %L$$, pg_temp.id('t7hs'), pg_temp.id('t7hl'))), '1',
  'AC-S1-07 dup_history lists the auto-merged row');
select is(pg_temp.hist('dup_history', $$r->>'undoable' || '|' || (r->>'note')$$, format($$r->>'kind' = 'auto_merged' and r->'loser'->>'id' = %L$$, pg_temp.id('t7hl'))), 'true|t48 merge note',
  'AC-S1-07 ... undoable true, note = the journaled match');
select is(pg_temp.hist('dup_history', $$jsonb_exists_all(r, array['kind', 'at', 'loser', 'survivor_id', 'note', 'undoable']) and jsonb_exists_all(r->'loser', array['id', 'title', 'starts_at', 'ends_at', 'all_day', 'venue'])$$,
  format($$r->>'kind' = 'auto_merged' and r->'loser'->>'id' = %L$$, pg_temp.id('t7hl'))), 'true', 'AC-S1-07 ... with the documented keys');
select is(pg_temp.hist('dup_history', 'count(*)', format($$r->>'kind' = 'auto_merged' and r->'loser'->>'id' = %L$$, pg_temp.id('t3sl'))), '0',
  'AC-S1-07 a staff merge (admin:) is not listed as auto-merged');
select is(pg_temp.hist('dup_history', 'count(*)', format($$r->>'kind' = 'auto_merged' and r->'loser'->>'id' = %L$$, pg_temp.id('t3sml'))), '1',
  'AC-S1-07 a guard merge that is no longer undoable is still listed');
select is(pg_temp.hist('dup_history', $$r->>'undoable'$$, format($$r->>'kind' = 'auto_merged' and r->'loser'->>'id' = %L$$, pg_temp.id('t3sml'))), 'false',
  'AC-S1-07 ... with undoable false (survivor_merged)');
select is(pg_temp.hist('dup_history', $$count(*)$$, format($$r->>'kind' = 'remembered' and (r->>'event_lo')::uuid = least(%L::uuid, %L::uuid) and (r->>'event_hi')::uuid = greatest(%L::uuid, %L::uuid)$$,
  pg_temp.id('k1'), pg_temp.id('k2'), pg_temp.id('k1'), pg_temp.id('k2'))), '1', 'AC-S1-07 dup_history lists the remembered row');
select is(pg_temp.hist('dup_history', $$(r->>'scope') || '|' || (r->>'venue') || '|' || (r->>'title_a' in ('Comedy Night T48', 'Quilting Circle T48') and r->>'title_b' in ('Comedy Night T48', 'Quilting Circle T48') and r->>'title_a' <> r->>'title_b')$$,
  format($$r->>'kind' = 'remembered' and (r->>'event_lo')::uuid = least(%L::uuid, %L::uuid)$$, pg_temp.id('k1'), pg_temp.id('k2'))),
  'titles_at_venue|Alibi Ale Works - Truckee Public House T48|true', 'AC-S1-07 ... with scope, venue and both current titles');
select is(pg_temp.hist('dup_history', $$jsonb_exists_all(r, array['kind', 'event_lo', 'event_hi', 'title_a', 'title_b', 'venue', 'scope', 'decided_at'])$$, $$r->>'kind' = 'remembered' limit 1$$), 'true', 'AC-S1-07 remembered rows carry the documented keys');
select is(pg_temp.hist('dup_history', $$count(*)$$, $$r->>'kind' in ('possible_duplicate', 'event', 'held_run', 'source_budget')$$), '0', 'AC-S1-07 dup_history returns history rows instead of cards');
select is(pg_temp.hist(null, $$count(*)$$, $$r->>'kind' in ('auto_merged', 'remembered')$$), '0', 'AC-S1-07 a null kind never returns history rows');
select is(pg_temp.hist('all', $$count(*)$$, $$r->>'kind' in ('auto_merged', 'remembered')$$), '0', 'AC-S1-07 kind `all` never returns history rows');
select is(pg_temp.hist('possible_duplicate', $$count(*)$$, $$r->>'kind' in ('auto_merged', 'remembered')$$), '0', 'AC-S1-07 kind possible_duplicate never returns history rows');
-- dedupe_stats (hours_since_run is null only while the control row has never run: pin that here, pg_cron may have swept already)
update private.dedupe_control set last_run_at = null, last_result = null;
select pg_temp.t($$(private.dedupe_stats(now() - interval '1 day')->>'merged_auto')::int = (select count(*) from public.event_changes where field = 'merged_sources' and decided_by = 'rule:dedupe_guard')
    and private.dedupe_stats(now() - interval '1 day')->>'mode' = 'flag_only'
    and jsonb_typeof(private.dedupe_stats(now() - interval '1 day')->'merged') = 'array'
    and (private.dedupe_stats(now() - interval '1 day')->>'waiting')::int = (select count(*) from public.review_cards where kind = 'possible_duplicate' and status = 'open')
    and (private.dedupe_stats(now() - interval '1 day')->>'not_same')::int = (select count(*) from private.not_duplicates where decided_by like 'admin:%' and decided_at >= now() - interval '1 day')
    and private.dedupe_stats(now() - interval '1 day')->>'hours_since_run' is null$$, 'private.dedupe_stats counts the guard merges since p_since and reports mode, waiting, not_same');

-- ---------------------------------------------------------------------------------------------------------------------
-- T9 autopilot_undo with an open guard card on the same pair (AC-S1-09)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.mkev('u1', 'alibi-truckee', 'Undo Show T48 Alpha', 34, '19:00', 1);
select pg_temp.mkev('u2', 'alibi-truckee', 'Undo Lecture T48 Omega', 34, '21:30', 1);
select pg_temp.go('T9 setup: a duplicate card closed by the autopilot (dismiss/dup), logged ok', 'postgres',
  $$insert into public.review_cards (id, kind, event_id, other_event_id, status, decision, decided_at) values ('b0b0b0b0-0000-4000-a000-000000000048', 'possible_duplicate', %s, %s, 'closed', 'autopilot_dup', now())$$, 'u2', 'u1');
select is(pg_temp.x('postgres', $$insert into private.autopilot_log (day, at, target, target_id, action, rule, result) values (pg_temp.d(0), now(), 'card', 'b0b0b0b0-0000-4000-a000-000000000048', 'dismiss', 'dup', 'ok')$$), 'OK', 'T9 setup: its autopilot_log row');
select pg_temp.mkcard('u12', 'u1', 'u2');
select pg_temp.eqs('1', 'T9 setup: an open guard card holds the pair (reverse order)', $$(select count(*) from public.review_cards where kind = 'possible_duplicate' and status = 'open' and event_id in (%s, %s))$$, 'u1', 'u2');
select is(pg_temp.x('postgres', 'select private.autopilot_undo(pg_temp.d(0))'), 'OK', 'AC-S1-09 autopilot_undo does not fail (no 23505) while an open guard card holds the pair');
select pg_temp.eqs('1', 'AC-S1-09 the pair still has exactly one open card', $$(select count(*) from public.review_cards where kind = 'possible_duplicate' and status = 'open' and event_id in (%s, %s))$$, 'u1', 'u2');
select pg_temp.eq($$(select status || '|' || decision from public.review_cards where id = 'b0b0b0b0-0000-4000-a000-000000000048')$$, 'closed|autopilot_dup', 'AC-S1-09 the old card stays closed (not reopened)');
select pg_temp.eq($$(select undone_at is not null from private.autopilot_log where target_id = 'b0b0b0b0-0000-4000-a000-000000000048')$$, 'true', 'AC-S1-09 the log row is marked undone');
-- the conflict is reported: re-arm the log row and run again
select is(pg_temp.x('postgres', $$update private.autopilot_log set undone_at = null where target_id = 'b0b0b0b0-0000-4000-a000-000000000048'$$), 'OK', 'T9 setup: re-arm the log row');
create temp table t9b as select pg_temp.jb(pg_temp.q($$private.autopilot_undo(pg_temp.d(0))::text$$)) as j;
select is((select j -> 'conflicts' ->> 0 from t9b), 'b0b0b0b0-0000-4000-a000-000000000048', 'AC-S1-09 the card is reported in `conflicts`');
select is((select j ->> 'reverted' from t9b), '0', 'AC-S1-09 reverted stays 0 for that card');
-- A4-4: the event-hide branch. Two matching closed cards (same decided_at as the log row); the ORIGINAL candidate (oldest) has an open
-- guard card on its pair. Undo reopens nothing and never falls through to the second card.
select pg_temp.mkev('h1', 'alibi-truckee', 'Hide Show T48 Alpha', 35, '19:00', 1);
select pg_temp.mkev('h2', 'alibi-truckee', 'Hide Lecture T48 Omega', 35, '21:30', 1);
select pg_temp.mkev('h3', 'alibi-truckee', 'Hide Jam T48 Sigma', 35, '23:00', 1);
select pg_temp.go('T9 setup: h1 was hidden by the autopilot (hide/dup), logged ok', 'postgres',
  $$update public.events set status = 'hidden', status_by_admin = true where id = %s$$, 'h1');
select pg_temp.go('T9 setup: its two closed autopilot_dup cards (h1-h2 older, h1-h3 newer), same decided_at as the log row', 'postgres',
  $$insert into public.review_cards (id, kind, event_id, other_event_id, status, decision, decided_at, created_at) values
      ('b0b0b0b0-0000-4000-a000-000000000049', 'possible_duplicate', %s, %s, 'closed', 'autopilot_dup', now(), now() - interval '2 hours'),
      ('b0b0b0b0-0000-4000-a000-00000000004a', 'possible_duplicate', %s, %s, 'closed', 'autopilot_dup', now(), now() - interval '1 hour')$$, 'h1', 'h2', 'h1', 'h3');
select is(pg_temp.x('postgres', $$insert into private.autopilot_log (day, at, target, target_id, action, rule, result, prev_status) values (pg_temp.d(0), now(), 'event', (select id from pg_temp.ids where k = 'h1'), 'hide', 'dup', 'ok', 'published')$$), 'OK', 'T9 setup: the hide log row');
select pg_temp.mkcard('h12', 'h2', 'h1');
select pg_temp.eqs('1', 'T9 setup: an open guard card holds the first candidate''s pair (h1-h2)', $$(select count(*) from public.review_cards where kind = 'possible_duplicate' and status = 'open' and event_id in (%s, %s))$$, 'h1', 'h2');
create temp table t9h as select pg_temp.jb(pg_temp.q($$private.autopilot_undo(pg_temp.d(0))::text$$)) as j;
select is((select j is not null from t9h), true, 'AC-S1-09 autopilot_undo of a hide with a conflicting original candidate does not fail');
select is((select j -> 'conflicts' from t9h), (select to_jsonb(array[id]) from pg_temp.ids where k = 'h1'), 'AC-S1-09 (A7-2) the event-hide conflict is returned in `conflicts` (the hidden event id, same shape as the card branch)');
select pg_temp.eq($$(select status || '|' || decision from public.review_cards where id = 'b0b0b0b0-0000-4000-a000-000000000049')$$, 'closed|autopilot_dup', 'AC-S1-09 the original candidate (h1-h2) stays closed');
select pg_temp.eq($$(select status || '|' || decision from public.review_cards where id = 'b0b0b0b0-0000-4000-a000-00000000004a')$$, 'closed|autopilot_dup', 'AC-S1-09 the second matching card (h1-h3) is NOT reopened (A4-4)');
select pg_temp.eqs('1', 'AC-S1-09 h1 still has exactly one open duplicate card (the guard card)', $$(select count(*) from public.review_cards where kind = 'possible_duplicate' and status = 'open' and %s in (event_id, other_event_id))$$, 'h1');
select pg_temp.eqs('published', 'AC-S1-09 the event itself is still reverted (status restored)', $$(select status::text from public.events where id = %s)$$, 'h1');
-- the unique open-pair index itself
select is(pg_temp.xs('postgres', $$insert into public.review_cards (kind, event_id, other_event_id) values ('possible_duplicate', %s, %s)$$, 'u2', 'u1') like 'ERR:23505|%', true,
  'AC-S1-08 a second open dup card on the same pair (reverse order) violates the unique index (23505)');

-- ---------------------------------------------------------------------------------------------------------------------
-- Part 2 (S2) -- the sweep, cron, ingest guards, real-pair fixtures and the B1..B12 behavior rows are appended below this marker.
-- ---------------------------------------------------------------------------------------------------------------------

-- ---------------------------------------------------------------------------------------------------------------------
-- Part 2 (S2): sweep, cron, ingest guards, real-pair fixtures, B1..B12 (migration 20261203000600_duplicate_guard_sweep.sql).
-- Written FIRST (TDD): every check below that needs a new S2 object or behavior fails until that migration exists.
-- Tests that pass on the S1 base on purpose: B12 (S1 already added the lock lines), M4/M5 "apart" setups, M11, M12, M14, the
-- control-insert re-apply (AC-S2-06), the DB-still-accepts-dup check (AC-S2-12) and the one-open-card index (AC-S2-05).
-- AC map: S2-01 R1-R3, S2-02 R4 R5 M16 M17, S2-03 M1 M4-M9, S2-04 M2 M3 M10-M15 + guard text, S2-05 B1 + index, S2-06 B2 B3 + control,
-- S2-07 B4 B10 B11, S2-08 B5, S2-09 B12 + scripts/dedupe-busy.dbtest.mjs, S2-10 B6, S2-11 cron (+ 14_queue_jobs), S2-12 DB accepts dup,
-- facts + vault tests, S2-13 prod only (not testable here).
-- Dates (A2-P1): every sweep/area row uses pg_temp.d(n) (Pacific today + n); absolute 2027 only for M14 (the test 47 re-runs).
-- ---------------------------------------------------------------------------------------------------------------------

-- all-day item: same facts as pg_temp.item with all_day true, time_known false, start_date = day, end_date = day + 1, starts_at day 08:00Z
create function pg_temp.item_ad(p_key text, p_title text, p_day date, p_venue text, p_address text,
                                p_lat double precision default null, p_lng double precision default null) returns jsonb
language sql as $$
  select jsonb_build_array(jsonb_build_object('external_key', p_key, 'facts', jsonb_build_object(
    'address', p_address, 'age', 'unknown', 'all_day', true, 'cancelled', false, 'categories', '[]'::jsonb, 'end_date', p_day + 1,
    'ends_at', null, 'lat', p_lat, 'lng', p_lng, 'price_kind', 'unknown', 'price_max', null, 'price_min', null, 'start_date', p_day,
    'starts_at', to_char(p_day, 'YYYY-MM-DD') || 'T08:00:00Z', 'ticket_url', null, 'time_known', false, 'title', p_title, 'town', null,
    'url', 'https://example.org/' || md5(p_key), 'venue_name', p_venue)))
$$;

-- venues: 1 Alibi (Truckee) | 2 Incline library (far) | 3 none | 4 bar B, 80 m north of Alibi (same area) | 5 Diamond Peak
-- | 6 / 7 the same venue name without / with coordinates (late geocode, the test 47 P1 shape)
create function pg_temp.vi(p_i int) returns jsonb language sql as $$
  select case p_i
    when 1 then jsonb_build_object('name', 'Alibi Ale Works - Truckee Public House T48', 'addr', '10069 Bridge St, Truckee, CA 96161', 'lat', 39.3291704, 'lng', -120.1843897)
    when 2 then jsonb_build_object('name', 'Incline Village Library T48', 'addr', '845 Alder Ave, Incline Village, NV 89451', 'lat', 39.2465, 'lng', -119.9533)
    when 4 then jsonb_build_object('name', 'Truckee Bar B T48', 'addr', '10100 Bridge St, Truckee, CA 96161', 'lat', 39.3298904, 'lng', -120.1843897)
    when 5 then jsonb_build_object('name', 'Diamond Peak T48', 'addr', '1210 Ski Way, Incline Village, NV 89451', 'lat', 39.251679, 'lng', -119.925873)
    when 6 then jsonb_build_object('name', 'Late Geocode Venue T48', 'addr', '10981 Truckee Way, Truckee, CA 96161')
    when 7 then jsonb_build_object('name', 'Late Geocode Venue T48', 'addr', '10981 Truckee Way, Truckee, CA 96161', 'lat', 39.3393187, 'lng', -120.1720436)
    else '{}'::jsonb end $$;

-- one copy through the real ingest path (key = name || '#'); registers ids[name] = the event the copy landed in
create function pg_temp.put(p_name text, p_slug text, p_title text, p_day int, p_hhmm text, p_venue int, p_all_day boolean default false)
returns uuid language plpgsql as $$
declare v jsonb := pg_temp.vi(p_venue); v_id uuid;
begin
  if p_all_day then
    perform pg_temp.apply(p_slug, pg_temp.item_ad(p_name || '#', p_title, pg_temp.d(p_day), v ->> 'name', v ->> 'addr',
      (v ->> 'lat')::double precision, (v ->> 'lng')::double precision));
  else
    perform pg_temp.apply(p_slug, pg_temp.item(p_name || '#', p_title, pg_temp.iso(p_day, p_hhmm), pg_temp.iso(p_day, p_hhmm, 120),
      v ->> 'name', v ->> 'addr', (v ->> 'lat')::double precision, (v ->> 'lng')::double precision));
  end if;
  v_id := pg_temp.ev(p_slug, p_name || '#');
  insert into pg_temp.ids values (p_name, v_id) on conflict (k) do update set id = excluded.id;
  return v_id;
end $$;

-- the "two events left by an older rule" state: moves one copy's source row into a NEW pending event and recomputes both.
-- The original event is back-dated 2 days so (created_at, id) order is deterministic (older = the original). A copy that is
-- already alone in its event is returned as is (nothing to split).
create function pg_temp.split(p_slug text, p_key text) returns uuid language plpgsql as $$
declare se public.source_events; v_old uuid; v_new uuid; v_area text;
begin
  select x.* into se from public.source_events x join public.sources s on s.id = x.source_id where s.slug = p_slug and x.external_key = p_key;
  v_old := se.cluster_id;
  if (select count(*) from public.source_events where cluster_id = v_old) < 2 then return v_old; end if;
  update public.events set created_at = least(created_at, now() - interval '2 days') where id = v_old;
  select v.area into v_area from public.venues v where v.id = se.venue_id;
  insert into public.events (region_id, title, summary, starts_at, ends_at, all_day, start_date, end_date, time_known, venue_id,
      area, price_kind, price_min, price_max, age, organizer_url, ticket_url, series_id, status, origin)
    values (private.region_id(), se.title, 'Details on the organizer''s site.', se.starts_at, se.ends_at, se.all_day, se.start_date,
            se.end_date, se.time_known, se.venue_id, v_area, se.price_kind, se.price_min, se.price_max, se.age, se.url,
            se.ticket_url, se.series_id, 'pending', 'ingest')
    returning id into v_new;
  update public.source_events set cluster_id = v_new where id = se.id;
  perform private.recompute_event(v_old);
  perform private.recompute_event(v_new);
  return v_new;
end $$;
create function pg_temp.sp(p_name text, p_slug text) returns uuid language plpgsql as $$
declare v_new uuid;
begin
  v_new := pg_temp.split(p_slug, p_name || '#');
  update pg_temp.ids set id = v_new where k = p_name;
  return v_new;
end $$;
-- two copies, then the second split off; the first is always the older event
create function pg_temp.mkp(p_a text, p_b text, p_title_a text, p_title_b text, p_day int, p_hhmm text default '19:00',
  p_va int default 1, p_vb int default 1, p_slug_a text default 'alibi-truckee', p_slug_b text default 'truckee-chamber', p_all_day boolean default false)
returns void language plpgsql as $$
begin
  perform pg_temp.put(p_a, p_slug_a, p_title_a, p_day, p_hhmm, p_va, p_all_day);
  perform pg_temp.put(p_b, p_slug_b, p_title_b, p_day, p_hhmm, p_vb, p_all_day);
  perform pg_temp.sp(p_b, p_slug_b);
  update public.events set created_at = least(created_at, now() - interval '2 days') where id = pg_temp.id(p_a);
end $$;

-- sweep outcome under a label (never raises); sr(label, key) reads one key (or the error text)
create temp table sres (label text primary key, res jsonb, err text);
create function pg_temp.sw(p_label text, p_args text default '') returns void language plpgsql as $$
declare t text;
begin
  t := pg_temp.q('private.dedupe_sweep(' || p_args || ')');
  if t like 'ERR:%' then insert into sres (label, err) values (p_label, t) on conflict (label) do update set err = excluded.err, res = null;
  else insert into sres (label, res) values (p_label, t::jsonb) on conflict (label) do update set res = excluded.res, err = null; end if;
exception when others then
  insert into sres (label, err) values (p_label, 'ERR:' || sqlstate || '|' || sqlerrm) on conflict (label) do update set err = excluded.err, res = null;
end $$;
create function pg_temp.sr(p_label text, p_key text) returns text language sql as $$
  select coalesce((select case when res is not null then coalesce(res ->> p_key, '<null>') else err end from sres where label = p_label), '<no result>') $$;
create function pg_temp.sri(p_label text, p_key text) returns int language sql as $$
  select coalesce((select (res ->> p_key)::int from sres where label = p_label), -1) $$;

-- state readers (every one goes through pg_temp.q, so a missing object fails one assertion)
create function pg_temp.mi(p_name text) returns text language sql as $$
  select pg_temp.q(format('(select coalesce(merged_into::text, ''-'') from public.events where id = %L)', pg_temp.id(p_name))) $$;
create function pg_temp.est(p_name text) returns text language sql as $$
  select pg_temp.q(format('(select status from public.events where id = %L)', pg_temp.id(p_name))) $$;
-- number of cards (default open) on the unordered pair
create function pg_temp.nc(p_a text, p_b text, p_status text default 'open') returns text language sql as $$
  select pg_temp.q(format($f$(select count(*) from public.review_cards where kind = 'possible_duplicate' and status = %L
     and least(event_id, other_event_id) = least(%L::uuid, %L::uuid) and greatest(event_id, other_event_id) = greatest(%L::uuid, %L::uuid))$f$,
     p_status, pg_temp.id(p_a), pg_temp.id(p_b), pg_temp.id(p_a), pg_temp.id(p_b))) $$;
-- match note of the open card on the pair
create function pg_temp.cm(p_a text, p_b text) returns text language sql as $$
  select pg_temp.q(format($f$(select string_agg(coalesce(match, '<null>'), ' / ') from public.review_cards where kind = 'possible_duplicate' and status = 'open'
     and least(event_id, other_event_id) = least(%L::uuid, %L::uuid) and greatest(event_id, other_event_id) = greatest(%L::uuid, %L::uuid))$f$,
     pg_temp.id(p_a), pg_temp.id(p_b), pg_temp.id(p_a), pg_temp.id(p_b))) $$;
-- card id (open) on the pair, as text
create function pg_temp.cid(p_a text, p_b text) returns uuid language sql as $$
  select c.id from public.review_cards c where c.kind = 'possible_duplicate' and c.status = 'open'
     and least(c.event_id, c.other_event_id) = least(pg_temp.id(p_a), pg_temp.id(p_b)) and greatest(c.event_id, c.other_event_id) = greatest(pg_temp.id(p_a), pg_temp.id(p_b)) $$;
-- guard-merge journal rows on the loser
create function pg_temp.jn(p_name text) returns text language sql as $$
  select pg_temp.q(format($f$(select count(*) from public.event_changes where event_id = %L and field = 'merged_sources' and decided_by = 'rule:dedupe_guard')$f$, pg_temp.id(p_name))) $$;
-- read-only pair list snapshot (taken before the sweep; dedupe_pairs never writes)
create temp table psnap (older uuid, newer uuid, tier text, match text);
create function pg_temp.take_pairs() returns text language plpgsql as $$
begin
  delete from psnap;
  insert into psnap select p.older, p.newer, p.tier, p.match from private.dedupe_pairs(pg_temp.d(0), pg_temp.d(60)) p;
  return 'ok';
exception when others then return 'ERR:' || sqlstate || '|' || sqlerrm;
end $$;
create function pg_temp.tier(p_a text, p_b text) returns text language sql as $$
  select coalesce((select string_agg(tier, ',') from psnap where (older, newer) in ((pg_temp.id(p_a), pg_temp.id(p_b)), (pg_temp.id(p_b), pg_temp.id(p_a)))), '-') $$;
create function pg_temp.pmatch(p_a text, p_b text) returns text language sql as $$
  select coalesce((select string_agg(match, ' / ') from psnap where (older, newer) in ((pg_temp.id(p_a), pg_temp.id(p_b)), (pg_temp.id(p_b), pg_temp.id(p_a)))), '-') $$;
-- "nothing happened": no open card, neither side merged
create function pg_temp.untouched(p_desc text, p_a text, p_b text) returns text language sql as $$
  select is(pg_temp.nc(p_a, p_b) || '|' || pg_temp.mi(p_a) || '|' || pg_temp.mi(p_b) || '|' || pg_temp.sr('main', 'mode'), '0|-|-|on', p_desc || ' (after the first sweep ran)') $$;
-- an admin decision on the pair's open card
create function pg_temp.decide(p_a text, p_b text, p_decision text) returns text language sql as $$
  select pg_temp.x('admin', format('select public.admin_decide_card(%L::uuid, %L, ''t48 s2'', 5)', pg_temp.cid(p_a, p_b), p_decision)) $$;
create function pg_temp.set_mode(p_mode text) returns text language sql as $$
  select pg_temp.x('postgres', format('update private.dedupe_control set mode = %L, changed_by = ''cc''', p_mode)) $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- (S2.0) New S2 objects exist (TDD: one assertion each, all fail first)
-- ---------------------------------------------------------------------------------------------------------------------
select has_function('private', 'dedupe_negated', array['text'], 'S2 private.dedupe_negated(text)');
select has_function('private', 'dedupe_kept', array['text'], 'S2 private.dedupe_kept(text)');
select has_function('private', 'word_count', array['text'], 'S2 private.word_count(text)');
select has_function('private', 'dedupe_pairs', array['date', 'date'], 'S2 private.dedupe_pairs(date, date)');
select has_function('private', 'dedupe_sweep', array['integer', 'integer', 'integer'], 'S2 private.dedupe_sweep(int, int, int)');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private'
    and p.proname in ('dedupe_negated', 'dedupe_kept', 'word_count') and p.provolatile = 'i' and 'search_path=""' = any (p.proconfig))$$, '3',
  'S2 the three helpers are immutable with search_path = ''''');
select pg_temp.eq($$(select p.provolatile::text || '|' || coalesce(p.prosecdef::text, '?') || '|' || ('search_path=""' = any (p.proconfig))::text
    from pg_proc p where p.oid = 'private.dedupe_pairs(date, date)'::regprocedure)$$, 's|false|true', 'S2 dedupe_pairs is stable, not security definer, search_path = ''''');
select pg_temp.eq($$(select p.prosecdef::text || '|' || (select l.lanname from pg_language l where l.oid = p.prolang) || '|' || ('search_path=""' = any (p.proconfig))::text
    from pg_proc p where p.oid = 'private.dedupe_sweep(int, int, int)'::regprocedure)$$, 'false|plpgsql|true', 'S2 dedupe_sweep is plpgsql, not security definer, search_path = ''''');
select pg_temp.t($$not has_function_privilege('anon', 'private.dedupe_sweep(int, int, int)', 'execute')
    and not has_function_privilege('authenticated', 'private.dedupe_sweep(int, int, int)', 'execute')
    and not has_function_privilege('service_role', 'private.dedupe_sweep(int, int, int)', 'execute')
    and not has_function_privilege('anon', 'private.dedupe_pairs(date, date)', 'execute')
    and not has_function_privilege('authenticated', 'private.dedupe_pairs(date, date)', 'execute')$$, 'S2 the sweep and pair list are executable by nobody on the API');
-- AC-S2-11 cron: exactly one tv-dedupe-guard, '40 * * * *', running private.dedupe_sweep(); the cron block re-applies cleanly
create temp table cron_before as select count(*)::int n from cron.job where jobname = 'tv-dedupe-guard' and schedule = '40 * * * *' and command ilike '%private.dedupe_sweep()%';
select is((select n from cron_before), 1, 'AC-S2-11 cron.job has the tv-dedupe-guard job at 40 * * * * running private.dedupe_sweep() (before any re-apply)');
select is(pg_temp.x('postgres', $$select cron.unschedule(j.jobid) from cron.job j where j.jobname = 'tv-dedupe-guard'$$), 'OK', 'AC-S2-11 the migration''s unschedule-by-jobid select runs');
select is(pg_temp.x('postgres', $$select cron.schedule('tv-dedupe-guard', '40 * * * *', $c$select private.dedupe_sweep()$c$)$$), 'OK', 'AC-S2-11 the migration''s schedule call runs');
select is((select count(*)::int from cron.job where jobname = 'tv-dedupe-guard'), 1, 'AC-S2-11 re-applying the cron block leaves exactly one job');
select is((select count(*)::int from cron.job where jobname = 'tv-dedupe-guard' and schedule = '40 * * * *' and command ilike '%private.dedupe_sweep()%') + (select n from cron_before), 2,
  'AC-S2-11 ... with the same schedule and command (and it existed before the re-apply)');

-- AC-S2-12: the database still accepts the retired dup rows (so `vibes autopilot undo` works on past rows); passes on the base
select pg_temp.t($$(select pg_get_functiondef('private.autopilot_decide(text,uuid,text,text)'::regprocedure) like '%(''event'', ''hide'', ''dup'')%'
    and pg_get_functiondef('private.autopilot_decide(text,uuid,text,text)'::regprocedure) like '%(''card'', ''dismiss'', ''dup'')%')$$,
  'AC-S2-12 autopilot_decide still accepts (event, hide, dup) and (card, dismiss, dup)');
-- B12 (A2-P2a): the drain lock precedes the first FOR UPDATE in the two autopilot paths (S1 added the lines, so this passes on the base)
select pg_temp.t($$(select strpos(d, '7311046001') > 0 and strpos(d, '7311046001') < strpos(lower(d), 'for update') from (select pg_get_functiondef('private.autopilot_decide(text,uuid,text,text)'::regprocedure) d) x)$$,
  'B12 / AC-S2-09 private.autopilot_decide: 7311046001 comes before the first FOR UPDATE');
select pg_temp.t($$(select strpos(d, '7311046001') > 0 and strpos(d, '7311046001') < strpos(lower(d), 'for update') from (select pg_get_functiondef('private.autopilot_undo(date)'::regprocedure) d) x)$$,
  'B12 / AC-S2-09 private.autopilot_undo: 7311046001 comes before the first FOR UPDATE');
-- the migration's control insert never changes an existing mode (AC-S2-06 re-apply; the statement is the S1 insert, so it passes on the base)
select is(pg_temp.set_mode('off'), 'OK', 'AC-S2-06 setup: the owner sets the mode to off');
select is(pg_temp.x('postgres', $$insert into private.dedupe_control (id, mode, changed_by) values (true, 'flag_only', 'migration') on conflict (id) do nothing$$), 'OK', 'AC-S2-06 the control insert re-runs');
select pg_temp.eq($$(select mode from private.dedupe_control)$$, 'off', 'AC-S2-06 ... and the owner''s off is still off');
select is(pg_temp.set_mode('on'), 'OK', 'S2 setup: sweep tests run in mode on unless stated');

-- ---------------------------------------------------------------------------------------------------------------------
-- (S2.1) Helper unit checks (§3: negated, STOP / kept, word count)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.eq($$private.dedupe_negated('no live music tonight')$$, 'true', 'negated: "no live music tonight"');
select pg_temp.eq($$private.dedupe_negated('cancelled oct 27 only truckee trivia tuesdays')$$, 'true', 'negated: "cancelled ..." (the real S0 case)');
select pg_temp.eq($$private.dedupe_negated('canceled show')$$, 'true', 'negated: the American spelling');
select pg_temp.eq($$private.dedupe_negated('closed for the season')$$, 'true', 'negated: closed');
select pg_temp.eq($$private.dedupe_negated('postponed until spring')$$, 'true', 'negated: postponed');
select pg_temp.eq($$private.dedupe_negated('not tonight')$$, 'true', 'negated: not');
select pg_temp.eq($$private.dedupe_negated('live music')$$, 'false', 'negated: a plain title is not');
select pg_temp.eq($$private.dedupe_negated('nothing special on november know how')$$, 'false', 'negated: whole words only (nothing, november, know)');
select pg_temp.eq($$array_to_string(array(select unnest(private.dedupe_kept('60th anniversary 60 deal day opening day')) order by 1), ',')$$, 'anniversary,deal,opening', 'kept: the Diamond Peak title (§3)');
select pg_temp.eq($$array_to_string(array(select unnest(private.dedupe_kept('official opening day dec 3')) order by 1), ',')$$, 'opening', 'kept: "official opening day dec 3" is {opening}');
select pg_temp.eq($$array_to_string(array(select unnest(private.dedupe_kept('21st 3rd 2027 ski ski t48')) order by 1), ',')$$, 'ski,t48', 'kept: distinct tokens, numbers and ordinals dropped, t48 kept');
select pg_temp.eq($$array_to_string(array(select unnest(private.dedupe_kept('the day of the event')) order by 1), ',')$$, '', 'kept: a title of only STOP words is empty');
select pg_temp.eq($$private.word_count('live music with dave')$$, '4', 'word_count: four words');
select pg_temp.eq($$private.word_count('  spaced  ')$$, '1', 'word_count: trimmed');
select pg_temp.eq($$private.word_count('')$$, '0', 'word_count: empty is 0');
select pg_temp.eq($$private.word_count(null)$$, '0', 'word_count: null is 0');

-- ---------------------------------------------------------------------------------------------------------------------
-- (S2.2) Ingest guards G1..G4 (AC-S2-04). Absolute-ish offsets: 200+ days are outside the sweep window (ingest-only rows).
-- M2 and M3 are inside the window (+15, +16) because their sweep half runs below.
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.t($$(select pg_get_functiondef('private.cluster_and_publish(integer)'::regprocedure) like '%private.dedupe_negated%')$$, 'G2 cluster_and_publish calls private.dedupe_negated');
select pg_temp.t($$(select pg_get_functiondef('private.cluster_and_publish(integer)'::regprocedure) like '%private.word_count%')$$, 'G3 cluster_and_publish calls private.word_count (containment needs >= 3 words)');
select pg_temp.t($$(select pg_get_functiondef('private.cluster_and_publish(integer)'::regprocedure) like '%on conflict do nothing%')$$, 'G4 the ingest dup card insert is on conflict do nothing');
select pg_temp.t($$(select pg_get_functiondef('private.cluster_and_publish(integer)'::regprocedure) like '%ingest · title %')$$, 'G4 the ingest dup card carries an "ingest · title <sim>" match note');
select pg_temp.t($$(select pg_get_functiondef('private.cluster_and_publish(integer)'::regprocedure) like '%admin:%')$$, 'G1 the join reads the newest status journal row (admin:%) for hidden/rejected rows');

-- M2 (ingest, window +15): "Live Music" / "No Live Music Tonight" at one venue -> two events, no card (G2)
select pg_temp.put('xm2a', 'alibi-truckee', 'Live Music', 15, '19:00', 1);
select pg_temp.put('xm2b', 'truckee-chamber', 'No Live Music Tonight', 15, '19:00', 1);
select isnt(pg_temp.id('xm2b'), pg_temp.id('xm2a'), 'M2 / AC-S2-04 a negated title never joins the plain one at ingest (G2)');
select is(pg_temp.nc('xm2a', 'xm2b'), '0', 'M2 / AC-S2-04 ... and no card either');
-- M3 (ingest, window +16): "Live Music" / "Live Music with Dave" -> two events and exactly one card (G3: containment needs >= 3 words; sim 0.55 cards)
select pg_temp.put('xm3a', 'alibi-truckee', 'Live Music', 16, '20:00', 1);
select pg_temp.put('xm3b', 'truckee-chamber', 'Live Music with Dave', 16, '20:00', 1);
select isnt(pg_temp.id('xm3b'), pg_temp.id('xm3a'), 'M3 / AC-S2-04 a 2-word title does not join by containment (G3)');
select is(pg_temp.nc('xm3a', 'xm3b'), '1', 'M3 / AC-S2-04 ... and one open card is raised for the pair');
select is(pg_temp.cm('xm3a', 'xm3b'), 'ingest · title 0.55', 'M3 / G4 the ingest card carries "ingest · title 0.55"');
-- M10: a cancelled row / an autopilot-hidden row never takes a live copy (G1, A1-P1)
select pg_temp.apply('alibi-truckee', jsonb_set(pg_temp.item('xm10a#', 'Trivia Night Special T48', pg_temp.iso(200, '19:00'), pg_temp.iso(200, '19:00', 120),
  pg_temp.vi(1) ->> 'name', pg_temp.vi(1) ->> 'addr', 39.3291704, -120.1843897), '{0,facts,cancelled}', 'true'));
insert into pg_temp.ids values ('xm10a', pg_temp.ev('alibi-truckee', 'xm10a#'));
select pg_temp.put('xm10b', 'truckee-chamber', 'Trivia Night Special T48', 200, '19:00', 1);
select isnt(pg_temp.id('xm10b'), pg_temp.id('xm10a'), 'M10 / AC-S2-04 a live copy does not join a cancelled row (G1)');
select pg_temp.put('xm10c', 'alibi-truckee', 'Open Mic Night T48', 201, '19:00', 1);
update public.events set status = 'hidden' where id = pg_temp.id('xm10c');
insert into public.event_changes (event_id, field, old_value, new_value, decided_by) values (pg_temp.id('xm10c'), 'status', '"published"', '"hidden"', 'rule:autopilot_dup');
select pg_temp.put('xm10d', 'truckee-chamber', 'Open Mic Night T48', 201, '19:00', 1);
select isnt(pg_temp.id('xm10d'), pg_temp.id('xm10c'), 'M10 / AC-S2-04 a live copy does not join an autopilot-hidden row (rule:autopilot_dup journal) (G1)');
select is(pg_temp.est('xm10c'), 'hidden', 'M10 the autopilot-hidden row stays hidden');
-- M11: a person-hidden title stays the home of its re-list; a listed neighbour in the same 30 minutes does not take it (G1 rank)
select pg_temp.put('xm11a', 'alibi-truckee', 'Live Music T48', 202, '19:00', 1);
select pg_temp.put('xm11t', 'alibi-truckee', 'Trivia Night T48', 202, '19:10', 1);
select is(pg_temp.x('admin', format($$select public.admin_set_event_status(%L::uuid, 'hidden', 't48 s2')$$, pg_temp.id('xm11a'))), 'OK', 'M11 setup: a person hides "Live Music T48"');
select pg_temp.put('xm11b', 'truckee-chamber', 'Live Music T48', 202, '19:00', 1);
select is(pg_temp.id('xm11b'), pg_temp.id('xm11a'), 'M11 / AC-S2-04 the re-list joins the person-hidden row (G1 rank beats the listed neighbour)');
select is(pg_temp.est('xm11a'), 'hidden', 'M11 ... and it stays hidden');
select is((select count(*)::int from public.events where normalized_title = 'live music t48' and start_day = pg_temp.d(202)), 1, 'M11 exactly one event with that title that day');
-- M15: a person-hidden row at bar A never takes a copy at bar B 80 m away (A1-P1)
select pg_temp.put('xm15a', 'alibi-truckee', 'Live Music T48', 203, '19:00', 1);
select is(pg_temp.x('admin', format($$select public.admin_set_event_status(%L::uuid, 'hidden', 't48 s2')$$, pg_temp.id('xm15a'))), 'OK', 'M15 setup: a person hides "Live Music T48" at bar A');
select pg_temp.put('xm15b', 'truckee-chamber', 'Live Music T48', 203, '19:00', 4);
select isnt(pg_temp.id('xm15b'), pg_temp.id('xm15a'), 'M15 / AC-S2-04 a copy at bar B (80 m) is its own event; no join across venues for a hidden row');
select is(pg_temp.est('xm15a'), 'hidden', 'M15 ... and the hidden row stays hidden');
-- M12: "Holly Jolly Strolls" / "... Dec 4 2027" (3 words) still joins (G3 boundary, real S0 case); passes on the base
select pg_temp.put('xm12a', 'alibi-truckee', 'Holly Jolly Strolls', 204, '19:00', 1);
select pg_temp.put('xm12b', 'truckee-chamber', 'Holly Jolly Strolls Dec 4 2027', 204, '19:00', 1);
select is(pg_temp.id('xm12b'), pg_temp.id('xm12a'), 'M12 / AC-S2-04 a 3-word title still joins by containment (G3 boundary)');
-- M13: "Cancelled Oct 27 Only Truckee Trivia Tuesdays" / "Truckee Trivia Tuesdays" -> two events, no card (G2, real S0 case)
select pg_temp.put('xm13a', 'alibi-truckee', 'Truckee Trivia Tuesdays', 205, '19:00', 1);
select pg_temp.put('xm13b', 'truckee-chamber', 'Cancelled Oct 27 Only Truckee Trivia Tuesdays', 205, '19:00', 1);
select isnt(pg_temp.id('xm13b'), pg_temp.id('xm13a'), 'M13 / AC-S2-04 a cancelled-notice title never joins the plain recurring title (G2)');
select is(pg_temp.nc('xm13a', 'xm13b'), '0', 'M13 ... and raises no card');

-- ---------------------------------------------------------------------------------------------------------------------
-- (S2.3) Sweep fixtures. Real pairs R1..R5 (§0 / test 47 titles), must-stay-apart M1, M4..M9, M16, M17, B10, B11, B6.
-- ---------------------------------------------------------------------------------------------------------------------
-- R1 +10 Model Railroad: Chamber twice, same venue/start/title (ingest joins them; split = the older rule's leftover)
select pg_temp.mkp('xr1a', 'xr1b', 'Model Railroad T48', 'Model Railroad T48', 10, '19:00', 1, 1, 'truckee-chamber', 'truckee-chamber');
select isnt(pg_temp.id('xr1b'), pg_temp.id('xr1a'), 'R1 setup: two events, same venue, start and title');
-- R2 +11 Wild Work Reading: Alibi venued, Chamber venue-less (ingest D2-joins them; split the Chamber copy)
select pg_temp.mkp('xr2a', 'xr2b', 'Wild Work Reading + Book Signing w/ Dr. Libby Ehlers T48', 'Wild Work Reading + Book Signing w/ Dr. Libby Ehlers T48', 11, '19:00', 1, 3, 'alibi-truckee', 'truckee-chamber');
select isnt(pg_temp.id('xr2b'), pg_temp.id('xr2a'), 'R2 setup: venued Alibi event + venue-less Chamber event');
-- R3 +12 Holiday Block Party at Nonprofit Row: Chamber venue-less first (older), curated venued second (split)
select pg_temp.mkp('xr3a', 'xr3b', 'Holiday Block Party at NonProfit Row T48', 'Holiday Block Party at Nonprofit Row T48', 12, '17:30', 3, 1, 'truckee-chamber', 'airport-holiday-block-party');
select isnt(pg_temp.id('xr3b'), pg_temp.id('xr3a'), 'R3 setup: venue-less older event + venued curated event');
-- R4 +13 The Rescue: Alibi venued, Chamber venue-less (ingest keeps apart); sim 0.61, no other similar event that day
select pg_temp.mkp('xr4a', 'xr4b', 'The Rescue - Avalanche Education Series #3', 'The Rescue - Avalanche Education Series w/ Tahoe Mountain Sports', 13, '19:00', 1, 3, 'alibi-truckee', 'truckee-chamber');
select isnt(pg_temp.id('xr4b'), pg_temp.id('xr4a'), 'R4 setup: apart (a similar but different title is not auto-joined)');
-- R5 +14 Diamond Peak, all-day (item_ad), venue "Diamond Peak T48"
select pg_temp.mkp('xr5a', 'xr5b', '60th Anniversary $60 Deal Day: Opening Day', 'Official Opening Day – Dec. 3', 14, null, 5, 5, 'diamond-peak', 'truckee-chamber', true);
select isnt(pg_temp.id('xr5b'), pg_temp.id('xr5a'), 'R5 setup: two all-day events at one venue');
-- A8-3 +47: kept {art, opening, t48} vs a superset at one venue (sim 0.29): "art" is too short to be the shared word; "opening" is
select pg_temp.mkp('xa83a', 'xa83b', 'Art Opening T48', 'Gallery Art Opening Reception Wine Tasting Local Artists T48', 47, '19:00', 1, 1);
select isnt(pg_temp.id('xa83b'), pg_temp.id('xa83a'), 'A8-3 setup: apart (the containment join is split off)');
-- M1 +20: "Live Music T48" at two venues 80 m apart, same area: ingest joins them (today's behavior), then split
select pg_temp.put('xm1a', 'alibi-truckee', 'Live Music T48', 20, '19:00', 1);
select pg_temp.put('xm1b', 'truckee-chamber', 'Live Music T48', 20, '19:00', 4);
select is(pg_temp.id('xm1b'), pg_temp.id('xm1a'), 'M1 setup / AC-S2-04: ingest joins one title at two pins 80 m apart (unchanged behavior, tests 30 and 31)');
select pg_temp.sp('xm1b', 'truckee-chamber');
update public.events set created_at = least(created_at, now() - interval '2 days') where id = pg_temp.id('xm1a');
select isnt(pg_temp.id('xm1b'), pg_temp.id('xm1a'), 'M1 setup: split into two events at two venues');
select is((select round(private.dist_m(va.lat, va.lng, vb.lat, vb.lng))::int from public.events ea join public.venues va on va.id = ea.venue_id,
           public.events eb join public.venues vb on vb.id = eb.venue_id where ea.id = pg_temp.id('xm1a') and eb.id = pg_temp.id('xm1b')), 80, 'M1 setup: the pins are 80 m apart');
-- M4 +21: two shows at one venue, 7:00 and 9:30 pm
select pg_temp.put('xm4a', 'alibi-truckee', 'Comedy Showcase T48', 21, '19:00', 1);
select pg_temp.put('xm4b', 'truckee-chamber', 'Comedy Showcase T48', 21, '21:30', 1);
select isnt(pg_temp.id('xm4b'), pg_temp.id('xm4a'), 'M4 setup: two events (150 minutes apart)');
-- M5 +22/+23: same title on different days; a TTUSD contributor
select pg_temp.put('xm5a', 'alibi-truckee', 'Trivia Night T48', 22, '19:00', 1);
select pg_temp.put('xm5b', 'truckee-chamber', 'Trivia Night T48', 23, '19:00', 1);
select pg_temp.put('xm5c', 'alibi-truckee', 'Pumpkin Patch Family Night T48', 22, '18:00', 1);
select pg_temp.put('xm5d', 'ttusd-te', 'Pumpkin Patch Family Night T48', 22, '18:00', 3);
select isnt(pg_temp.id('xm5d'), pg_temp.id('xm5c'), 'M5 setup: the TTUSD copy is its own event (the TTUSD path joins only an exact-key twin)');
select is((select count(*)::int from public.source_events se join public.sources s on s.id = se.source_id where se.cluster_id = pg_temp.id('xm5d') and s.slug like 'ttusd-%'), 1, 'M5 setup: it has a ttusd-% contributor');
-- M6 +24 / +26: Diamond "Opening Day" vs "Season Pass Pickup"; the Rental Shop sale vs the Opening Day deal title (all-day, same venue)
select pg_temp.mkp('xm6a', 'xm6b', 'Opening Day', 'Season Pass Pickup', 24, null, 5, 5, 'diamond-peak', 'truckee-chamber', true);
select pg_temp.mkp('xm6c', 'xm6d', 'Rental Shop Demo Sale: 2025-26 Demos', 'Official Opening Day: 60th Anniversary $60 Deal Day', 26, null, 5, 5, 'diamond-peak', 'truckee-chamber', true);
-- M7 +25 week 1: "Ski Lesson Kids T48" / "Ski Lesson Adults T48" (sim 0.56: ingest raises the card; the guard stamps its match)
select pg_temp.mkp('xm7a', 'xm7b', 'Ski Lesson Kids T48', 'Ski Lesson Adults T48', 25, '10:00', 1, 1);
select isnt(pg_temp.id('xm7b'), pg_temp.id('xm7a'), 'M7 setup: two lessons, two events');
-- M8 hidden (+27) / rejected (+41) / cancelled by source (+42), each with a live copy
select pg_temp.mkp('xm8a', 'xm8b', 'Quilting Circle Meetup T48', 'Quilting Circle Meetup T48', 27, '13:00', 1, 1);
update public.events set status = 'hidden' where id = pg_temp.id('xm8a');
select pg_temp.mkp('xm8c', 'xm8d', 'Pottery Wheel Workshop T48', 'Pottery Wheel Workshop T48', 41, '13:00', 1, 1);
update public.events set status = 'rejected' where id = pg_temp.id('xm8c');
select pg_temp.mkp('xm8e', 'xm8f', 'Book Club Gathering T48', 'Book Club Gathering T48', 42, '13:00', 1, 1);
update public.source_events set source_status = 'cancelled_by_source' where cluster_id = pg_temp.id('xm8e');
-- M9 +34: a venue-less copy + two venued same-title copies far apart (venued first, so D2 cannot join the venue-less one)
select pg_temp.put('xm9a', 'alibi-truckee', 'Winter Craft Fair Market T48', 34, '11:00', 1);
select pg_temp.put('xm9b', 'truckee-chamber', 'Winter Craft Fair Market T48', 34, '11:00', 2);
select pg_temp.put('xm9c', 'airport-holiday-block-party', 'Winter Craft Fair Market T48', 34, '11:00', 3);
select is((select count(distinct x)::int from unnest(array[pg_temp.id('xm9a'), pg_temp.id('xm9b'), pg_temp.id('xm9c')]) x), 3, 'M9 setup: three events (two far-apart venues + one venue-less)');
-- M16: venue-less title with two venued partners (+28) vs one partner (+29)
select pg_temp.put('xm16a', 'truckee-chamber', 'Avalanche Talk Series T48', 28, '18:00', 3);
select pg_temp.put('xm16b', 'alibi-truckee', 'Avalanche Talk Series Tahoe T48', 28, '18:00', 1);
select pg_temp.put('xm16c', 'truckee-chamber', 'Avalanche Talk Series Tahoe T48', 28, '18:00', 2);
select pg_temp.put('xm16d', 'truckee-chamber', 'Avalanche Talk Series T48', 29, '18:00', 3);
select pg_temp.put('xm16e', 'alibi-truckee', 'Avalanche Talk Series Tahoe T48', 29, '18:00', 1);
select is((select count(distinct x)::int from unnest(array[pg_temp.id('xm16a'), pg_temp.id('xm16b'), pg_temp.id('xm16c')]) x), 3, 'M16 setup (+28): three events');
select isnt(pg_temp.id('xm16d'), pg_temp.id('xm16e'), 'M16 setup (+29): two events');
-- M17 +61 (outside the 60-day window) and +60 (the last day inside it): R1-style pairs
select pg_temp.mkp('xm17a', 'xm17b', 'Pine Cone Craft Hour T48', 'Pine Cone Craft Hour T48', 61, '19:00', 1, 1, 'truckee-chamber', 'truckee-chamber');
select pg_temp.mkp('xm17c', 'xm17d', 'Pine Cone Craft Hour T48', 'Pine Cone Craft Hour T48', 60, '19:00', 1, 1, 'truckee-chamber', 'truckee-chamber');
-- B10 title lock (+35 / +36 / +37): loser locked_fields {} / {summary} / {title,summary}
select pg_temp.mkp('xb10a', 'xb10b', 'Lock Check Alpha Workshop T48', 'Lock Check Alpha Workshop T48', 35, '19:00', 1, 1, 'truckee-chamber', 'truckee-chamber');
select pg_temp.mkp('xb10c', 'xb10d', 'Lock Check Beta Workshop T48', 'Lock Check Beta Workshop T48', 36, '19:00', 1, 1, 'truckee-chamber', 'truckee-chamber');
select pg_temp.mkp('xb10e', 'xb10f', 'Lock Check Gamma Workshop T48', 'Lock Check Gamma Workshop T48', 37, '19:00', 1, 1, 'truckee-chamber', 'truckee-chamber');
update public.events set locked_fields = '{summary}' where id = pg_temp.id('xb10d');
update public.events set locked_fields = '{title,summary}' where id = pg_temp.id('xb10f');
select is((select locked_fields::text from public.events where id = pg_temp.id('xb10f')), '{title,summary}', 'B10 setup: the loser of the third pair has its title locked');
-- B11 +38: an F2 pair with two 80-character titles (kept sets {opening} and {opening, ...}); sim 0.10, not contained at ingest
select pg_temp.mkp('xb11a', 'xb11b', 'Official Opening Day of the Annual Opening on Monday in January for the Event Of',
  'Opening Weekend Lessons Rentals Lift Tickets Season Passes Cocoa Fireworks Fires', 38, '19:00', 1, 1);
select is((select char_length(title) || '|' || char_length((select title from public.events where id = pg_temp.id('xb11b'))) from public.events where id = pg_temp.id('xb11a')), '80|80', 'B11 setup: two 80-character titles');
select isnt(pg_temp.id('xb11b'), pg_temp.id('xb11a'), 'B11 setup: apart at ingest');
-- B6 +100: the test 47 P1 late-geocode shape (venue gets coordinates from another source after its event was listed)
select pg_temp.put('xb6a', 'truckee-chamber', 'Late Geocode Gala T48', 100, '19:00', 6);
select pg_temp.put('xb6b', 'alibi-truckee', 'Open Gym Late T48', 101, '18:00', 7);
select is((select area from public.events where id = pg_temp.id('xb6a')), null, 'B6 setup: the first event keeps a stale null area');
select is((select v.area from public.venues v where v.normalized_name = 'late geocode venue t48'), 'truckee', 'B6 setup: its venue now has an area');
update public.events set status = 'published', status_by_admin = false where id = pg_temp.id('xb6a') and status <> 'published';
select is(pg_temp.est('xb6a'), 'published', 'B6 setup: the event is listed (published)');
-- one open card per pair at all times (AC-S2-05), before and after
select is((select count(*)::int from (select 1 from public.review_cards where kind = 'possible_duplicate' and status = 'open'
   group by least(event_id, other_event_id), greatest(event_id, other_event_id) having count(*) > 1) x), 0, 'AC-S2-05 no pair has two open cards before the sweep');

-- ---------------------------------------------------------------------------------------------------------------------
-- (S2.4) dedupe_pairs (read only): the tier of every pair, taken BEFORE the sweep
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.take_pairs(), 'ok', 'S2 private.dedupe_pairs(today, today + 60) runs');
select is(pg_temp.tier('xr1a', 'xr1b'), 'A', 'R1 tier A (same title, venue, start; group of 2)');
select is(pg_temp.pmatch('xr1a', 'xr1b'), 'same title, place and time', 'R1 match note');
select is(pg_temp.tier('xr2a', 'xr2b'), 'A', 'R2 tier A (venue-less copy, >= 4 words)');
select is(pg_temp.pmatch('xr2a', 'xr2b'), 'same title and time · one has no place', 'R2 match note');
select is(pg_temp.tier('xr3a', 'xr3b'), 'A', 'R3 tier A (venue-less older, venued newer)');
select is(pg_temp.tier('xr4a', 'xr4b'), 'F1', 'R4 tier F1 (sim 0.61, one venue-less partner)');
select is(pg_temp.tier('xr5a', 'xr5b'), 'F2', 'R5 tier F2 (kept {opening} within the other''s, both all day, same venue)');
select is(pg_temp.tier('xa83a', 'xa83b'), 'F2', 'A8-3 tier F2 (kept {art, opening, t48} within the other''s)');
select is(pg_temp.pmatch('xa83a', 'xa83b'), 'same place · title 0.29 · shared word "opening"', 'A8-3 the note names the first sorted 4+ letter kept word ("opening"), not the first kept word ("art")');
select is(pg_temp.tier('xm1a', 'xm1b'), 'F3', 'M1 tier F3 (identical title and start, 80 m apart: never A)');
select is(pg_temp.pmatch('xm1a', 'xm1b'), 'same title and time · different venues 80 m apart', 'M1 match note');
select is(pg_temp.tier('xm2a', 'xm2b'), '-', 'M2 no pair (negated vs plain)');
select is(pg_temp.tier('xm4a', 'xm4b'), '-', 'M4 no pair (7:00 and 9:30 pm)');
select is(pg_temp.tier('xm5a', 'xm5b'), '-', 'M5 no pair (different days)');
select is(pg_temp.tier('xm5c', 'xm5d'), '-', 'M5 no pair (a TTUSD contributor is not eligible)');
select is(pg_temp.tier('xm6a', 'xm6b'), '-', 'M6 no pair ("Opening Day" / "Season Pass Pickup")');
select is(pg_temp.tier('xm6c', 'xm6d'), '-', 'M6 no pair (Rental Shop Demo Sale / Opening Day deal title)');
select is(pg_temp.tier('xm8a', 'xm8b') || pg_temp.tier('xm8c', 'xm8d') || pg_temp.tier('xm8e', 'xm8f'), '---', 'M8 no pair (hidden / rejected / cancelled by source)');
select is(pg_temp.tier('xm9a', 'xm9b'), '-', 'M9 the two far-apart venued copies are not a pair');
select is(pg_temp.tier('xm9a', 'xm9c') || ',' || pg_temp.tier('xm9b', 'xm9c'), 'F3,F3', 'M9 the venue-less copy pairs with each venued copy as F3 (group of 3, never A)');
select is(pg_temp.pmatch('xm9a', 'xm9c'), 'same title and time · more than two copies', 'M9 match note');
select is(pg_temp.tier('xm16a', 'xm16b') || pg_temp.tier('xm16a', 'xm16c'), '--', 'M16 (+28) two partners: no F1 for the venue-less copy');
select is(pg_temp.tier('xm16d', 'xm16e'), 'F1', 'M16 (+29) one partner: F1');
select is(pg_temp.tier('xm17a', 'xm17b'), '-', 'M17 an R1-style pair at +61 is outside the window');
select is(pg_temp.tier('xm17c', 'xm17d'), 'A', 'M17 control: the same pair at +60 is inside it');
select is(pg_temp.tier('xb10a', 'xb10b') || pg_temp.tier('xb10c', 'xb10d') || pg_temp.tier('xb10e', 'xb10f'), 'AAF3', 'B10 tiers: A, A, and F3 for the title-locked loser');
select is(pg_temp.pmatch('xb10e', 'xb10f'), 'same title and time · title locked', 'B10 match note');
select is(pg_temp.tier('xb11a', 'xb11b'), 'F2', 'B11 tier F2');
select is(pg_temp.tier('xm7a', 'xm7b'), 'F1', 'M7 week 1 tier F1');
select is((select count(*)::int from psnap where older is null or newer is null or tier is null), 0, 'S2 dedupe_pairs never returns a null tier (rows with no tier are dropped)');
select is((select count(*)::int from (select older, newer from psnap group by 1, 2 having count(*) > 1) x), 0, 'S2 dedupe_pairs returns each pair once');
select pg_temp.t($$(select coalesce(bool_and((a.created_at, a.id) < (b.created_at, b.id)), false) from psnap p join public.events a on a.id = p.older join public.events b on b.id = p.newer)$$,
  'S2 dedupe_pairs: older / newer are strictly by (created_at, id)');

-- ---------------------------------------------------------------------------------------------------------------------
-- (S2.5) The first sweep (mode on)
-- ---------------------------------------------------------------------------------------------------------------------
update private.dedupe_control set last_run_at = '2000-01-01 00:00:00+00', last_result = null;
select pg_temp.sw('main');
select is(pg_temp.sr('main', 'mode'), 'on', 'S2 the sweep reports its mode');
select pg_temp.t($$(select (res ->> 'merged')::int >= 6 and (res ->> 'cards')::int >= 8 and (res ->> 'pairs')::int >= 14 and (res ->> 'capped')::boolean = false from sres where label = 'main')$$,
  'S2 the first sweep merged R1-R3, the +60 control and two B10 pairs and carded the rest (not capped)');
select pg_temp.t($$(select last_run_at = now() and last_result = (select res from sres where label = 'main') from private.dedupe_control)$$, 'S2 the sweep records last_run_at and last_result');
-- AC-S2-01
select is(pg_temp.mi('xr1b'), pg_temp.id('xr1a')::text, 'AC-S2-01 R1 merged: the newer copy points at the older (survivor = older)');
select is(pg_temp.jn('xr1b'), '1', 'AC-S2-01 R1 journaled as rule:dedupe_guard');
select is(pg_temp.mi('xr2b'), pg_temp.id('xr2a')::text, 'AC-S2-01 R2 merged (D2 shape: venue-less copy)');
select is(pg_temp.jn('xr2b'), '1', 'AC-S2-01 R2 journaled as rule:dedupe_guard');
select is(pg_temp.mi('xr3b'), pg_temp.id('xr3a')::text, 'AC-S2-01 R3 merged: survivor = the older venue-less event');
select is(pg_temp.jn('xr3b'), '1', 'AC-S2-01 R3 journaled as rule:dedupe_guard');
select pg_temp.t(format($$(select venue_id is not null from public.events where id = %L)$$, pg_temp.id('xr3a')), 'AC-S2-01 R3 the survivor takes the venue on recompute');
select is(pg_temp.hist('dup_history', $$r->>'undoable' || '|' || (r->>'note')$$, format($$r->>'kind' = 'auto_merged' and r->'loser'->>'id' = %L$$, pg_temp.id('xr1b'))), 'true|same title, place and time',
  'AC-S2-01 R1 is in dup_history, undoable, with the sweep''s match as its note');
select is(pg_temp.hist('dup_history', $$r->>'undoable'$$, format($$r->>'kind' = 'auto_merged' and r->'loser'->>'id' = %L$$, pg_temp.id('xr2b'))), 'true', 'AC-S2-01 R2 is in dup_history with Undo');
select is(pg_temp.hist('dup_history', $$r->>'undoable'$$, format($$r->>'kind' = 'auto_merged' and r->'loser'->>'id' = %L$$, pg_temp.id('xr3b'))), 'true', 'AC-S2-01 R3 is in dup_history with Undo');
-- AC-S2-02
select is(pg_temp.nc('xr4a', 'xr4b'), '1', 'AC-S2-02 R4: one open F1 card');
select pg_temp.t(format($$(select %L like 'one has no place%%' and %L like '%%title 0.61')$$, pg_temp.cm('xr4a', 'xr4b'), pg_temp.cm('xr4a', 'xr4b')), 'AC-S2-02 R4 match has "one has no place" and "title 0.61"');
select is(pg_temp.mi('xr4a') || pg_temp.mi('xr4b') || '|' || pg_temp.sr('main', 'mode'), '--|on', 'AC-S2-02 R4 nothing merged (the sweep ran)');
select is(pg_temp.nc('xr5a', 'xr5b'), '1', 'AC-S2-02 R5: one open F2 card');
select is(pg_temp.cm('xr5a', 'xr5b'), 'same place · both all day · title 0.31 · shared word "opening"', 'AC-S2-02 R5 match text (§3: place, both all day, title, shared word)');
select is(pg_temp.mi('xr5a') || pg_temp.mi('xr5b') || '|' || pg_temp.sr('main', 'mode'), '--|on', 'AC-S2-02 R5 nothing merged (the sweep ran)');
select is(pg_temp.cm('xa83a', 'xa83b'), 'same place · title 0.29 · shared word "opening"', 'A8-3 the open card carries the same note');
select is(pg_temp.nc('xm16a', 'xm16b') || pg_temp.nc('xm16a', 'xm16c') || pg_temp.nc('xm16b', 'xm16c') || '|' || pg_temp.sr('main', 'mode'), '000|on', 'AC-S2-02 M16 (+28) two partners: no card (the sweep ran)');
select is(pg_temp.nc('xm16d', 'xm16e'), '1', 'AC-S2-02 M16 (+29) one partner: one F1 card');
select pg_temp.t(format($$(select %L like 'one has no place%%')$$, pg_temp.cm('xm16d', 'xm16e')), 'AC-S2-02 M16 (+29) the card says one has no place');
select is(pg_temp.mi('xm17a') || pg_temp.mi('xm17b') || pg_temp.nc('xm17a', 'xm17b') || '|' || pg_temp.sr('main', 'mode'), '--0|on', 'AC-S2-02 M17 (+61) nothing: outside the window (the sweep ran)');
select is(pg_temp.mi('xm17d'), pg_temp.id('xm17c')::text, 'AC-S2-02 M17 control (+60) merged: the window includes its last day');
-- AC-S2-03 (the sweep never merges a must-stay-apart pair)
select is(pg_temp.mi('xm1a') || pg_temp.mi('xm1b') || '|' || pg_temp.sr('main', 'mode'), '--|on', 'AC-S2-03 M1 not merged by the sweep');
select is(pg_temp.nc('xm1a', 'xm1b'), '1', 'AC-S2-03 M1 one F3 card');
select is(pg_temp.cm('xm1a', 'xm1b'), 'same title and time · different venues 80 m apart', 'AC-S2-03 M1 match: different venues 80 m apart');
select is(pg_temp.nc('xm2a', 'xm2b') || pg_temp.mi('xm2a') || pg_temp.mi('xm2b') || '|' || pg_temp.sr('main', 'mode'), '0--|on', 'AC-S2-03 M2 the sweep does nothing (no card, no merge)');
select is(pg_temp.nc('xm3a', 'xm3b'), '1', 'AC-S2-03 M3 the sweep adds no second card');
select is(pg_temp.cm('xm3a', 'xm3b'), 'ingest · title 0.55', 'AC-S2-03 M3 the ingest card''s note is kept (on conflict do nothing)');
select is(pg_temp.mi('xm3a') || pg_temp.mi('xm3b') || '|' || pg_temp.sr('main', 'mode'), '--|on', 'AC-S2-03 M3 not merged');
select pg_temp.untouched('AC-S2-03 M4 two shows 2.5 h apart: nothing', 'xm4a', 'xm4b');
select pg_temp.untouched('AC-S2-03 M5 same title on different days: nothing', 'xm5a', 'xm5b');
select pg_temp.untouched('AC-S2-03 M5 a TTUSD contributor: nothing', 'xm5c', 'xm5d');
select pg_temp.untouched('AC-S2-03 M6 Opening Day / Season Pass Pickup: nothing', 'xm6a', 'xm6b');
select pg_temp.untouched('AC-S2-03 M6 Rental Shop Demo Sale / Opening Day deal: nothing', 'xm6c', 'xm6d');
select is(pg_temp.nc('xm7a', 'xm7b'), '1', 'AC-S2-03 M7 week 1: one open card (the ingest card; the sweep adds none)');
select pg_temp.untouched('AC-S2-03 M8 hidden row + live copy: nothing', 'xm8a', 'xm8b');
select pg_temp.untouched('AC-S2-03 M8 rejected row + live copy: nothing', 'xm8c', 'xm8d');
select pg_temp.untouched('AC-S2-03 M8 cancelled-by-source row + live copy: nothing', 'xm8e', 'xm8f');
select is(pg_temp.nc('xm9a', 'xm9c') || pg_temp.nc('xm9b', 'xm9c'), '11', 'AC-S2-03 M9 two F3 cards (the venue-less copy with each venued copy)');
select is(pg_temp.cm('xm9a', 'xm9c'), 'same title and time · more than two copies', 'AC-S2-03 M9 match: more than two copies');
select is(pg_temp.nc('xm9a', 'xm9b') || '|' || pg_temp.sr('main', 'mode'), '0|on', 'AC-S2-03 M9 the venued pair is untouched (no card)');
select is(pg_temp.mi('xm9a') || pg_temp.mi('xm9b') || pg_temp.mi('xm9c') || '|' || pg_temp.sr('main', 'mode'), '---|on', 'AC-S2-03 M9 nothing merged');
-- AC-S2-07 B10 / B11
select is(pg_temp.mi('xb10b'), pg_temp.id('xb10a')::text, 'AC-S2-07 B10 loser locked_fields {} -> merged');
select is(pg_temp.mi('xb10d'), pg_temp.id('xb10c')::text, 'AC-S2-07 B10 loser locked_fields {summary} -> merged');
select is(pg_temp.mi('xb10f') || '|' || pg_temp.nc('xb10e', 'xb10f') || '|' || pg_temp.cm('xb10e', 'xb10f'), '-|1|same title and time · title locked', 'AC-S2-07 B10 loser locked_fields {title,summary} -> a card, not a merge (F3 title locked)');
select is(pg_temp.nc('xb11a', 'xb11b'), '1', 'AC-S2-07 B11 the F2 pair with two 80-character titles got its card (the run completed)');
select pg_temp.t(format($$(select char_length(%L) <= 80 and %L like '%%shared word "opening"%%')$$, pg_temp.cm('xb11a', 'xb11b'), pg_temp.cm('xb11a', 'xb11b')), 'AC-S2-07 B11 the note is at most 80 characters and carries the shared word');
select is(pg_temp.sr('main', 'capped'), 'false', 'AC-S2-07 the first sweep was not capped');
-- AC-S2-10 B6
select is((select area from public.events where id = pg_temp.id('xb6a')), 'truckee', 'AC-S2-10 B6 a late geocode: the event''s area is fixed within one sweep');
select pg_temp.t($$(select (res ->> 'area')::int >= 1 from sres where label = 'main')$$, 'AC-S2-10 B6 the sweep reports the area update');
-- AC-S2-05: one open card per pair, sweep or ingest
select is((select count(*)::int from (select 1 from public.review_cards where kind = 'possible_duplicate' and status = 'open'
   group by least(event_id, other_event_id), greatest(event_id, other_event_id) having count(*) > 1) x), 0, 'AC-S2-05 no pair has two open cards after the sweep');
select is((select count(*)::int from public.review_cards where kind = 'possible_duplicate' and status = 'open' and event_id in (select id from public.events where merged_into is not null)), 0,
  'AC-S2-05 a merge closes the open cards on its loser');

-- ---------------------------------------------------------------------------------------------------------------------
-- (S2.6) B1 second run writes nothing; B7 undo then sweep; M7 Not the same (rule 2) and B9 memory (rule 1); B8 Ask again
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.sw('b1');
select is(pg_temp.sr('b1', 'merged') || '|' || pg_temp.sr('b1', 'cards') || '|' || pg_temp.sr('b1', 'area'), '0|0|0', 'AC-S2-05 B1 a second sweep merges 0, cards 0 and updates 0 areas');
select is(pg_temp.sr('b1', 'capped'), 'false', 'AC-S2-05 B1 the second sweep is not capped');
-- B7: Undo R1 (as admin), then sweep: no re-merge and no card
select is(pg_temp.x('admin', format($$select public.admin_unmerge_event(%L::uuid)$$, pg_temp.id('xr1b'))), 'OK', 'B7 setup: an admin undoes the R1 merge');
select is(pg_temp.mi('xr1b'), '-', 'B7 setup: the R1 loser is back');
select pg_temp.sw('b7');
select is(pg_temp.mi('xr1b') || '|' || pg_temp.nc('xr1a', 'xr1b') || '|' || pg_temp.jn('xr1b'), '-|0|1', 'B7 after the sweep: no re-merge, no card (the pair is remembered); the journal still has the one old merge');
-- M7: Not the same on week 1's card, then week 2 (+32): the sweep raises nothing (rule 2, titles_at_venue)
select is(pg_temp.decide('xm7a', 'xm7b', 'distinct'), 'OK', 'M7 Not the same on the week 1 card');
select is((select scope from private.not_duplicates where event_lo = least(pg_temp.id('xm7a'), pg_temp.id('xm7b')) and event_hi = greatest(pg_temp.id('xm7a'), pg_temp.id('xm7b'))), 'titles_at_venue', 'M7 the memory scope is titles_at_venue');
select pg_temp.mkp('xm7c', 'xm7d', 'Ski Lesson Kids T48', 'Ski Lesson Adults T48', 32, '10:00', 1, 1);
update public.review_cards set status = 'closed', decision = 'test_close', decided_at = now()
 where kind = 'possible_duplicate' and status = 'open' and event_id in (pg_temp.id('xm7c'), pg_temp.id('xm7d')) and other_event_id in (pg_temp.id('xm7c'), pg_temp.id('xm7d'));
select is(pg_temp.nc('xm7c', 'xm7d'), '0', 'M7 setup: week 2''s ingest card is closed, so only a sweep card could appear');
-- B9: a remembered pair (rule 1) is never carded; a twin pair without memory is (control)
select pg_temp.mkp('xb9a', 'xb9b', 'Memory Pair Ensemble T48', 'Memory Pair Ensemble Show T48', 39, '19:00', 1, 1);
select pg_temp.mkp('xb9c', 'xb9d', 'Memory Control Ensemble T48', 'Memory Control Ensemble Show T48', 40, '19:00', 1, 1);
select is(pg_temp.x('postgres', format($$select private.remember_not_duplicate(%L::uuid, %L::uuid, 'admin:e1500000-0000-4000-a000-000000000001', 'b9', true)$$, pg_temp.id('xb9a'), pg_temp.id('xb9b'))), 'OK', 'B9 setup: the pair is remembered (rule 1)');
select pg_temp.sw('b7b');
select is(pg_temp.nc('xm7c', 'xm7d') || '|' || pg_temp.sr('b7b', 'mode'), '0|on', 'M7 week 2: no card (rule 2: the same two titles at that venue were judged different)');
select is(pg_temp.nc('xb9a', 'xb9b') || '|' || pg_temp.sr('b7b', 'mode'), '0|on', 'AC-S2-05 B9 a remembered pair (rule 1) is never carded');
select is(pg_temp.nc('xb9c', 'xb9d'), '1', 'B9 control: the twin pair without memory gets its card');
-- B8: Ask again on M7 (week 1), then sweep: the card returns (and rule 2 is gone for week 2 too)
select is(pg_temp.x('admin', format($$select public.admin_forget_not_duplicate(%L::uuid, %L::uuid)$$, pg_temp.id('xm7a'), pg_temp.id('xm7b'))), 'OK', 'B8 setup: Ask again on the week 1 pair');
select pg_temp.sw('b8');
select is(pg_temp.nc('xm7a', 'xm7b'), '1', 'B8 after Ask again the sweep raises the card again');
select pg_temp.t(format($$(select %L like '%%title 0.56')$$, pg_temp.cm('xm7a', 'xm7b')), 'B8 ... with the sweep''s match note (title 0.56)');
select is(pg_temp.nc('xm7c', 'xm7d'), '1', 'B8 and week 2 is carded again (the titles_at_venue row went with the forgotten pair)');
select is((select count(*)::int from (select 1 from public.review_cards where kind = 'possible_duplicate' and status = 'open'
   group by least(event_id, other_event_id), greatest(event_id, other_event_id) having count(*) > 1) x), 0, 'AC-S2-05 still at most one open card per pair');

-- ---------------------------------------------------------------------------------------------------------------------
-- (S2.7) B4 caps (everything above is flushed): 2 A pairs, 2 F1 pairs, 2 stale areas; dedupe_sweep(1, 1, 1)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.mkp('xb4m1a', 'xb4m1b', 'Cap Merge One T48', 'Cap Merge One T48', 30, '19:00', 1, 1, 'truckee-chamber', 'truckee-chamber');
select pg_temp.mkp('xb4m2a', 'xb4m2b', 'Cap Merge Two T48', 'Cap Merge Two T48', 31, '19:00', 1, 1, 'truckee-chamber', 'truckee-chamber');
select pg_temp.mkp('xb4c1a', 'xb4c1b', 'Cap Card Ensemble One T48', 'Cap Card Ensemble One Show T48', 32, '19:00', 1, 1);
select pg_temp.mkp('xb4c2a', 'xb4c2b', 'Cap Card Ensemble Two T48', 'Cap Card Ensemble Two Show T48', 33, '19:00', 1, 1);
select pg_temp.put('xb4z1', 'alibi-truckee', 'Cap Area One Solo T48', 34, '19:00', 1);
select pg_temp.put('xb4z2', 'alibi-truckee', 'Cap Area Two Solo T48', 35, '19:00', 1);
update public.events set area = null where id in (pg_temp.id('xb4z1'), pg_temp.id('xb4z2')) and area is not null;
select is((select count(*)::int from public.events where id in (pg_temp.id('xb4z1'), pg_temp.id('xb4z2')) and area is null and status = 'published'), 2, 'B4 setup: two listed events with a stale (null) area');
select pg_temp.sw('b4a', '1, 1, 1');
select is(pg_temp.sr('b4a', 'merged') || '|' || pg_temp.sr('b4a', 'cards') || '|' || pg_temp.sr('b4a', 'area'), '1|1|1', 'AC-S2-07 B4 dedupe_sweep(1, 1, 1): 1 merge, 1 card, 1 area update');
select is(pg_temp.sr('b4a', 'capped'), 'true', 'AC-S2-07 B4 ... and capped is true');
select is((select count(*)::int from public.events where id in (pg_temp.id('xb4m1b'), pg_temp.id('xb4m2b')) and merged_into is not null), 1, 'AC-S2-07 B4 exactly one of the two A pairs merged');
select is((select count(*)::int from public.events where id in (pg_temp.id('xb4z1'), pg_temp.id('xb4z2')) and area is null), 1, 'AC-S2-07 B4 exactly one stale area fixed');
select is(pg_temp.nc('xb4c1a', 'xb4c1b')::int + pg_temp.nc('xb4c2a', 'xb4c2b')::int, 1, 'AC-S2-07 B4 exactly one of the two F1 pairs carded');
select pg_temp.sw('b4b', '1, 1, 1');
select is(pg_temp.sr('b4b', 'merged') || '|' || pg_temp.sr('b4b', 'cards') || '|' || pg_temp.sr('b4b', 'area'), '1|1|1', 'AC-S2-07 B4 the rest on the next call: 1 merge, 1 card, 1 area update');
select is((select count(*)::int from public.events where id in (pg_temp.id('xb4m1b'), pg_temp.id('xb4m2b')) and merged_into is not null)
  || '|' || (select count(*)::int from public.events where id in (pg_temp.id('xb4z1'), pg_temp.id('xb4z2')) and area is null)
  || '|' || (pg_temp.nc('xb4c1a', 'xb4c1b')::int + pg_temp.nc('xb4c2a', 'xb4c2b')::int), '2|0|2', 'AC-S2-07 B4 after two calls everything is done');
select pg_temp.sw('b4c');
select is(pg_temp.sr('b4c', 'merged') || '|' || pg_temp.sr('b4c', 'cards') || '|' || pg_temp.sr('b4c', 'area') || '|' || pg_temp.sr('b4c', 'capped'), '0|0|0|false', 'AC-S2-07 B4 a default sweep afterwards has nothing left');
-- clamped maxima: huge parameters are clamped to 25 / 50 / 500; negative ones to 0 (no work, no error)
select pg_temp.sw('b4d', '-5, -5, -5');
select pg_temp.t($$(select res ->> 'merged' = '0' and res ->> 'cards' = '0' and res ->> 'area' = '0' from sres where label = 'b4d')$$, 'AC-S2-07 negative caps are clamped to 0 (nothing written)');
select pg_temp.sw('b4e', '100000, 100000, 100000');
select pg_temp.t($$(select res ? 'merged' from sres where label = 'b4e')$$, 'AC-S2-07 huge caps are accepted (clamped to 25 / 50 / 500)');

-- ---------------------------------------------------------------------------------------------------------------------
-- (S2.8) B2 flag_only, B3 off, B5 stale cards
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.mkp('xb2a', 'xb2b', 'Flag Only Check T48', 'Flag Only Check T48', 43, '19:00', 1, 1, 'truckee-chamber', 'truckee-chamber');
select is(pg_temp.set_mode('flag_only'), 'OK', 'B2 setup: mode flag_only');
select pg_temp.sw('b2');
select is(pg_temp.sr('b2', 'mode') || '|' || pg_temp.sr('b2', 'merged'), 'flag_only|0', 'AC-S2-06 B2 in flag_only the sweep merges nothing');
select is(pg_temp.mi('xb2b') || '|' || pg_temp.sr('b2', 'mode'), '-|flag_only', 'AC-S2-06 B2 the A pair is not merged (the sweep ran)');
select is(pg_temp.cm('xb2a', 'xb2b'), 'would merge · same title, place and time', 'AC-S2-06 B2 it becomes a card "would merge · ..."');
-- B3 off: nothing written, last_run_at untouched (a sentinel proves it: now() is frozen in this file)
select is(pg_temp.set_mode('off'), 'OK', 'B3 setup: mode off');
update private.dedupe_control set last_run_at = '2001-02-03 04:05:06+00', last_result = null;
create temp table b3_before as select pg_temp.snap('public.review_cards') c, pg_temp.snap('public.events') e, pg_temp.snap('public.event_changes') j;
select pg_temp.sw('b3');
select is(pg_temp.sr('b3', 'skipped'), 'off', 'AC-S2-06 B3 off returns {skipped: off}');
select is(pg_temp.snap('public.review_cards') || pg_temp.snap('public.events') || pg_temp.snap('public.event_changes') || '|' || pg_temp.sr('b3', 'skipped'), (select c || e || j from b3_before) || '|off', 'AC-S2-06 B3 off writes nothing (cards, events, journal unchanged; the call answered skipped)');
select is((select last_run_at::text from private.dedupe_control) || '|' || pg_temp.sr('b3', 'skipped'), '2001-02-03 04:05:06+00|off', 'AC-S2-06 B3 off leaves last_run_at untouched (the call answered skipped)');
select is(pg_temp.x('postgres', $$insert into private.dedupe_control (id, mode, changed_by) values (true, 'flag_only', 'migration') on conflict (id) do nothing$$), 'OK', 'AC-S2-06 re-applying the control insert...');
select pg_temp.eq($$(select mode from private.dedupe_control)$$, 'off', 'AC-S2-06 ... leaves an owner''s off alone');
-- a null / missing control row is treated as off
select is(pg_temp.x('postgres', 'delete from private.dedupe_control'), 'OK', 'B3 setup: no control row');
select pg_temp.sw('b3n');
select is(pg_temp.sr('b3n', 'skipped'), 'off', 'AC-S2-06 B3 a missing control row also returns {skipped: off}');
select is(pg_temp.x('postgres', $$insert into private.dedupe_control (id, mode, changed_by) values (true, 'on', 'cc')$$), 'OK', 'B3 setup: control row back, mode on');
-- B5: a card on a past day -> expired; a card whose side is no longer listed -> stale
select pg_temp.put('xb5a', 'alibi-truckee', 'Past Show Alpha T48', -2, '19:00', 1);
select pg_temp.put('xb5b', 'truckee-chamber', 'Past Show Beta Omega T48', -2, '20:00', 2);
select is((select start_day from public.events where id = pg_temp.id('xb5a')), pg_temp.d(-2), 'B5 setup: an event two days ago');
insert into public.review_cards (kind, event_id, other_event_id) values ('possible_duplicate', pg_temp.id('xb5b'), pg_temp.id('xb5a'));
update public.events set status = 'hidden' where id = pg_temp.id('xb2b');
select is(pg_temp.nc('xb2a', 'xb2b') || pg_temp.nc('xb5a', 'xb5b'), '11', 'B5 setup: two open cards (the B2 card whose newer side is now hidden, and the past-day card)');
select pg_temp.sw('b5');
select is(pg_temp.nc('xb5a', 'xb5b') || pg_temp.nc('xb5a', 'xb5b', 'closed'), '01', 'AC-S2-08 B5 the past-day card is closed');
select is(pg_temp.q(format($$(select decision from public.review_cards where kind = 'possible_duplicate' and status = 'closed' and event_id = %L and other_event_id = %L)$$, pg_temp.id('xb5b'), pg_temp.id('xb5a'))), 'expired', 'AC-S2-08 B5 ... as `expired`');
select is(pg_temp.nc('xb2a', 'xb2b') || pg_temp.nc('xb2a', 'xb2b', 'closed'), '01', 'AC-S2-08 B5 the card whose side was hidden is closed');
select is(pg_temp.q(format($$(select decision from public.review_cards where kind = 'possible_duplicate' and status = 'closed' and least(event_id, other_event_id) = least(%L::uuid, %L::uuid) and greatest(event_id, other_event_id) = greatest(%L::uuid, %L::uuid))$$,
  pg_temp.id('xb2a'), pg_temp.id('xb2b'), pg_temp.id('xb2a'), pg_temp.id('xb2b'))), 'stale', 'AC-S2-08 B5 ... as `stale`');
select pg_temp.t($$(select (res ->> 'expired')::int >= 1 and (res ->> 'stale')::int >= 1 from sres where label = 'b5')$$, 'AC-S2-08 B5 the run reports expired and stale counts');
select is(pg_temp.mi('xb2b') || pg_temp.mi('xb2a') || '|' || pg_temp.sr('b5', 'mode'), '--|on', 'AC-S2-08 B5 closing a stale card merges nothing (the sweep ran)');

-- ---------------------------------------------------------------------------------------------------------------------
-- (S2.9) Final: the sweep leaves the database consistent
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.sw('end');
select is(pg_temp.sr('end', 'merged') || '|' || pg_temp.sr('end', 'cards'), '0|0', 'AC-S2-05 the last sweep writes nothing new');
select is((select count(*)::int from (select 1 from public.review_cards where kind = 'possible_duplicate' and status = 'open'
   group by least(event_id, other_event_id), greatest(event_id, other_event_id) having count(*) > 1) x), 0, 'AC-S2-05 at most one open card per pair at the end');

-- ---------------------------------------------------------------------------------------------------------------------
-- (S2.10) M14: the test 47 N1..N7 setups re-run here (absolute 2027 dates, unchanged outcomes)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.apply('alibi-truckee', pg_temp.item('t47.3479@alibi#', 'Wild Work Reading + Book Signing w/ Dr. Libby Ehlers',
  '2027-12-04T02:00:00Z', '2027-12-04T04:00:00Z', 'Alibi Ale Works - Truckee Public House T47', '10069 Bridge St, Truckee, CA 96161', 39.3291704, -120.1843897));
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.84623#', 'Wild Work Reading + Book Signing w/ Dr. Libby Ehlers',
  '2027-12-04T02:00:00Z', '2027-12-04T04:00:00Z', null, null));
select is(pg_temp.ev('truckee-chamber', 't47.84623#'), pg_temp.ev('alibi-truckee', 't47.3479@alibi#'), 'M14 P2 the venue-less copy joins the venued event (test 47)');
select pg_temp.apply('alibi-truckee', pg_temp.item('t47.st1#', 'Story Time T47', '2027-12-08T18:30:00Z', '2027-12-08T19:00:00Z',
  'Truckee Library T47', '10031 Levon Ave, Truckee, CA 96161', 39.3285, -120.1838));
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.st2#', 'Story Time T47', '2027-12-08T18:30:00Z', '2027-12-08T19:00:00Z',
  'Incline Village Library T47', '845 Alder Ave, Incline Village, NV 89451', 39.2465, -119.9533));
select isnt(pg_temp.ev('truckee-chamber', 't47.st2#'), pg_temp.ev('alibi-truckee', 't47.st1#'), 'M14 N1 two venued copies at different places stay apart');
select pg_temp.apply('airport-holiday-block-party', pg_temp.item('t47.st3#', 'Story Time T47', '2027-12-08T18:30:00Z', '2027-12-08T19:00:00Z', null, null));
select ok(pg_temp.ev('airport-holiday-block-party', 't47.st3#') not in (pg_temp.ev('truckee-chamber', 't47.st2#'), pg_temp.ev('alibi-truckee', 't47.st1#')),
  'M14 N2 a venue-less copy with two candidates joins neither');
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.ww2#', 'Wild Work Reading + Book Signing w/ Dr. Libby Ehlers',
  '2027-12-04T02:30:00Z', '2027-12-04T04:00:00Z', null, null));
select isnt(pg_temp.ev('truckee-chamber', 't47.ww2#'), pg_temp.ev('alibi-truckee', 't47.3479@alibi#'), 'M14 N3 a venue-less copy at another start stays apart');
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.other#', 'Snowshoe Tour T47', '2027-12-04T02:00:00Z', '2027-12-04T04:00:00Z', null, null));
select isnt(pg_temp.ev('truckee-chamber', 't47.other#'), pg_temp.ev('alibi-truckee', 't47.3479@alibi#'), 'M14 N4 a different title at the same minute stays apart');
select pg_temp.apply('alibi-truckee', pg_temp.item('t47.lm1#', 'Live Music T47', '2027-12-09T03:00:00Z', null,
  'Alibi Ale Works - Truckee Public House T47', '10069 Bridge St, Truckee, CA 96161', 39.3291704, -120.1843897));
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.lm2#', 'Live Music T47', '2027-12-09T03:00:00Z', null, null, null));
select isnt(pg_temp.ev('truckee-chamber', 't47.lm2#'), pg_temp.ev('alibi-truckee', 't47.lm1#'), 'M14 N5 a short title (< 4 words) is never joined without a venue');
select pg_temp.apply('alibi-truckee', pg_temp.item('t47.hid#', 'Holiday Craft Night For Everyone', '2027-12-12T02:00:00Z', null,
  'Alibi Ale Works - Truckee Public House T47', '10069 Bridge St, Truckee, CA 96161', 39.3291704, -120.1843897));
update public.events set status = 'hidden', status_by_admin = true where id = pg_temp.ev('alibi-truckee', 't47.hid#');
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.hid2#', 'Holiday Craft Night For Everyone', '2027-12-12T02:00:00Z', null, null, null));
select isnt(pg_temp.ev('truckee-chamber', 't47.hid2#'), pg_temp.ev('alibi-truckee', 't47.hid#'), 'M14 N6 a venue-less copy never joins a hidden event');
insert into public.venues (name, normalized_name, address, town, area, lat, lng, geocoder)
values ('Edge Venue A T48', 'edge venue a t48', '1 Edge Rd', 'Truckee', 'truckee', 39.3300, -120.1700, 'admin'),
       ('Edge Venue B T48', 'edge venue b t48', '2 Edge Rd', 'Truckee', 'tahoe_city_west_shore', 39.3304, -120.1700, 'admin');
select pg_temp.apply('alibi-truckee', pg_temp.item('t47.ea#', 'Edge Night T47', '2027-12-13T02:00:00Z', null, 'Edge Venue A T48', '1 Edge Rd'));
select pg_temp.apply('truckee-chamber', pg_temp.item('t47.eb#', 'Edge Night T47', '2027-12-13T02:00:00Z', null, 'Edge Venue B T48', '2 Edge Rd'));
select isnt(pg_temp.ev('truckee-chamber', 't47.eb#'), pg_temp.ev('alibi-truckee', 't47.ea#'), 'M14 N7 venues within 150 m but in different live areas stay apart');

-- ---------------------------------------------------------------------------------------------------------------------
-- (S2.11) A8-2 clamps with work outstanding (mode on; every earlier pair is flushed). 27 A pairs, 53 F1 pairs, 502 stale areas.
-- Negative caps -> 0 / 0 / 0 and nothing touched; oversized caps -> exactly 25 / 50 / 500 and capped true.
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.set_mode('on'), 'OK', 'A8-2 setup: mode on');
select pg_temp.sw('c_flush');
create function pg_temp.clamp_fixtures() returns text language plpgsql as $$
declare i int;
begin
  for i in 1..27 loop
    perform pg_temp.mkp('xcm' || i || 'a', 'xcm' || i || 'b', 'Clamp Merge ' || md5('m' || i) || ' T48', 'Clamp Merge ' || md5('m' || i) || ' T48', 1 + (i % 58), '19:00', 1, 1, 'truckee-chamber', 'truckee-chamber');
  end loop;
  for i in 1..53 loop
    perform pg_temp.mkp('xcc' || i || 'a', 'xcc' || i || 'b', 'Clamp Card ' || md5('c' || i) || ' T48', 'Clamp Card ' || md5('c' || i) || ' Show T48', 1 + ((i + 29) % 58), '21:00', 1, 1);
  end loop;
  return 'ok';
end $$;
select is(pg_temp.clamp_fixtures(), 'ok', 'A8-2 setup: 27 A pairs and 53 F1 pairs');
-- 502 stale areas: listed events at the Alibi venue whose cached area is null (direct rows: the sweep only reads status, venue and area here)
insert into public.events (region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, status)
select private.region_id(), 'clamp-area-' || g || '-' || substr(md5(g::text), 1, 6), 'Clamp Area ' || g || ' T48', lower('Clamp Area ' || g || ' T48'),
       'Stale area fixture for the clamp test.', pg_temp.at(1 + (g % 58), '10:00') + make_interval(mins => g), true, pg_temp.d(1 + (g % 58)),
       (select venue_id from public.events where id = pg_temp.id('xb4z1')), 'published'
  from generate_series(1, 502) g;
select is((select count(*)::int from public.events e join public.venues v on v.id = e.venue_id
  where e.slug like 'clamp-area-%' and e.status = 'published' and e.area is null and v.area is not null), 502, 'A8-2 setup: 502 listed events with a stale area');
create temp table clamp_before as select
  (select count(*)::int from public.events where merged_into is not null) merged,
  (select count(*)::int from public.review_cards where kind = 'possible_duplicate' and status = 'open') cards,
  (select count(*)::int from public.events where area is null and slug like 'clamp-area-%') stale;
select pg_temp.sw('c_neg', '-5, -5, -5');
select is(pg_temp.sr('c_neg', 'merged') || '|' || pg_temp.sr('c_neg', 'cards') || '|' || pg_temp.sr('c_neg', 'area'), '0|0|0', 'A8-2 negative caps with work outstanding: 0 merges, 0 cards, 0 area updates');
select is((select count(*)::int from public.events where merged_into is not null) || '|' || (select count(*)::int from public.review_cards where kind = 'possible_duplicate' and status = 'open')
  || '|' || (select count(*)::int from public.events where area is null and slug like 'clamp-area-%'),
  (select merged || '|' || cards || '|' || stale from clamp_before), 'A8-2 negative caps: nothing merged, carded or refreshed (table counts unchanged)');
select pg_temp.sw('c_big', '100000, 100000, 100000');
select is(pg_temp.sr('c_big', 'merged') || '|' || pg_temp.sr('c_big', 'cards') || '|' || pg_temp.sr('c_big', 'area') || '|' || pg_temp.sr('c_big', 'capped'), '25|50|500|true', 'A8-2 oversized caps are clamped: exactly 25 merges, 50 cards, 500 area updates, capped true');
select is((select count(*)::int from public.events where merged_into is not null) - (select merged from clamp_before), 25, 'A8-2 25 more events are merged in the table');
select is((select count(*)::int from public.review_cards where kind = 'possible_duplicate' and status = 'open') - (select cards from clamp_before), 50, 'A8-2 50 more open cards in the table');
select is((select stale from clamp_before) - (select count(*)::int from public.events where area is null and slug like 'clamp-area-%'), 500, 'A8-2 500 stale areas fixed in the table (2 left)');

select * from finish();
rollback;
