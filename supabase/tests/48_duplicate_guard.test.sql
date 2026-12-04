-- Duplicate Guard (#170), part 1 = slice S1 (core): merge journal + Undo, Not-the-same memory, admin_queue additions, data blocks,
-- ACL, autopilot_undo conflict. Written FIRST (TDD): every check fails until migration 20261203000500_duplicate_guard_core.sql exists.
-- Part 2 (S2: sweep, cron, ingest guards) is appended by the S2 test phase below the marker at the end of this file.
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
-- dedupe_stats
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

select * from finish();
rollback;
