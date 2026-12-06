-- Takedown autopilot T2 (#193, Spec_Takedown_Autopilot §I2/§I3/§P-3..P-5, §T2 2.1-2.3 and 2.9, AC-T2-06..13, 21, 22 + Amendment 1).
-- Written FIRST (TDD): every check fails until supabase/migrations/20261207000200_takedown_act.sql exists.
-- AC map: T2-06 takedown_hide, T2-07 caps and switch, T2-08 stops (owner + runner), T2-09 undo, T2-10 admin_update_event == apply_event_patch,
--         T2-11 G1 widening, T2-12 resolvers, T2-13 relist check, T2-21 takedown_fix / takedown_same, T2-22 takedown_site_expect,
--         T2-20 census (01_acl +1 table, 36_sources_v2 54) and the re-run no-op block at the end.
-- The `busy` (P0001) cases of takedown_hide / stop / fix / undo need a second session: scripts/takedown-busy.dbtest.mjs.
-- Every call into code under test goes through pg_temp.v / x / q, so a missing object fails one assertion instead of aborting the file.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------------------------------
-- Helpers: ctx/v/x/q/err/errm/snap/n/eq/t/jb and mk/pl/ing/rid verbatim from 50_takedown_intake.test.sql; mk_admin, item, apply, ev,
-- d/at/iso verbatim from 48_duplicate_guard.test.sql.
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


-- Test-local helpers ---------------------------------------------------------------------------------------------------
-- msg_key n -> 'm-20261206T<9 digits>Z-<16 hex>' (matches the table CHECK)
create function pg_temp.mk(p_n int) returns text language sql as $$
  select 'm-20261206T' || lpad(p_n::text, 9, '0') || 'Z-' || lpad(to_hex(p_n), 16, '0') $$;
-- a valid takedown_ingest payload for msg_key n, with overrides merged on top (a key set to JSON null stays a key)
create function pg_temp.pl(p_n int, p_over jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object(
    'msg_key', pg_temp.mk(p_n), 'received_at', to_char((now() - interval '5 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'envelope_from', 'sender@example.org', 'header_from', 'sender@example.org', 'from_domain', 'example.org',
    'message_id', '<m' || p_n || '@example.org>', 'subject', 'Please remove our event', 'body_text', 'Hello, please remove it.',
    'has_attachments', false, 'truncated', false, 'legal', false, 'links', jsonb_build_array('lake-fest-a1b2c3')) || p_over $$;
create function pg_temp.ing(p_payload jsonb) returns text language sql as $$
  select pg_temp.v('postgres', format('private.takedown_ingest(%L::jsonb)', p_payload::text)) $$;
create function pg_temp.rid(p_n int) returns bigint language plpgsql as $$
declare r bigint;
begin
  select id into r from private.takedown_requests where msg_key = pg_temp.mk(p_n);
  return r;
exception when others then return null;
end $$;
-- the newest pg_net request body (jsonb text)
create function pg_temp.last_body() returns text language sql as $$
  select coalesce((select convert_from(r.body, 'UTF8')::jsonb::text from net.http_request_queue r order by r.id desc limit 1), '<none>') $$;
-- refused by the function or a table CHECK
create function pg_temp.refused(p_x text) returns boolean language sql as $$
  select p_x like 'ERR:22023%' or p_x like 'ERR:23514%' $$;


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

-- ---------------------------------------------------------------------------------------------------------------------
-- Test-local helpers
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.vi(p_i int) returns jsonb language sql as $$
  select case p_i
    when 1 then jsonb_build_object('name', 'Td51 Venue One Pub', 'addr', '10069 Bridge St, Truckee, CA 96161', 'lat', 39.3291704, 'lng', -120.1843897)
    when 2 then jsonb_build_object('name', 'Td51 Venue Two Library', 'addr', '845 Alder Ave, Incline Village, NV 89451', 'lat', 39.2465, 'lng', -119.9533)
    else '{}'::jsonb end $$;
-- a source with terms good enough to be enabled; its homepage and allowed hosts are the host (and www.host)
create function pg_temp.mksrc(p_slug text, p_class text, p_trust text, p_host text, p_name text default null) returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, trust, enabled, cadence,
      ingest_disposition, allowed_methods, terms_url, terms_hash, terms_reviewed_by, terms_reviewed_at, terms_recheck_at)
    values (p_slug, coalesce(p_name, 'Td Src ' || p_slug), 'https://www.' || p_host || '/', array[p_host, 'www.' || p_host], 'ics', p_class::public.source_class,
            p_trust::public.source_trust, true, '24h', 'permitted', array['feed'], 'https://example.test/terms',
            repeat('a', 64), 'test', now(), now() + interval '30 days')
    returning id into v_id;
  insert into pg_temp.ids values ('src:' || p_slug, v_id);
  return v_id;
end $$;
-- one listing through the real ingest path (key = name || '#'); registers ids[name] = the event the listing landed in
create function pg_temp.putx(p_name text, p_slug text, p_title text, p_day int, p_hhmm text default '19:00', p_venue int default 1,
                             p_ticket text default null, p_price numeric default null, p_cancelled boolean default false) returns uuid
language plpgsql as $$
declare v jsonb := pg_temp.vi(p_venue); it jsonb; v_id uuid;
begin
  it := pg_temp.item(p_name || '#', p_title, pg_temp.iso(p_day, p_hhmm), pg_temp.iso(p_day, p_hhmm, 120), v ->> 'name', v ->> 'addr',
                     (v ->> 'lat')::double precision, (v ->> 'lng')::double precision);
  if p_ticket is not null then it := jsonb_set(it, '{0,facts,ticket_url}', to_jsonb(p_ticket)); end if;
  if p_price is not null then it := jsonb_set(jsonb_set(it, '{0,facts,price_kind}', '"paid"'), '{0,facts,price_min}', to_jsonb(p_price)); end if;
  if p_cancelled then it := jsonb_set(it, '{0,facts,cancelled}', 'true'); end if;
  perform pg_temp.apply(p_slug, it);
  v_id := pg_temp.ev(p_slug, p_name || '#');
  insert into pg_temp.ids values (p_name, v_id) on conflict (k) do update set id = excluded.id;
  return v_id;
end $$;
-- a request through the real takedown_ingest, registered under a name; the sender fills envelope_from, header_from and from_domain
create temp table rids (k text primary key, id bigint);
create function pg_temp.rq(p_k text, p_n int, p_sender text default 'sender@example.org') returns bigint language plpgsql as $$
declare v_id bigint;
begin
  perform pg_temp.ing(pg_temp.pl(p_n, jsonb_build_object('envelope_from', p_sender, 'header_from', p_sender, 'from_domain', 'x.test')));
  v_id := pg_temp.rid(p_n);
  insert into pg_temp.rids values (p_k, v_id);
  return v_id;
end $$;
create function pg_temp.r(p_k text) returns bigint language sql as $$ select id from pg_temp.rids where k = p_k $$;
-- the autopilot switch: on = enabled + live, off = disabled + dry_run
create function pg_temp.live(p_on boolean) returns void language sql as $$
  update private.autopilot_control set enabled = p_on, mode = case when p_on then 'live' else 'dry_run' end, changed_at = now() where id $$;
-- names -> 'array[uuid,...]::uuid[]'
create function pg_temp.uarr(p_names text[]) returns text language sql as $$
  select 'array[' || coalesce(string_agg(quote_literal(pg_temp.id(n)), ',' order by o), '') || ']::uuid[]' from unnest(p_names) with ordinality t(n, o) $$;
-- a mutator call as text (an error comes back as 'ERR:...')
create function pg_temp.hide(p_k text, p_names text[], p_by text) returns text language sql as $$
  select pg_temp.v('postgres', format('private.takedown_hide(%s, %s, %L)', pg_temp.r(p_k), pg_temp.uarr(p_names), p_by)) $$;
create function pg_temp.stop(p_k text, p_src text, p_by text) returns text language sql as $$
  select pg_temp.v('postgres', format('private.takedown_stop_source(%s, %L::uuid, %L)', pg_temp.r(p_k), pg_temp.id('src:' || p_src), p_by)) $$;
create function pg_temp.undo(p_k text, p_by text default 'owner') returns text language sql as $$
  select pg_temp.v('postgres', format('private.takedown_undo(%s, %L)', pg_temp.r(p_k), p_by)) $$;
create function pg_temp.fix(p_k text, p_ev text, p_patch jsonb, p_expected jsonb, p_by text default 'owner') returns text language sql as $$
  select pg_temp.v('postgres', format('private.takedown_fix(%s, %L::uuid, %L::jsonb, %L::jsonb, %L)', pg_temp.r(p_k), pg_temp.id(p_ev), p_patch::text, p_expected::text, p_by)) $$;
-- the 'result' of a mutator answer, or its raw text when it is an error
create function pg_temp.res(p_t text) returns text language sql as $$ select coalesce(pg_temp.jb(p_t) ->> 'result', 'RAW:' || left(p_t, 160)) $$;
-- a value of an answer by path ('<absent>' when the path is missing, 'RAW:<text>' when the answer is not JSON, e.g. an error)
create function pg_temp.jp(p_t text, p_path text[]) returns text language sql as $$
  select case when pg_temp.jb(p_t) is null then 'RAW:' || left(p_t, 120) else coalesce(pg_temp.jb(p_t) #>> p_path, '<absent>') end $$;
-- a uuid array under `key` of an answer, as the sorted fixture names ('' when empty, '<none>' when the answer is not JSON)
create function pg_temp.names(p_t text, p_key text) returns text language sql as $$
  select case when pg_temp.jb(p_t) is null then 'RAW:' || left(p_t, 120) when jsonb_typeof(pg_temp.jb(p_t) -> p_key) <> 'array' then '<none>'
              else coalesce((select string_agg(i.k, ',' order by i.k) from jsonb_array_elements_text(pg_temp.jb(p_t) -> p_key) u join pg_temp.ids i on i.id::text = u), '') end $$;
-- "status|status_by_admin|reject_reason" of a fixture event
create function pg_temp.es(p_name text) returns text language sql as $$
  select pg_temp.q(format($f$(select e.status::text || '|' || e.status_by_admin::text || '|' || coalesce(e.reject_reason, '<null>') from public.events e where e.id = %L)$f$, pg_temp.id(p_name))) $$;
-- md5 over the full rows of some fixture events (updated_at left out)
create function pg_temp.evsnap(p_names text[]) returns text language sql as $$
  select pg_temp.q(format($f$(select coalesce(md5(string_agg((to_jsonb(e) - 'updated_at')::text, '|' order by e.id)), '-') from public.events e where e.id = any (%s))$f$, pg_temp.uarr(p_names))) $$;
-- number of takedown_actions rows of a request (optionally of a kind / actor)
create function pg_temp.na(p_k text, p_kind text default null, p_actor text default null) returns text language sql as $$
  select pg_temp.q(format($f$(select count(*) from private.takedown_actions a where a.request_id = %s and (%L::text is null or a.kind = %L) and (%L::text is null or a.actor = %L))$f$,
    pg_temp.r(p_k), p_kind, p_kind, p_actor, p_actor)) $$;
-- status journal rows of a fixture event by one decided_by
create function pg_temp.jc(p_name text, p_by text) returns text language sql as $$
  select pg_temp.q(format($f$(select count(*) from public.event_changes c where c.event_id = %L and c.field = 'status' and c.decided_by = %L)$f$, pg_temp.id(p_name), p_by)) $$;
-- the status journal's newest row of a fixture event
create function pg_temp.jlast(p_name text) returns text language sql as $$
  select pg_temp.q(format($f$(select c.decided_by || '|' || c.new_value::text from public.event_changes c where c.event_id = %L and c.field = 'status' order by c.at desc, c.id desc limit 1)$f$, pg_temp.id(p_name))) $$;
-- request columns
create function pg_temp.rcol(p_k text, p_cols text) returns text language sql as $$
  select pg_temp.q(format($f$(select concat_ws('|', %s) from private.takedown_requests where id = %s)$f$, p_cols, pg_temp.r(p_k))) $$;
-- the fixture event's open / closed cards by kind
create function pg_temp.cards(p_name text, p_kind text, p_status text) returns text language sql as $$
  select pg_temp.q(format($f$(select count(*) from public.review_cards c where c.kind = %L and c.status = %L and (c.event_id = %L or c.other_event_id = %L))$f$,
    p_kind, p_status, pg_temp.id(p_name), pg_temp.id(p_name))) $$;

select pg_temp.mk_admin();
create function pg_temp.admin_uid() returns text language sql as $$ select 'e1500000-0000-4000-a000-000000000001'::text $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- (0) Objects exist (TDD: these fail first, one assertion each)
-- ---------------------------------------------------------------------------------------------------------------------
select has_table('private', 'takedown_actions', 'AC-T2-06 table private.takedown_actions exists');
select pg_temp.eq($$(select count(*) from pg_class c where c.oid = to_regclass('private.takedown_actions') and c.relrowsecurity and c.relforcerowsecurity)$$, '1',
  'AC-T2 takedown_actions has RLS enabled and forced');
select pg_temp.eq($$(select (count(*) = 0 and to_regclass('private.takedown_actions') is not null)::text from pg_policy where polrelid = to_regclass('private.takedown_actions'))$$, 'true', 'AC-T2 ... and no policies (the table exists)');
select pg_temp.eq($$(select count(*) from pg_class c
     cross join (values ('anon'), ('authenticated'), ('service_role')) r(role)
     cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
    where c.oid = to_regclass('private.takedown_actions') and has_table_privilege(r.role, c.oid, p.priv))
   + (select count(*) from pg_attribute a cross join (values ('anon'), ('authenticated'), ('service_role')) r(role)
    where a.attrelid = to_regclass('private.takedown_actions') and a.attnum > 0 and not a.attisdropped
      and (has_column_privilege(r.role, a.attrelid, a.attnum, 'SELECT') or has_column_privilege(r.role, a.attrelid, a.attnum, 'INSERT')))
   + (select count(*) from (values ('anon'), ('authenticated'), ('service_role')) r(role)
    where has_sequence_privilege(r.role, pg_get_serial_sequence('private.takedown_actions', 'id'), 'USAGE'))$$, '0',
  'AC-T2 anon, authenticated and service_role have no table, column or sequence privilege on takedown_actions');
select pg_temp.eq($$(select (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private'
    and p.proname in ('apply_event_patch', 'takedown_runner_ok', 'takedown_hide', 'takedown_stop_source', 'takedown_fix', 'takedown_same', 'takedown_undo',
                      'takedown_site_expect', 'takedown_record_issue', 'takedown_resolve_events', 'takedown_resolve_source', 'takedown_relist_check'))::text
   || '|' || (select string_agg(p.proname, ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private'
    and p.proname in ('takedown_hide', 'takedown_stop_source', 'takedown_fix', 'takedown_undo', 'takedown_record_issue') and p.prosecdef)
   || '|' || (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private'
    and p.proname in ('apply_event_patch', 'takedown_runner_ok', 'takedown_hide', 'takedown_stop_source', 'takedown_fix', 'takedown_same', 'takedown_undo',
                      'takedown_site_expect', 'takedown_record_issue', 'takedown_resolve_events', 'takedown_resolve_source', 'takedown_relist_check')
      and 'search_path=""' = any (p.proconfig))::text)$$,
  '12|takedown_fix,takedown_hide,takedown_record_issue,takedown_stop_source,takedown_undo|12',
  'AC-T2 the twelve T2 functions exist, exactly the five mutators are security definer, all twelve pin search_path');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join (values ('anon'), ('authenticated'), ('service_role'), ('public')) r(role)
    where n.nspname = 'private' and p.proname in ('apply_event_patch', 'takedown_runner_ok', 'takedown_hide', 'takedown_stop_source', 'takedown_fix', 'takedown_same', 'takedown_undo',
                      'takedown_site_expect', 'takedown_record_issue', 'takedown_resolve_events', 'takedown_resolve_source', 'takedown_relist_check')
      and has_function_privilege(r.role, p.oid, 'EXECUTE'))::text || '|' || (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private'
    and p.proname in ('apply_event_patch', 'takedown_runner_ok', 'takedown_hide', 'takedown_stop_source', 'takedown_fix', 'takedown_same', 'takedown_undo',
                      'takedown_site_expect', 'takedown_record_issue', 'takedown_resolve_events', 'takedown_resolve_source', 'takedown_relist_check'))::text$$, '0|12',
  'AC-T2 none of the twelve T2 functions is executable by anon, authenticated, service_role or PUBLIC (0 executable | 12 exist)');
select pg_temp.eq($$(select string_agg(p.proname || ':' || p.prosecdef::text, ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'admin_update_event')$$, 'admin_update_event:true', 'AC-T2-10 public.admin_update_event is still one security definer function');
select pg_temp.eq($$(select has_function_privilege('authenticated', 'public.admin_update_event(uuid, jsonb)', 'EXECUTE')::text || '|' || has_function_privilege('anon', 'public.admin_update_event(uuid, jsonb)', 'EXECUTE')::text
   || '|' || has_function_privilege('service_role', 'public.admin_update_event(uuid, jsonb)', 'EXECUTE')::text || '|' || has_function_privilege('public', 'public.admin_update_event(uuid, jsonb)', 'EXECUTE')::text)$$,
  'true|false|false|false', 'AC-T2-10 admin_update_event keeps its grant: authenticated only');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like 'takedown%' or p.proname like 'svc\_takedown%'))$$, '0',
  'AC-T2 T2 adds no function to the public schema');

-- ---------------------------------------------------------------------------------------------------------------------
-- Fixtures. Every listing goes through the real ingest path; event days are Pacific-today offsets 30+, so no sweep or lifecycle rule
-- touches them. Titles differ a lot, and nearly every event has its own day, so nothing clusters or raises a duplicate card by accident.
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.mksrc('td-org', 'organizer', 'auto', 'org.example.test');
select pg_temp.mksrc('td-com', 'community', 'auto', 'com.example.test');
select pg_temp.mksrc('td-agg', 'aggregator', 'review', 'agg.example.test');
select pg_temp.mksrc('td-org2', 'organizer', 'auto', 'stop-org.example.test');
select pg_temp.mksrc('td-dmo', 'dmo', 'auto', 'dmo.example.test');
select pg_temp.mksrc('td-big', 'organizer', 'auto', 'big.example.test');
select pg_temp.mksrc('td-nbh', 'organizer', 'auto', 'nbh.example.test');
select pg_temp.mksrc('td-run1', 'organizer', 'auto', 'run1.example.test');
select pg_temp.mksrc('td-run2', 'organizer', 'auto', 'run2.example.test');
select pg_temp.mksrc('td-lapse', 'organizer', 'auto', 'lapse.example.test');
select pg_temp.mksrc('td-oo', 'organizer', 'auto', 'oo.example.test');
select pg_temp.mksrc('td-g1', 'organizer', 'auto', 'g1.example.test');
select pg_temp.mksrc('td-rl', 'organizer', 'auto', 'rl.example.test');
select pg_temp.mksrc('td-bulk', 'organizer', 'auto', 'bulk.example.test');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T2-12: resolvers (read-only; fixtures are their own)
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.slug(p_name text) returns text language sql as $$ select e.slug from public.events e where e.id = pg_temp.id(p_name) $$;
create function pg_temp.rev(p_slugs text[], p_hints jsonb) returns text language sql as $$
  select pg_temp.v('postgres', format('private.takedown_resolve_events(%L::text[], %L::jsonb)', p_slugs, p_hints::text)) $$;
create function pg_temp.rsrc(p_hosts text[], p_name text) returns text language sql as $$
  select pg_temp.v('postgres', format('private.takedown_resolve_source(%L::text[], %L)', p_hosts, p_name)) $$;
-- a jsonb array of objects as 'a:b:c|...' (the listed keys, in order) sorted by the first key; '<none>' when the answer is not JSON
create function pg_temp.flat(p_t text, p_key text, p_keys text[]) returns text language sql as $$
  select case when pg_temp.jb(p_t) is null then 'RAW:' || left(p_t, 120) when jsonb_typeof(pg_temp.jb(p_t) -> p_key) <> 'array' then '<none>'
              else coalesce((select string_agg((select string_agg(coalesce(o ->> k, '<null>'), ':' order by kk) from unnest(p_keys) with ordinality u(k, kk)), '|' order by o ->> p_keys[1])
                               from jsonb_array_elements(pg_temp.jb(p_t) -> p_key) o), '') end $$;

select pg_temp.putx('q1', 'td-org', 'Quince Lantern Festival', 60);
select pg_temp.putx('qh', 'td-org', 'Hollow Bagpipe Retreat', 62, '19:00', 1, 'https://tix.hosttest.example.test/hollow');
select pg_temp.putx('qz', 'td-org', 'Zinnia Sundial Assembly', 63);
select pg_temp.putx('cj1', 'td-org', 'Cedar Jazz Evening', 61);
select pg_temp.putx('cj2', 'td-org', 'Cedar Jazz Evenings', 61, '19:00', 2);
select pg_temp.putx('qs', 'td-org', 'Basil Orchard Social', 64, '18:00', 1);
select pg_temp.putx('ql', 'td-org', 'Mulberry Harbor Hours', 64, '18:00', 2);
update public.events set created_at = now() - interval '3 days' where id = pg_temp.id('qs');
update public.events set status = 'hidden', status_by_admin = true where id = pg_temp.id('qz');
select is(pg_temp.x('postgres', format($$select private.merge_events(%L, %L, 'rule:dedupe_guard', 't51 merge')$$, pg_temp.id('qs'), pg_temp.id('ql'))), 'OK', 'fixture: ql is merged into qs');
select is(pg_temp.es('q1') || ' ' || pg_temp.es('qs') || ' ' || (select (merged_into = pg_temp.id('qs'))::text from public.events where id = pg_temp.id('ql')) || ' ' || pg_temp.es('qz'),
  'published|false|<null> published|false|<null> true hidden|true|<null>', 'fixture: q1 and qs are published, ql is a merged loser of qs, qz is hidden');

select is(pg_temp.flat(pg_temp.rev(array[pg_temp.slug('q1'), pg_temp.slug('ql'), pg_temp.slug('qz'), 'zzz-unknown-abc123'], '[]'::jsonb), 'linked', array['slug', 'event_slug', 'status', 'live']),
  (select string_agg(x, '|' order by x) from (values
     (pg_temp.slug('q1') || ':' || pg_temp.slug('q1') || ':published:true'),
     (pg_temp.slug('ql') || ':' || pg_temp.slug('qs') || ':published:true'),
     (pg_temp.slug('qz') || ':' || pg_temp.slug('qz') || ':hidden:false')) v(x)),
  'AC-T2-12 a slug resolves to its event; a merged slug to its survivor; a hidden slug is live:false');
select is(pg_temp.jp(pg_temp.rev(array[pg_temp.slug('ql')], '[]'::jsonb), array['linked', '0', 'event_id']), pg_temp.id('qs')::text, 'AC-T2-12 ... the merged slug''s event_id is the survivor''s id');
select is(pg_temp.jp(pg_temp.rev(array[pg_temp.slug('q1'), 'zzz-unknown-abc123'], '[]'::jsonb), array['unknown']), '["zzz-unknown-abc123"]', 'AC-T2-12 an unknown slug is listed under unknown');
select is(pg_temp.flat(pg_temp.rev(array[]::text[], jsonb_build_array(
      jsonb_build_object('idx', 0, 'title_hint', 'Quince Lantern Festival', 'date_hint', pg_temp.d(60)::text),
      jsonb_build_object('idx', 3, 'host', 'tix.hosttest.example.test', 'date_hint', pg_temp.d(62)::text),
      jsonb_build_object('idx', 4, 'title_hint', 'Quince Lantern Festival', 'date_hint', pg_temp.d(61)::text))),
    'proposals', array['idx', 'how', 'event_slug']),
  '0:title:' || pg_temp.slug('q1') || '|3:host:' || pg_temp.slug('qh') || '|4:title:' || pg_temp.slug('q1'),
  'AC-T2-12 a trigram title match within one day is a proposal (same day, +1 day); a host match on the day is a proposal with how host');
select is(pg_temp.jp(pg_temp.rev(array[]::text[], jsonb_build_array(
      jsonb_build_object('idx', 1, 'title_hint', 'Cedar Jazz Evening', 'date_hint', pg_temp.d(61)::text),
      jsonb_build_object('idx', 2, 'title_hint', 'Nonexistent Gala', 'date_hint', pg_temp.d(60)::text),
      jsonb_build_object('idx', 5, 'title_hint', 'Quince Lantern Festival', 'date_hint', pg_temp.d(63)::text))), array['ambiguous']), '[1]',
  'AC-T2-12 two matching events make the hint ambiguous');
select is(pg_temp.jp(pg_temp.rev(array[]::text[], jsonb_build_array(
      jsonb_build_object('idx', 1, 'title_hint', 'Cedar Jazz Evening', 'date_hint', pg_temp.d(61)::text),
      jsonb_build_object('idx', 2, 'title_hint', 'Nonexistent Gala', 'date_hint', pg_temp.d(60)::text),
      jsonb_build_object('idx', 5, 'title_hint', 'Quince Lantern Festival', 'date_hint', pg_temp.d(63)::text))), array['none']), '[2, 5]',
  'AC-T2-12 no match, or a match two days away, is none');
select is(pg_temp.jp(pg_temp.rev(array[]::text[], jsonb_build_array(
      jsonb_build_object('idx', 1, 'title_hint', 'Cedar Jazz Evening', 'date_hint', pg_temp.d(61)::text))), array['proposals']), '[]', 'AC-T2-12 ... and an ambiguous hint adds no proposal');

-- sources: host, name, trigram
select pg_temp.mksrc('td-r1', 'organizer', 'auto', 'r1-host.example.test', 'Td Name Exact Source');
select pg_temp.mksrc('td-r2', 'venue', 'auto', 'dup-host.example.test');
select pg_temp.mksrc('td-r3', 'venue', 'auto', 'dup-host.example.test');
select pg_temp.mksrc('td-r4', 'organizer', 'auto', 'cdn.r4.example.test', 'Td Home Only Source');
select pg_temp.mksrc('td-n1', 'organizer', 'auto', 'n1.example.test', 'Harvest Moon Farm Stand');
select pg_temp.mksrc('td-n2', 'organizer', 'auto', 'n2.example.test', 'Harvest Moon Farm Stands');
select pg_temp.mksrc('td-n3', 'organizer', 'auto', 'n3.example.test', 'Quartz Ridge Gallery');
select pg_temp.mksrc('td-n4', 'organizer', 'auto', 'n4.example.test', 'Zinc Lagoon Orchestra');
update public.sources set homepage_url = 'https://home-only.example.test/events' where slug = 'td-r4';
select pg_temp.putx('r1a', 'td-r1', 'Ferrous Lamp Lighting', 65);
select pg_temp.putx('r1b', 'td-r1', 'Gentian Ladder Race', 66);
select pg_temp.putx('r1c', 'td-r1', 'Heron Tuba Concert', 67);
update public.source_events set source_status = 'gone', needs_cluster = false
  where source_id = pg_temp.id('src:td-r1') and cluster_id = pg_temp.id('r1c');
select is(pg_temp.flat('{"x":[' || pg_temp.rsrc(array['www.r1-host.example.test'], null) || ']}', 'x', array['how', 'slug', 'class', 'live_events', 'enabled']),
  'host:td-r1:organizer:2:true', 'AC-T2-12 a source is found by exact host (www. stripped), with its class, live event count (the gone row does not count) and enabled flag');
select is(pg_temp.jp(pg_temp.rsrc(array['r1-host.example.test'], null), array['source_id']), pg_temp.id('src:td-r1')::text, 'AC-T2-12 ... source_id is the source''s id');
select is(pg_temp.jp(pg_temp.rsrc(array['home-only.example.test'], null), array['how']), 'host', 'AC-T2-12 the host of the homepage_url counts even when allowed_hosts does not list it');
select is(pg_temp.jp(pg_temp.rsrc(array['dup-host.example.test'], null), array['how']), 'none', 'AC-T2-12 a host on two sources identifies none');
select is(pg_temp.jp(pg_temp.rsrc(array['dup-host.example.test'], 'td name exact source'), array['how']) || ':' || (pg_temp.jp(pg_temp.rsrc(array['dup-host.example.test'], 'td name exact source'), array['slug'])),
  'name:td-r1', 'AC-T2-12 a source name matches exactly, case-insensitively (how name), when no host decides');
select is(pg_temp.jp(pg_temp.rsrc(array[]::text[], 'Harvest Moon Farmstand'), array['how']), 'ambiguous',
  'AC-T2-12 two names within 0.15 trigram similarity of each other are ambiguous');
select is(pg_temp.jp(pg_temp.rsrc(array[]::text[], 'Quartz Ridge Galery'), array['how']) || ':' || (pg_temp.jp(pg_temp.rsrc(array[]::text[], 'Quartz Ridge Galery'), array['slug'])),
  'name:td-n3', 'AC-T2-12 one name leading the next by 0.15 or more with similarity >= 0.6 wins (how name)');
select is(pg_temp.jp(pg_temp.rsrc(array['unknown-host.example.test'], 'Zzz Nothing Here'), array['how']), 'none', 'AC-T2-12 nothing matches -> none');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T2-06: takedown_hide (owner)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.putx('h1', 'td-org', 'Marmot Parade', 30);
select pg_temp.putx('dupo', 'td-org', 'Lantern Regatta', 30);
select pg_temp.putx('dupo2', 'td-org', 'Gadget Swap Meet', 30);
select pg_temp.putx('ms', 'td-org', 'Nimbus Yoga Hour', 33);
select pg_temp.putx('ml', 'td-org', 'Zephyr Kite Gathering', 33, '19:00', 2);
select pg_temp.putx('hid0', 'td-org', 'Velvet Tractor Pull', 34);
update public.events set created_at = now() - interval '3 days' where id = pg_temp.id('ms');
select is(pg_temp.x('postgres', format($$select private.merge_events(%L, %L, 'rule:dedupe_guard', 't51 merge')$$, pg_temp.id('ms'), pg_temp.id('ml'))), 'OK', 'fixture: ml is merged into ms');
update public.events set status = 'hidden', status_by_admin = true, reject_reason = 'hidden by hand' where id = pg_temp.id('hid0');
insert into public.review_cards (kind, event_id) values ('event', pg_temp.id('h1'));
insert into public.review_cards (kind, event_id) values ('event', pg_temp.id('dupo'));
insert into public.review_cards (kind, event_id, other_event_id) values ('possible_duplicate', pg_temp.id('h1'), pg_temp.id('dupo'));
insert into public.review_cards (kind, event_id, other_event_id) values ('possible_duplicate', pg_temp.id('dupo2'), pg_temp.id('h1'));
select is(pg_temp.es('h1') || ' ' || pg_temp.es('ms') || ' ' || pg_temp.es('hid0') || ' ' || pg_temp.cards('h1', 'event', 'open') || pg_temp.cards('h1', 'possible_duplicate', 'open') || pg_temp.cards('dupo', 'event', 'open'),
  'published|false|<null> published|false|<null> hidden|true|hidden by hand 121', 'fixture: h1 and ms are published, hid0 is hand-hidden; h1 has one event card and two duplicate cards, dupo one event card');
select pg_temp.rq('R1', 101);
select is(pg_temp.rcol('R1', $$state, kind, coalesce(site_state, '<null>'), site_drop::text$$), 'new|unclassified|<null>|0', 'fixture: request R1 starts new, no site state, site_drop 0');
select is(pg_temp.na('R1'), '0', 'AC-T2-06 R1 has no action rows before any call');

create temp table _h1 as select pg_temp.hide('R1', array['h1'], 'owner') as t;
select is(pg_temp.res((select t from _h1)), 'ok', 'AC-T2-06 owner takedown_hide of a published event -> result ok');
select is(pg_temp.names((select t from _h1), 'hidden') || '|' || pg_temp.names((select t from _h1), 'already') || '|' || pg_temp.jp((select t from _h1), array['drop']), 'h1||1',
  'AC-T2-06 ... hidden [h1], already [], drop 1');
select is(pg_temp.es('h1'), 'hidden|true|takedown #' || pg_temp.r('R1'), 'AC-T2-06 the event is hidden, status_by_admin true, reject_reason ''takedown #N''');
select is(pg_temp.jc('h1', 'rule:takedown_hide'), '1', 'AC-T2-06 one event_changes status row decided_by rule:takedown_hide');
select is(pg_temp.jlast('h1'), 'rule:takedown_hide|"hidden"', 'AC-T2-06 ... and it is the newest status row, new value "hidden"');
select is(pg_temp.cards('h1', 'event', 'open') || pg_temp.cards('h1', 'possible_duplicate', 'open') || '|' || pg_temp.cards('h1', 'event', 'closed') || pg_temp.cards('h1', 'possible_duplicate', 'closed'),
  '00|12', 'AC-T2-06 its open event card and both open possible-duplicate cards (event side and other side) are closed');
select is(pg_temp.q(format($f$(select count(*) from public.review_cards c where c.status = 'closed' and c.decision = 'takedown' and c.reason = 'takedown #' || %s
   and c.decided_at is not null and (c.event_id = %L or c.other_event_id = %L))$f$, pg_temp.r('R1'), pg_temp.id('h1'), pg_temp.id('h1'))), '3',
  'AC-T2-06 ... as decision takedown, reason ''takedown #N'', decided_at set');
select is(pg_temp.cards('dupo', 'event', 'open'), '1', 'AC-T2-06 an unrelated open card of the neighbouring event stays open');
select is(pg_temp.q(format($f$(select a.actor || '|' || a.kind || '|' || a.rule || '|' || (a.day = (now() at time zone 'America/Los_Angeles')::date)::text || '|' || a.target
   from private.takedown_actions a where a.request_id = %s)$f$, pg_temp.r('R1'))), 'owner|hide_event|takedown_hide|true|' || pg_temp.id('h1')::text,
  'AC-T2-06 one action: owner, hide_event, takedown_hide, Pacific day, target the event id');
select is(pg_temp.q(format($f$(select (a.prev ->> 'status') || '|' || (a.prev -> 'reject_reason')::text || '|' || (a.prev ->> 'status_by_admin') || '|' || (a.new ->> 'status')
   from private.takedown_actions a where a.request_id = %s)$f$, pg_temp.r('R1'))), 'published|null|false|hidden', 'AC-T2-06 ... prev holds status, reject_reason (null) and status_by_admin; new holds status hidden');
select is(pg_temp.q(format($f$(select (cardinality(a.closed_cards) = 3 and a.closed_cards <@ array(select c.id from public.review_cards c where c.status = 'closed' and c.decision = 'takedown'))::text
   from private.takedown_actions a where a.request_id = %s)$f$, pg_temp.r('R1'))), 'true', 'AC-T2-06 ... closed_cards lists exactly the three cards it closed');
select is(pg_temp.rcol('R1', $$site_state, site_drop::text$$), 'pending|1', 'AC-T2-06 the request is site_state pending with site_drop 1');

create temp table _h2 as select pg_temp.hide('R1', array['ml', 'hid0'], 'owner') as t;
select is(pg_temp.res((select t from _h2)) || '|' || pg_temp.names((select t from _h2), 'hidden') || '|' || pg_temp.names((select t from _h2), 'already') || '|' || pg_temp.jp((select t from _h2), array['drop']),
  'ok|ms|hid0|1', 'AC-T2-06 a merged loser id hides its survivor (hidden [ms]); an already hidden id lands in already; drop counts the survivor');
select is(pg_temp.es('ms') || ' ' || pg_temp.es('hid0'), 'hidden|true|takedown #' || pg_temp.r('R1') || ' hidden|true|hidden by hand',
  'AC-T2-06 ... the survivor is hidden, the already-hidden event is untouched (its own reason kept)');
select is(pg_temp.na('R1', 'hide_event') || '|' || pg_temp.rcol('R1', $$site_drop::text$$), '2|2', 'AC-T2-06 only live events get an action row (2), and site_drop adds up (2)');
create temp table _h3 as select pg_temp.hide('R1', array['h1'], 'owner') as t;
select is(pg_temp.res((select t from _h3)) || '|' || pg_temp.names((select t from _h3), 'hidden') || '|' || pg_temp.names((select t from _h3), 'already') || '|' || pg_temp.jp((select t from _h3), array['drop']) || '|' || pg_temp.na('R1', 'hide_event'),
  'ok||h1|0|2', 'AC-T2-06 hiding an event that is already hidden again changes nothing (already [h1], drop 0, still 2 actions)');
select ok(pg_temp.refused(pg_temp.hide('R1', array['h1'], 'cc')), 'AC-T2-06 p_by other than runner/owner -> 22023');
select ok(pg_temp.refused(pg_temp.v('postgres', format('private.takedown_hide(%s, array[]::uuid[], ''owner'')', pg_temp.r('R1')))), 'AC-T2-06 an empty event list -> 22023');
select ok(pg_temp.refused(pg_temp.v('postgres', format('private.takedown_hide(%s, (select array_agg(gen_random_uuid()) from generate_series(1, 26)), ''owner'')', pg_temp.r('R1')))), 'AC-T2-06 26 events -> 22023 (the limit is 25)');
select is(pg_temp.res(pg_temp.v('postgres', format('private.takedown_hide(%s, %s, ''owner'')', 999999999, pg_temp.uarr(array['h1'])))), 'no_request', 'AC-T2-06 an unknown request -> no_request');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T2-07: the runner's switch and caps (3 per sender and 10 per Pacific day for hide; the owner bypasses both)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.putx('c' || i, 'td-bulk', (array['Quasar Choir Night', 'Fjord Chess Open', 'Ember Bake Sale', 'Saffron Poetry Slam', 'Tundra Quilt Show', 'Orchid Dog Wash',
  'Plover Film Club', 'Walnut Kite Day', 'Birch Canoe Derby', 'Pumice Trivia Hour', 'Sorrel Moth Parade', 'Juniper Anvil Fair', 'Lupine Bell Ringing'])[i], 44 + i)
  from generate_series(1, 13) i;
select is((select count(*)::text from pg_temp.ids i join public.events e on e.id = i.id where i.k ~ '^c[0-9]+$' and e.status = 'published'), '13', 'fixture: c1..c13 are 13 distinct published events');
select pg_temp.rq('Rc1', 111, 'cap1@x.test');
select pg_temp.rq('Rc1b', 116, 'CAP1@X.test');
select pg_temp.rq('Rc2', 112, 'cap2@x.test');
select pg_temp.rq('Rc3', 113, 'cap3@x.test');
select pg_temp.rq('Rc4', 114, 'cap4@x.test');
select pg_temp.live(false);
create temp table _off_before as select pg_temp.evsnap(array['c1']) as ev, pg_temp.na('Rc1') as n;
select is(pg_temp.res(pg_temp.hide('Rc1', array['c1'], 'runner')), 'off', 'AC-T2-07 runner hide with the switch off -> off');
select pg_temp.x('postgres', $$update private.autopilot_control set enabled = true, mode = 'dry_run', changed_at = now() where id$$);
select is(pg_temp.res(pg_temp.hide('Rc1', array['c1'], 'runner')), 'off', 'AC-T2-07 runner hide with the switch on but mode dry_run -> off');
select is((select (pg_temp.evsnap(array['c1']) = ev and n = '0' and pg_temp.na('Rc1') = '0' and ev <> '-')::text from _off_before), 'true', 'AC-T2-07 ... nothing changed: event row and action rows are as before');
select is(pg_temp.q($$(select takedown_runner_ok::text from (select private.takedown_runner_ok()) x(takedown_runner_ok))$$), 'false', 'AC-T2-07 takedown_runner_ok() is false for enabled + dry_run');
select pg_temp.live(true);
select is(pg_temp.q($$private.takedown_runner_ok()$$), 'true', 'AC-T2-07 takedown_runner_ok() is true for enabled + live');
select pg_temp.live(false);
select is(pg_temp.q($$private.takedown_runner_ok()$$), 'false', 'AC-T2-07 takedown_runner_ok() is false with the switch off');
select pg_temp.live(true);
create temp table _cap1 as select pg_temp.evsnap(array['c1', 'c2', 'c3', 'c4']) as ev;
select is(pg_temp.res(pg_temp.hide('Rc1', array['c1', 'c2', 'c3', 'c4'], 'runner')), 'cap_sender', 'AC-T2-07 a runner call of 4 events for one sender -> cap_sender');
select is((select (pg_temp.evsnap(array['c1', 'c2', 'c3', 'c4']) = ev and ev <> '-')::text from _cap1) || '|' || pg_temp.na('Rc1'), 'true|0', 'AC-T2-07 ... and nothing is hidden, no action written');
select is(pg_temp.res(pg_temp.hide('Rc1', array['c1', 'c2', 'c3'], 'runner')) || '|' || pg_temp.names(pg_temp.hide('Rc1', array['c1'], 'runner'), 'already'), 'ok|c1',
  'AC-T2-07 3 events for the sender are allowed (ok); asking again finds them already hidden');
select is(pg_temp.es('c1') || ' ' || pg_temp.es('c3') || ' ' || pg_temp.na('Rc1', 'hide_event', 'runner'), 'hidden|true|takedown #' || pg_temp.r('Rc1') || ' hidden|true|takedown #' || pg_temp.r('Rc1') || ' 3',
  'AC-T2-07 ... three events hidden, three runner hide_event actions');
select is(pg_temp.res(pg_temp.hide('Rc1', array['c4'], 'runner')), 'cap_sender', 'AC-T2-07 the 4th event of that sender on the Pacific day -> cap_sender');
select is(pg_temp.res(pg_temp.hide('Rc1b', array['c13'], 'runner')), 'cap_sender', 'AC-T2-07 the sender is compared lower-cased (CAP1@X.test is the same sender)');
select is(pg_temp.res(pg_temp.hide('Rc2', array['c5', 'c6', 'c7'], 'runner')) || '|' || pg_temp.res(pg_temp.hide('Rc3', array['c8', 'c9', 'c10'], 'runner')), 'ok|ok',
  'AC-T2-07 two other senders hide 3 each (9 events on the day)');
select is(pg_temp.res(pg_temp.hide('Rc4', array['c11'], 'runner')), 'ok', 'AC-T2-07 the 10th event of the day is allowed');
select is(pg_temp.res(pg_temp.hide('Rc4', array['c12'], 'runner')), 'cap_day', 'AC-T2-07 the 11th event of the day -> cap_day');
select is(pg_temp.es('c12'), 'published|false|<null>', 'AC-T2-07 ... and c12 is untouched');
select pg_temp.live(false);
select is(pg_temp.res(pg_temp.hide('Rc4', array['c12', 'c4'], 'owner')) || '|' || pg_temp.names(pg_temp.hide('Rc4', array['c12', 'c4'], 'owner'), 'already'), 'ok|c12,c4',
  'AC-T2-07 the owner bypasses both caps and the switch (switch off, past the day cap)');
select is(pg_temp.na('Rc4', 'hide_event', 'owner'), '2', 'AC-T2-07 ... as two owner actions, which the runner caps do not count');
select pg_temp.live(true);
select pg_temp.rq('Rc5', 115, 'cap5@x.test');
select pg_temp.putx('c14', 'td-bulk', 'Mica Sundae Social', 58);
select is(pg_temp.res(pg_temp.hide('Rc5', array['c14'], 'runner')), 'cap_day', 'AC-T2-07 owner actions do not free or take runner capacity: the day is still full for another sender');
select pg_temp.live(false);

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T2-08: stops (owner; then the runner's refusals)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.putx('so', 'td-org2', 'Maple Barn Dance', 70);
select pg_temp.putx('sh', 'td-org2', 'Granite Trivia Night', 71, '19:00', 1, 'https://stop-org.example.test/t/granite');
select pg_temp.putx('sh_c', 'td-com', 'Granite Trivia Night', 71, '19:00', 1, 'https://com.example.test/t/granite');
select pg_temp.putx('ao', 'td-agg', 'Jasper Puppet Show', 72);
select pg_temp.putx('ash', 'td-agg', 'Cobalt Pie Contest', 73, '19:00', 1, 'https://agg.example.test/t/cobalt');
select pg_temp.putx('ash_c', 'td-com', 'Cobalt Pie Contest', 73, '19:00', 1, 'https://com.example.test/t/cobalt');
select is(pg_temp.id('sh') = pg_temp.id('sh_c') and pg_temp.id('ash') = pg_temp.id('ash_c') and pg_temp.id('so') <> pg_temp.id('sh') and pg_temp.id('ao') <> pg_temp.id('ash'), true,
  'fixture: the organizer''s and the aggregator''s shared events each hold two listings; the sole events one');
select is(pg_temp.es('so') || ' ' || pg_temp.es('sh') || ' ' || pg_temp.es('ao') || ' ' || pg_temp.es('ash'),
  'published|false|<null> published|false|<null> pending|false|<null> published|false|<null>', 'fixture: so, sh and ash are published; ao (aggregator only) is pending');
select is((select ticket_url from public.events where id = pg_temp.id('ash')), 'https://agg.example.test/t/cobalt', 'fixture: the shared event''s ticket_url comes from the higher-priority aggregator listing');
select pg_temp.rq('Rso', 121);
select pg_temp.rq('Rsa', 122);
create temp table _stop_o as select pg_temp.stop('Rso', 'td-org2', 'owner') as t;
select is(pg_temp.res((select t from _stop_o)) || '|' || pg_temp.names((select t from _stop_o), 'hidden'), 'ok|sh,so', 'AC-T2-08 owner stop of an organizer source hides its sole-source and its shared event');
select is(pg_temp.es('so') || ' ' || pg_temp.es('sh'), 'hidden|true|takedown #' || pg_temp.r('Rso') || ' hidden|true|takedown #' || pg_temp.r('Rso'), 'AC-T2-08 ... both hidden by admin, with the request as reason');
select is(pg_temp.jc('so', 'rule:takedown_stop') || pg_temp.jc('sh', 'rule:takedown_stop') || pg_temp.jc('so', 'rule:takedown_hide'), '110', 'AC-T2-08 ... each journaled rule:takedown_stop (never takedown_hide)');
select is(pg_temp.q(format($f$(select enabled::text || '|' || opt_out::text from public.sources where id = %L)$f$, pg_temp.id('src:td-org2'))), 'false|true', 'AC-T2-08 the source is enabled false, opt_out true');
select is(pg_temp.q(format($f$(select string_agg(se.source_status || ':' || se.needs_cluster::text, ',' order by se.external_key) from public.source_events se where se.source_id = %L)$f$, pg_temp.id('src:td-org2'))),
  'gone:false,gone:false', 'AC-T2-08 ... and its source_events rows are gone, needs_cluster false');
select is(pg_temp.q(format($f$(select se.source_status from public.source_events se where se.source_id = %L and se.cluster_id = %L)$f$, pg_temp.id('src:td-com'), pg_temp.id('sh'))), 'live', 'AC-T2-08 another source''s listing of the shared event stays live');
select is(pg_temp.na('Rso', 'stop_source') || pg_temp.na('Rso', 'source_rows') || pg_temp.na('Rso', 'hide_event') || '|' || pg_temp.rcol('Rso', $$site_state, site_drop::text$$), '112|pending|2',
  'AC-T2-08 actions: one stop_source, one source_rows, two hide_event; the request is pending with site_drop 2');
select is(pg_temp.q(format($f$(select (a.prev ->> 'enabled') || '|' || (a.prev ->> 'opt_out') from private.takedown_actions a where a.request_id = %s and a.kind = 'stop_source')$f$, pg_temp.r('Rso'))), 'true|false',
  'AC-T2-08 the stop_source action records the source''s prior enabled and opt_out');
select is(pg_temp.q(format($f$(select jsonb_array_length(a.prev)::text || '|' || (select count(*) from jsonb_array_elements(a.prev) r where r ->> 'source_status' = 'live')::text
   from private.takedown_actions a where a.request_id = %s and a.kind = 'source_rows')$f$, pg_temp.r('Rso'))), '2|2', 'AC-T2-08 the source_rows action records both rows as they were (live)');

create temp table _stop_a as select pg_temp.stop('Rsa', 'td-agg', 'owner') as t;
select is(pg_temp.res((select t from _stop_a)) || '|' || pg_temp.names((select t from _stop_a), 'hidden') || '|' || pg_temp.names((select t from _stop_a), 'recomputed'), 'ok|ao|ash',
  'AC-T2-08 owner stop of an aggregator hides only its sole-source event and recomputes the shared one');
select is(pg_temp.es('ao') || ' ' || pg_temp.es('ash'), 'hidden|true|takedown #' || pg_temp.r('Rsa') || ' published|false|<null>', 'AC-T2-08 ... the shared event stays published');
select is((select ticket_url from public.events where id = pg_temp.id('ash')), 'https://com.example.test/t/cobalt', 'AC-T2-08 ... and its ticket_url now comes from the other source');
select is(pg_temp.jc('ao', 'rule:takedown_stop') || pg_temp.jc('ash', 'rule:takedown_stop'), '10', 'AC-T2-08 only the sole event has a takedown_stop journal row');
select is(pg_temp.q(format($f$(select enabled::text || '|' || opt_out::text from public.sources where id = %L)$f$, pg_temp.id('src:td-agg'))), 'false|true', 'AC-T2-08 the aggregator source is off and opted out');
select is(pg_temp.na('Rsa', 'recompute'), '1', 'AC-T2-08 a recompute action records the events it recomputed');

-- runner refusals (the switch is on)
select pg_temp.live(true);
select pg_temp.putx('dm', 'td-dmo', 'Plover Zither Hour', 74);
select pg_temp.putx('nb', 'td-nbh', 'Ironwood Quartet Night', 75);
select pg_temp.rq('Rdm', 131);
select pg_temp.rq('Rnb', 132);
select pg_temp.rq('Rbg', 133);
select pg_temp.x('postgres', format($$select private.takedown_update(%s, jsonb_build_object('resolved', jsonb_build_object('source', jsonb_build_object('how', 'host', 'source_id', %L))))$$, pg_temp.r('Rdm'), pg_temp.id('src:td-dmo')));
select pg_temp.x('postgres', format($$select private.takedown_update(%s, jsonb_build_object('resolved', jsonb_build_object('source', jsonb_build_object('how', 'host', 'source_id', %L))))$$, pg_temp.r('Rbg'), pg_temp.id('src:td-big')));
select is(pg_temp.res(pg_temp.stop('Rdm', 'td-dmo', 'runner')), 'wide_class', 'AC-T2-08 runner stop of a dmo source -> wide_class');
select is(pg_temp.q(format($f$(select enabled::text || '|' || opt_out::text || '|' || (select count(*) from public.source_events se where se.source_id = s.id and se.source_status = 'live')::text
   from public.sources s where s.id = %L)$f$, pg_temp.id('src:td-dmo'))) || '|' || pg_temp.es('dm'), 'true|false|1|published|false|<null>', 'AC-T2-08 ... nothing changed for the dmo source or its event');
select pg_temp.putx('big' || i, 'td-big', 'Big Fest ' || lpad(i::text, 2, '0'), 35 + i) from generate_series(1, 26) i;
select is((select count(*)::text from pg_temp.ids i join public.events e on e.id = i.id where i.k ~ '^big[0-9]+$' and e.status = 'published'), '26', 'fixture: td-big has 26 live events');
select is(pg_temp.res(pg_temp.stop('Rbg', 'td-big', 'runner')), 'too_wide', 'AC-T2-08 runner stop of an organizer source with 26 live events -> too_wide');
select is(pg_temp.q(format($f$(select enabled::text || '|' || opt_out::text from public.sources where id = %L)$f$, pg_temp.id('src:td-big'))) || '|' || pg_temp.na('Rbg'), 'true|false|0', 'AC-T2-08 ... nothing changed, no action written');

-- not_by_host: only {"source": {"how": "host", "source_id": <that source>}} lets a runner stop go through
create function pg_temp.set_resolved(p_k text, p_res jsonb) returns text language sql as $$
  select pg_temp.x('postgres', format('select private.takedown_update(%s, jsonb_build_object(''resolved'', %L::jsonb))', pg_temp.r(p_k), p_res::text)) $$;
create temp table _nb_before as select pg_temp.q(format($f$(select md5(string_agg(to_jsonb(s)::text, '|' order by s.slug)) from public.sources s where s.slug in ('td-nbh', 'td-run1'))$f$)) as src, pg_temp.evsnap(array['nb']) as ev;
select is(pg_temp.set_resolved('Rnb', '{"source": {"how": "name", "source_id": null}}'::jsonb), 'OK', 'fixture: Rnb resolved by name');
select is(pg_temp.res(pg_temp.stop('Rnb', 'td-nbh', 'runner')), 'not_by_host', 'AC-T2-08 runner stop with resolved how:name -> not_by_host');
update private.takedown_requests set resolved = null where id = pg_temp.r('Rnb');
select is(pg_temp.res(pg_temp.stop('Rnb', 'td-nbh', 'runner')), 'not_by_host', 'AC-T2-08 ... resolved null -> not_by_host');
update private.takedown_requests set resolved = '{}'::jsonb where id = pg_temp.r('Rnb');
select is(pg_temp.res(pg_temp.stop('Rnb', 'td-nbh', 'runner')), 'not_by_host', 'AC-T2-08 ... resolved {} -> not_by_host');
update private.takedown_requests set resolved = jsonb_build_object('how', 'host', 'source_id', pg_temp.id('src:td-nbh')) where id = pg_temp.r('Rnb');
select is(pg_temp.res(pg_temp.stop('Rnb', 'td-nbh', 'runner')), 'not_by_host', 'AC-T2-08 ... the resolver object stored top-level (how/source_id beside nothing) -> not_by_host');
update private.takedown_requests set resolved = jsonb_build_object('source', jsonb_build_object('how', 'host', 'source_id', pg_temp.id('src:td-run1'))) where id = pg_temp.r('Rnb');
select is(pg_temp.res(pg_temp.stop('Rnb', 'td-nbh', 'runner')), 'not_by_host', 'AC-T2-08 ... a nested how:host naming another source -> not_by_host');
select is((select (pg_temp.q(format($f$(select md5(string_agg(to_jsonb(s)::text, '|' order by s.slug)) from public.sources s where s.slug in ('td-nbh', 'td-run1'))$f$)) = src and pg_temp.evsnap(array['nb']) = ev and ev <> '-')::text from _nb_before) || '|' || pg_temp.na('Rnb'),
  'true|0', 'AC-T2-08 ... and none of the five refusals changed the source, its event or the action log');
select pg_temp.putx('r1', 'td-run1', 'Zircon Fiddle Hour', 76);
select pg_temp.putx('r2', 'td-run2', 'Mallow Drum Circle', 77);
select pg_temp.rq('Rr1', 134);
select pg_temp.rq('Rr2', 135);
select is(pg_temp.set_resolved('Rr1', jsonb_build_object('source', jsonb_build_object('how', 'host', 'source_id', pg_temp.id('src:td-run1')))) || pg_temp.set_resolved('Rr2', jsonb_build_object('source', jsonb_build_object('how', 'host', 'source_id', pg_temp.id('src:td-run2')))), 'OKOK', 'fixture: Rr1 and Rr2 resolved by host');
create temp table _stop_r as select pg_temp.stop('Rr1', 'td-run1', 'runner') as t;
select is(pg_temp.res((select t from _stop_r)) || '|' || pg_temp.names((select t from _stop_r), 'hidden'), 'ok|r1', 'AC-T2-08 a runner stop of an organizer source resolved by host goes through (hides its event)');
select is(pg_temp.es('r1') || ' ' || pg_temp.jc('r1', 'rule:takedown_stop') || ' ' || pg_temp.na('Rr1', 'stop_source', 'runner'), 'hidden|true|takedown #' || pg_temp.r('Rr1') || ' 1 1', 'AC-T2-08 ... journaled rule:takedown_stop, one runner stop_source action');
select is(pg_temp.res(pg_temp.stop('Rr2', 'td-run2', 'runner')), 'cap_stop', 'AC-T2-08 a second runner stop on the same Pacific day -> cap_stop');
select is(pg_temp.es('r2'), 'published|false|<null>', 'AC-T2-08 ... and that source''s event is untouched');
select is(pg_temp.res(pg_temp.stop('Rr2', 'td-run2', 'owner')), 'ok', 'AC-T2-08 the owner is not capped (and needs no resolver)');
select is(pg_temp.res(pg_temp.v('postgres', format('private.takedown_stop_source(%s, gen_random_uuid(), ''owner'')', pg_temp.r('Rr2')))), 'no_source', 'AC-T2-08 an unknown source -> no_source');
select is(pg_temp.res(pg_temp.v('postgres', format('private.takedown_stop_source(999999999, %L::uuid, ''owner'')', pg_temp.id('src:td-run2')))), 'no_request', 'AC-T2-08 an unknown request -> no_request');
select pg_temp.live(false);
select is(pg_temp.res(pg_temp.stop('Rnb', 'td-nbh', 'runner')), 'off', 'AC-T2-08 runner stop with the switch off -> off');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T2-09: takedown_undo (owner only, newest first)
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.es('h1') || ' ' || pg_temp.es('ms'), 'hidden|true|takedown #' || pg_temp.r('R1') || ' hidden|true|takedown #' || pg_temp.r('R1'), 'fixture: R1 left h1 and ms hidden by takedown');
select ok(pg_temp.refused(pg_temp.undo('R1', 'runner')), 'AC-T2-09 undo with p_by runner -> 22023');
select is(pg_temp.es('h1'), 'hidden|true|takedown #' || pg_temp.r('R1'), 'AC-T2-09 ... and nothing was undone');
create temp table _u1 as select pg_temp.undo('R1') as t;
select is(pg_temp.jp((select t from _u1), array['reverted']) || '|' || pg_temp.jp((select t from _u1), array['conflicts']) || '|' || pg_temp.jp((select t from _u1), array['issues']) || '|' || pg_temp.jp((select t from _u1), array['recomputed']),
  '2|[]|[]|2', 'AC-T2-09 owner undo of R1: reverted 2, no conflicts, no issues, 2 events recomputed');
select is(pg_temp.es('h1') || ' ' || pg_temp.es('ms') || ' ' || pg_temp.es('hid0') || ' ' || pg_temp.na('R1', 'hide_event') || pg_temp.jc('h1', 'rule:takedown_undo'), 'published|false|<null> published|false|<null> hidden|true|hidden by hand 21',
  'AC-T2-09 status, reject_reason and status_by_admin are restored; the hand-hidden event is left alone');
select is(pg_temp.cards('h1', 'event', 'open') || pg_temp.cards('h1', 'possible_duplicate', 'open') || '|' || pg_temp.cards('h1', 'event', 'closed') || pg_temp.cards('h1', 'possible_duplicate', 'closed') || ' ' || pg_temp.jc('h1', 'rule:takedown_undo'), '12|00 1',
  'AC-T2-09 the three closed cards are open again (no other open card of their kind existed)');
select is(pg_temp.q(format($f$(select count(*) from public.review_cards c where c.status = 'open' and c.decision is null and c.reason is null and c.decided_at is null
   and (c.event_id = %L or c.other_event_id = %L))$f$, pg_temp.id('h1'), pg_temp.id('h1'))) || ' ' || pg_temp.jc('h1', 'rule:takedown_undo'), '3 1', 'AC-T2-09 ... reopened with decision, reason and decided_at null');
select is(pg_temp.jc('h1', 'rule:takedown_undo') || pg_temp.jc('ms', 'rule:takedown_undo') || ' ' || pg_temp.jlast('h1'), '11 rule:takedown_undo|"published"', 'AC-T2-09 one rule:takedown_undo status row per event, newest');
select is((select (a.id < b.id)::text from (select max(c.id) id from public.event_changes c where c.event_id = pg_temp.id('ms') and c.decided_by = 'rule:takedown_undo') a,
                                          (select max(c.id) id from public.event_changes c where c.event_id = pg_temp.id('h1') and c.decided_by = 'rule:takedown_undo') b), 'true',
  'AC-T2-09 newest first: the later hide (ms) is undone before the earlier one (h1)');
select is(pg_temp.q(format($f$(select count(*) from private.takedown_actions a where a.request_id = %s and a.undone_at is not null and a.undo_result = 'reverted')$f$, pg_temp.r('R1'))), '2', 'AC-T2-09 both actions are marked undone, undo_result reverted');
select is(pg_temp.rcol('R1', $$state, site_drop::text, site_state$$), 'restored|0|pending', 'AC-T2-09 the request is restored, site_drop 0 (a restore needs no allowance), site_state pending');
create temp table _u1b as select pg_temp.undo('R1') as t;
select is(pg_temp.jp((select t from _u1b), array['reverted']) || '|' || pg_temp.jp((select t from _u1b), array['conflicts']) || '|' || pg_temp.jc('h1', 'rule:takedown_undo'), '0|[]|1', 'AC-T2-09 a second undo reverts nothing and writes no journal row');

-- reopen a card only when no open card of that kind exists
select pg_temp.putx('rc', 'td-org', 'Rowan Lantern Tour', 95);
select pg_temp.putx('rc2', 'td-org', 'Sedge Ladle Contest', 95);
insert into public.review_cards (kind, event_id) values ('event', pg_temp.id('rc'));
insert into public.review_cards (kind, event_id, other_event_id) values ('possible_duplicate', pg_temp.id('rc'), pg_temp.id('rc2'));
select pg_temp.rq('Rrc', 141);
select is(pg_temp.res(pg_temp.hide('Rrc', array['rc'], 'owner')), 'ok', 'fixture: rc hidden by takedown, closing its event card and its duplicate card');
select pg_temp.x('postgres', format($$insert into public.review_cards (kind, event_id) values ('event', %L)$$, pg_temp.id('rc')));
select pg_temp.x('postgres', format($$insert into public.review_cards (kind, event_id, other_event_id) values ('possible_duplicate', %L, %L)$$, pg_temp.id('rc'), pg_temp.id('rc2')));
select is(pg_temp.cards('rc', 'event', 'open') || pg_temp.cards('rc', 'possible_duplicate', 'open') || '|' || pg_temp.cards('rc', 'event', 'closed') || pg_temp.cards('rc', 'possible_duplicate', 'closed'), '11|11', 'fixture: a new open card of each kind now exists beside the closed one');
select is(pg_temp.jp(pg_temp.undo('Rrc'), array['reverted']), '1', 'AC-T2-09 undo of the card case reverts the event');
select is(pg_temp.es('rc') || ' ' || pg_temp.cards('rc', 'event', 'open') || pg_temp.cards('rc', 'possible_duplicate', 'open') || '|' || pg_temp.cards('rc', 'event', 'closed') || pg_temp.cards('rc', 'possible_duplicate', 'closed'),
  'published|false|<null> 11|11', 'AC-T2-09 ... the closed cards stay closed because an open card of that kind exists');
select is(pg_temp.q(format($f$(select count(*) from public.review_cards c where c.status = 'closed' and c.decision = 'takedown' and (c.event_id = %L or c.other_event_id = %L))$f$, pg_temp.id('rc'), pg_temp.id('rc'))), '2',
  'AC-T2-09 ... still decision takedown');

-- an event an admin changed afterwards is a conflict and is not touched
select pg_temp.putx('chg', 'td-org', 'Alder Gong Recital', 96);
select pg_temp.rq('Rchg', 142);
select is(pg_temp.res(pg_temp.hide('Rchg', array['chg'], 'owner')), 'ok', 'fixture: chg hidden by takedown');
select is(pg_temp.x('admin', format($$select public.admin_set_event_status(%L, 'published', 't51 admin changed it')$$, pg_temp.id('chg'))), 'OK', 'fixture: an admin publishes chg again');
create temp table _chg_before as select pg_temp.evsnap(array['chg']) as ev;
create temp table _u2 as select pg_temp.undo('Rchg') as t;
select is(pg_temp.jp((select t from _u2), array['reverted']) || '|' || pg_temp.jp((select t from _u2), array['conflicts', '0', 'kind']) || '|' || pg_temp.jp((select t from _u2), array['conflicts', '0', 'target']) || '|' || pg_temp.jp((select t from _u2), array['conflicts', '0', 'why']),
  '0|hide_event|' || pg_temp.id('chg')::text || '|changed_since', 'AC-T2-09 an event an admin changed since is a changed_since conflict, not reverted');
select is((select (pg_temp.evsnap(array['chg']) = ev and ev <> '-')::text from _chg_before) || '|' || pg_temp.jc('chg', 'rule:takedown_undo') || '|' || pg_temp.na('Rchg', 'hide_event'), 'true|0|1', 'AC-T2-09 ... the event row is untouched and no undo journal row is written');
select is(pg_temp.q(format($f$(select (a.undone_at is not null)::text || '|' || a.undo_result from private.takedown_actions a where a.request_id = %s)$f$, pg_temp.r('Rchg'))), 'true|conflict', 'AC-T2-09 ... the action is still marked undone, with undo_result conflict');
-- two status journal rows with the same `at` (one transaction): the newest by id decides
select pg_temp.putx('tie', 'td-org', 'Bramble Fife Night', 97);
select pg_temp.rq('Rtie', 143);
select is(pg_temp.res(pg_temp.hide('Rtie', array['tie'], 'owner')), 'ok', 'fixture: tie hidden by takedown');
insert into public.event_changes (event_id, field, old_value, new_value, decided_by) values (pg_temp.id('tie'), 'status', '"hidden"', '"hidden"', 'admin:' || pg_temp.admin_uid());
select is((select count(distinct c.at)::text from public.event_changes c where c.event_id = pg_temp.id('tie') and c.field = 'status' and c.decided_by in ('rule:takedown_hide', 'admin:' || pg_temp.admin_uid()) and c.at = now()), '1',
  'fixture: the takedown row and the admin row share one `at`');
select is(pg_temp.jp(pg_temp.undo('Rtie'), array['conflicts', '0', 'why']) || '|' || pg_temp.es('tie'), 'changed_since|hidden|true|takedown #' || pg_temp.r('Rtie'),
  'AC-T2-09 with equal `at` the newest journal row by id decides: the later admin row makes it a changed_since conflict');

-- stops: source rows, opt_out/enabled, shared fields
create temp table _u_org as select pg_temp.undo('Rso') as t;
select is(pg_temp.jp((select t from _u_org), array['conflicts']) || '|' || pg_temp.jp((select t from _u_org), array['issues']), '[]|[]', 'AC-T2-09 undo of the organizer stop: no conflicts, no issues');
select is(pg_temp.es('so') || ' ' || pg_temp.es('sh') || ' ' || pg_temp.jc('so', 'rule:takedown_undo') || pg_temp.jc('sh', 'rule:takedown_undo'), 'published|false|<null> published|false|<null> 11', 'AC-T2-09 ... both events are back, published, no longer admin-held');
select is(pg_temp.na('Rso', 'stop_source') || ' ' || pg_temp.q(format($f$(select enabled::text || '|' || opt_out::text from public.sources where id = %L)$f$, pg_temp.id('src:td-org2'))), '1 true|false', 'AC-T2-09 ... the source is enabled again, opt_out back to its recorded false');
select is(pg_temp.na('Rso', 'source_rows') || ' ' || pg_temp.q(format($f$(select string_agg(se.source_status || ':' || se.needs_cluster::text, ',' order by se.external_key) from public.source_events se where se.source_id = %L)$f$, pg_temp.id('src:td-org2'))),
  '1 live:false,live:false', 'AC-T2-09 ... and its source_events rows are back to the recorded status and needs_cluster');
create temp table _u_agg as select pg_temp.undo('Rsa') as t;
select is(pg_temp.jp((select t from _u_agg), array['conflicts']) || '|' || pg_temp.es('ao') || '|' || pg_temp.es('ash'), '[]|pending|false|<null>|published|false|<null>', 'AC-T2-09 undo of the aggregator stop: the sole event is back to pending');
select is(pg_temp.na('Rsa', 'recompute') || ' ' || (select ticket_url from public.events where id = pg_temp.id('ash')), '1 https://agg.example.test/t/cobalt', 'AC-T2-09 ... and the shared event''s ticket_url comes from the aggregator again (recompute after the rows come back)');
select is(pg_temp.na('Rsa', 'stop_source') || ' ' || pg_temp.q(format($f$(select enabled::text || '|' || opt_out::text from public.sources where id = %L)$f$, pg_temp.id('src:td-agg'))), '1 true|false', 'AC-T2-09 ... and the aggregator source is enabled again');
select is(pg_temp.jp(pg_temp.undo('Rso'), array['reverted']) || '|' || pg_temp.jp(pg_temp.undo('Rsa'), array['reverted']), '0|0', 'AC-T2-09 undoing either again reverts nothing');

-- a source whose terms lapsed cannot be switched back on
select pg_temp.putx('lp', 'td-lapse', 'Teasel Cider Press', 98);
select pg_temp.rq('Rlp', 144);
select is(pg_temp.res(pg_temp.stop('Rlp', 'td-lapse', 'owner')), 'ok', 'fixture: td-lapse stopped');
select pg_temp.x('postgres', $$update public.sources set terms_recheck_at = now() - interval '1 day' where slug = 'td-lapse'$$);
create temp table _u_lp as select pg_temp.undo('Rlp') as t;
select is(pg_temp.jp((select t from _u_lp), array['conflicts', '0', 'kind']) || '|' || pg_temp.jp((select t from _u_lp), array['conflicts', '0', 'why']) || '|' || pg_temp.jp((select t from _u_lp), array['conflicts', '0', 'target']),
  'stop_source|source_not_permitted|' || pg_temp.id('src:td-lapse')::text, 'AC-T2-09 a source whose terms lapsed (sources_gate 23514) is a source_not_permitted conflict');
select is(pg_temp.q(format($f$(select enabled::text || '|' || opt_out::text from public.sources where id = %L)$f$, pg_temp.id('src:td-lapse'))) || '|' || pg_temp.es('lp'), 'false|false|published|false|<null>',
  'AC-T2-09 ... it stays off (enabled false); its event is still restored');
-- a source that was already opted out stays opted out
select pg_temp.putx('oo', 'td-oo', 'Yarrow Banjo Hour', 99);
update public.sources set enabled = false, opt_out = true where slug = 'td-oo';
select pg_temp.rq('Roo', 145);
select is(pg_temp.res(pg_temp.stop('Roo', 'td-oo', 'owner')), 'ok', 'fixture: td-oo (already enabled false, opt_out true) stopped');
select is(pg_temp.q(format($f$(select (a.prev ->> 'enabled') || '|' || (a.prev ->> 'opt_out') from private.takedown_actions a where a.request_id = %s and a.kind = 'stop_source')$f$, pg_temp.r('Roo'))), 'false|true', 'AC-T2-09 the stop records enabled false, opt_out true');
select is(pg_temp.jp(pg_temp.undo('Roo'), array['conflicts']), '[]', 'AC-T2-09 undo of a stop of an already opted-out source has no conflict');
select is(pg_temp.na('Roo', 'stop_source') || ' ' || pg_temp.q(format($f$(select enabled::text || '|' || opt_out::text from public.sources where id = %L)$f$, pg_temp.id('src:td-oo'))), '1 false|true', 'AC-T2-09 ... and opt_out is still true (back to its own value, not false), enabled false');

-- source issues
select pg_temp.rq('Rist', 146);
select is(pg_temp.x('postgres', format($$select private.takedown_record_issue(%s, 7701, 'newcal.example.test')$$, pg_temp.r('Rist'))), 'OK', 'AC-T2-09 takedown_record_issue writes an action');
select is(pg_temp.q(format($f$(select a.kind || '|' || a.target || '|' || (a.new ->> 'host') from private.takedown_actions a where a.request_id = %s)$f$, pg_temp.r('Rist'))), 'source_issue|issue:7701|newcal.example.test',
  'AC-T2-09 ... kind source_issue, target issue:<n>, new {host}');
select ok(pg_temp.refused(pg_temp.x('postgres', format($$select private.takedown_record_issue(%s, 7702, 'not a host!')$$, pg_temp.r('Rist')))), 'AC-T2-09 a host that is not a hostname -> 22023');
select is(pg_temp.jp(pg_temp.undo('Rist'), array['issues']), '[7701]', 'AC-T2-09 undo lists the recorded issue numbers for the CLI to close');

-- fixes: offsets and time zones, all-day, locks and field_sources
create function pg_temp.pst(p_ts timestamptz) returns text language sql as $$ select to_char(p_ts at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS') || '-08:00' $$;
select pg_temp.putx('f1', 'td-org', 'Fennel Jam Session', 40);
select is(pg_temp.x('admin', format($$select public.admin_update_event(%L, jsonb_build_object('ends_at', %L::text))$$, pg_temp.id('f1'), (select e.ends_at::text from public.events e where e.id = pg_temp.id('f1')))), 'OK',
  'fixture: an admin locks f1.ends_at (same value)');
create temp table _f1pre as select e.starts_at, e.ends_at, e.price_kind, e.price_min, e.price_max, e.locked_fields, e.field_sources from public.events e where e.id = pg_temp.id('f1');
select is((select (locked_fields = array['ends_at'] and field_sources ->> 'ends_at' = 'admin' and field_sources ->> 'starts_at' like 'sev:%' and not field_sources ? 'price_kind')::text from _f1pre), 'true',
  'fixture: f1 starts with ends_at locked, field_sources.ends_at admin, starts_at from a source, no price source');
select pg_temp.rq('Rf1', 151);
select set_config('timezone', 'UTC', true);
create temp table _fx1 as select pg_temp.fix('Rf1', 'f1', (select jsonb_build_object('starts_at', pg_temp.pst(starts_at + interval '1 hour'), 'ends_at', pg_temp.pst(ends_at + interval '1 hour'),
  'price_kind', 'paid', 'price_min', 10, 'price_max', 15) from _f1pre), null) as t;
select is(pg_temp.res((select t from _fx1)), 'ok', 'AC-T2-09 takedown_fix with -08:00 offsets under timezone UTC -> ok');
select is((select (e.starts_at = p.starts_at + interval '1 hour' and e.ends_at = p.ends_at + interval '1 hour' and e.price_kind = 'paid' and e.price_min = 10 and e.price_max = 15)::text
           from public.events e, _f1pre p where e.id = pg_temp.id('f1')), 'true', 'AC-T2-09 ... the event moved one hour and got its price');
select is((select (e.locked_fields = array['ends_at', 'price_kind', 'price_max', 'price_min', 'starts_at'] and e.field_sources ->> 'starts_at' = 'admin' and e.field_sources ->> 'price_min' = 'admin')::text
           from public.events e where e.id = pg_temp.id('f1')), 'true', 'AC-T2-09 ... all five keys are locked, field_sources admin');
select is(pg_temp.q(format($f$(select ((a.prev -> 'locked') = '{"ends_at": true, "starts_at": false, "price_max": false, "price_min": false, "price_kind": false}'::jsonb)::text from private.takedown_actions a where a.request_id = %s and a.kind = 'fix_event')$f$, pg_temp.r('Rf1'))),
  'true', 'AC-T2-09 the fix action records which keys were locked before');
select is(pg_temp.q(format($f$(select (a.prev -> 'field_sources' ->> 'ends_at') || '|' || (a.prev -> 'field_sources' ->> 'starts_at' like 'sev:%%')::text || '|' || (a.prev -> 'field_sources' -> 'price_min')::text
   from private.takedown_actions a where a.request_id = %s and a.kind = 'fix_event')$f$, pg_temp.r('Rf1'))), 'admin|true|null', 'AC-T2-09 ... and each field_sources entry (null when it was absent)');
select set_config('timezone', 'America/Los_Angeles', true);
create temp table _ufx1 as select pg_temp.undo('Rf1') as t;
select is(pg_temp.jp((select t from _ufx1), array['conflicts']) || '|' || pg_temp.jp((select t from _ufx1), array['reverted']), '[]|1', 'AC-T2-09 undo under timezone America/Los_Angeles: no changed_since conflict');
select is((select (e.starts_at = p.starts_at and e.ends_at = p.ends_at and e.price_kind = p.price_kind and e.price_min is not distinct from p.price_min and e.price_max is not distinct from p.price_max)::text
           from public.events e, _f1pre p where e.id = pg_temp.id('f1')) || '|' || pg_temp.na('Rf1', 'fix_event'), 'true|1', 'AC-T2-09 ... the row equals its pre-fix values (after a real fix)');
select is((select (e.locked_fields = array['ends_at'])::text || '|' || (e.field_sources = p.field_sources)::text from public.events e, _f1pre p where e.id = pg_temp.id('f1')) || '|' || pg_temp.jc('f1', 'rule:takedown_undo') || pg_temp.na('Rf1', 'fix_event'), 'true|true|01',
  'AC-T2-09 ... a key that was unlocked is unlocked again, the key that was already locked stays locked, each field_sources entry is back (absent when it was absent)');
select is(pg_temp.rcol('Rf1', $$state, site_drop::text$$), 'restored|0', 'AC-T2-09 ... and site_drop is 0 after the undo');
select set_config('timezone', 'UTC', true);

select pg_temp.putx('f2', 'td-org', 'Ginger Lamp Fair', 41);
create temp table _f2pre as select e.all_day, e.start_date, e.end_date, e.starts_at, e.ends_at, e.time_known from public.events e where e.id = pg_temp.id('f2');
select pg_temp.rq('Rf2', 152);
select is(pg_temp.res(pg_temp.fix('Rf2', 'f2', jsonb_build_object('all_day', true, 'start_date', pg_temp.d(41)::text, 'end_date', pg_temp.d(42)::text,
   'starts_at', pg_temp.iso(41, '00:00'), 'ends_at', pg_temp.iso(42, '00:00'), 'time_known', false), null)), 'ok', 'AC-T2-09 an all-day fix (all_day, dates, starts_at, ends_at, time_known) -> ok');
select is((select (e.all_day and e.start_date = pg_temp.d(41) and e.end_date = pg_temp.d(42) and not e.time_known)::text from public.events e where e.id = pg_temp.id('f2')), 'true', 'AC-T2-09 ... the event is all-day');
select is(pg_temp.jp(pg_temp.undo('Rf2'), array['conflicts']), '[]', 'AC-T2-09 the all-day fix is undone in one step with no CHECK error and no conflict');
select is((select (e.all_day = p.all_day and e.start_date is not distinct from p.start_date and e.end_date is not distinct from p.end_date and e.starts_at = p.starts_at
                   and e.ends_at is not distinct from p.ends_at and e.time_known = p.time_known)::text from public.events e, _f2pre p where e.id = pg_temp.id('f2')) || '|' || pg_temp.na('Rf2', 'fix_event'), 'true|1', 'AC-T2-09 ... and the six columns equal their pre-fix values (after a real fix)');

-- a fix undo whose restore is invalid is a not_valid conflict; nothing else about the event changes
select pg_temp.putx('f3', 'td-org', 'Heron Slate Revue', 42);
select pg_temp.rq('Rf3', 153);
select is(pg_temp.res(pg_temp.fix('Rf3', 'f3', jsonb_build_object('ends_at', pg_temp.pst((select ends_at + interval '1 hour' from public.events where id = pg_temp.id('f3')))), null)), 'ok', 'fixture: f3.ends_at moved one hour later');
select pg_temp.x('postgres', format($$update public.events set starts_at = starts_at + interval '150 minutes' where id = %L$$, pg_temp.id('f3')));
create temp table _f3pre as select e.locked_fields, e.field_sources, e.ends_at from public.events e where e.id = pg_temp.id('f3');
create temp table _u_f3 as select pg_temp.undo('Rf3') as t;
select is(pg_temp.jp((select t from _u_f3), array['conflicts', '0', 'kind']) || '|' || pg_temp.jp((select t from _u_f3), array['conflicts', '0', 'why']) || '|' || pg_temp.jp((select t from _u_f3), array['reverted']), 'fix_event|not_valid|0',
  'AC-T2-09 a fix undo whose apply_event_patch raises 22023 is a not_valid conflict');
select is((select (e.locked_fields = p.locked_fields and e.field_sources = p.field_sources and e.ends_at = p.ends_at and cardinality(p.locked_fields) > 0)::text from public.events e, _f3pre p where e.id = pg_temp.id('f3')), 'true',
  'AC-T2-09 ... locked_fields, field_sources and ends_at are exactly as before the undo');
select is(pg_temp.q(format($f$(select (a.undone_at is not null)::text || '|' || a.undo_result from private.takedown_actions a where a.request_id = %s)$f$, pg_temp.r('Rf3'))), 'true|conflict', 'AC-T2-09 ... the action is marked undone, undo_result conflict');
-- an event moved by an admin after the fix: changed_since
select pg_temp.putx('f4', 'td-org', 'Indigo Chime Show', 43);
select pg_temp.rq('Rf4', 154);
select is(pg_temp.res(pg_temp.fix('Rf4', 'f4', jsonb_build_object('starts_at', pg_temp.pst((select starts_at + interval '1 hour' from public.events where id = pg_temp.id('f4')))), null)), 'ok', 'fixture: f4.starts_at moved one hour later');
select is(pg_temp.x('admin', format($$select public.admin_update_event(%L, jsonb_build_object('starts_at', %L::text))$$, pg_temp.id('f4'), (select pg_temp.pst(starts_at + interval '30 minutes') from public.events where id = pg_temp.id('f4')))), 'OK', 'fixture: an admin moves it again');
create temp table _f4pre as select pg_temp.evsnap(array['f4']) as ev;
select is(pg_temp.jp(pg_temp.undo('Rf4'), array['conflicts', '0', 'why']) || '|' || (select (pg_temp.evsnap(array['f4']) = ev and ev <> '-')::text from _f4pre), 'changed_since|true', 'AC-T2-09 a fix whose value an admin changed since is a changed_since conflict, event untouched');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T2-10: admin_update_event and apply_event_patch leave identical rows and journals
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.putx('tw1', 'td-org', 'Twin Alpha Show', 80);
select pg_temp.putx('tw2', 'td-org', 'Orchid Drum Circle', 80);
create temp table _tw_patch as select jsonb_build_object('price_kind', 'paid', 'price_min', 10, 'price_max', 15, 'ends_at', pg_temp.iso(80, '21:30'), 'categories', jsonb_build_array('music', 'outdoors')) as p;
create temp table _tw_mark as select coalesce(max(id), 0) as m from public.event_changes;
select is(pg_temp.x('admin', format($$select public.admin_update_event(%L, %L::jsonb)$$, pg_temp.id('tw1'), (select p::text from _tw_patch))), 'OK', 'AC-T2-10 admin_update_event applies the patch to the first twin');
select is(pg_temp.x('postgres', format($$select private.apply_event_patch(%L, %L::jsonb, %L)$$, pg_temp.id('tw2'), (select p::text from _tw_patch), 'admin:' || pg_temp.admin_uid())), 'OK',
  'AC-T2-10 apply_event_patch(..., ''admin:<uid>'') applies the same patch to the second twin');
create function pg_temp.twin_row(p_name text) returns text language sql as $$
  select md5((to_jsonb(e) - array['id', 'slug', 'title', 'normalized_title', 'summary', 'organizer_url', 'field_sources', 'updated_at'])::text) from public.events e where e.id = pg_temp.id(p_name) $$;
create function pg_temp.twin_fs(p_name text) returns text language sql as $$
  select (select jsonb_object_agg(k, v) from jsonb_each(e.field_sources) f(k, v) where k = any (array['price_kind', 'price_min', 'price_max', 'ends_at', 'categories']))::text from public.events e where e.id = pg_temp.id(p_name) $$;
create function pg_temp.twin_journal(p_name text) returns text language sql as $$
  select string_agg(c.field || ':' || coalesce(c.old_value::text, 'null') || '>' || coalesce(c.new_value::text, 'null') || '@' || c.decided_by, '|' order by c.field)
    from public.event_changes c where c.event_id = pg_temp.id(p_name) and c.id > (select m from _tw_mark) $$;
create function pg_temp.twin_cats(p_name text) returns text language sql as $$
  select string_agg(ec.category, ',' order by ec.category) from public.event_categories ec where ec.event_id = pg_temp.id(p_name) $$;
select is(pg_temp.twin_row('tw1') = pg_temp.twin_row('tw2') and pg_temp.twin_row('tw1') is not null and (select price_min from public.events where id = pg_temp.id('tw1')) = 10, true,
  'AC-T2-10 the two event rows are identical (all columns but id, slug, title, summary, organizer_url, field_sources, updated_at) and the patch took effect');
select is(pg_temp.twin_fs('tw1') = pg_temp.twin_fs('tw2') and pg_temp.twin_fs('tw1') like '%admin%', true, 'AC-T2-10 ... field_sources for the patched keys are identical (admin)');
select is(pg_temp.twin_cats('tw1') = pg_temp.twin_cats('tw2') and pg_temp.twin_cats('tw1') = 'music,outdoors', true, 'AC-T2-10 ... and so are the categories');
select is(pg_temp.twin_journal('tw1') = pg_temp.twin_journal('tw2') and pg_temp.twin_journal('tw1') like '%price_min%' and pg_temp.twin_journal('tw1') like '%@admin:' || pg_temp.admin_uid() || '%', true,
  'AC-T2-10 ... and the event_changes rows are identical, decided_by admin:<uid>');
select is(pg_temp.x('admin', format($$select public.admin_update_event(%L, '{"status":"published"}'::jsonb)$$, pg_temp.id('tw1'))),
          pg_temp.x('postgres', format($$select private.apply_event_patch(%L, '{"status":"published"}'::jsonb, %L)$$, pg_temp.id('tw2'), 'admin:' || pg_temp.admin_uid())),
  'both refuse a key outside the allowed set with the same error');
select ok(pg_temp.x('admin', format($$select public.admin_update_event(%L, '{"status":"published"}'::jsonb)$$, pg_temp.id('tw1'))) like 'ERR:22023|invalid_input|key', 'AC-T2-10 ... 22023 invalid_input, detail key');
select is(pg_temp.x('admin', format($$select public.admin_update_event(%L, '{"price_min": 20, "price_max": 5}'::jsonb)$$, pg_temp.id('tw1'))),
          pg_temp.x('postgres', format($$select private.apply_event_patch(%L, '{"price_min": 20, "price_max": 5}'::jsonb, %L)$$, pg_temp.id('tw2'), 'admin:' || pg_temp.admin_uid())),
  'AC-T2-10 both refuse min > max with the same error');
select ok(pg_temp.x('admin', format($$select public.admin_update_event(%L, '{"price_min": 20, "price_max": 5}'::jsonb)$$, pg_temp.id('tw1'))) like 'ERR:22023|invalid_input|price', 'AC-T2-10 ... 22023 invalid_input, detail price');
select ok(pg_temp.x('postgres', format($$select private.apply_event_patch(%L, '{"ends_at": "%s"}'::jsonb, 'admin:%s')$$, pg_temp.id('tw2'), pg_temp.iso(80, '19:00'), pg_temp.admin_uid())) like 'ERR:22023|invalid_input|ends_at%',
  'AC-T2-10 an ends_at not after starts_at -> 22023 detail ends_at');
select is(pg_temp.x('postgres', format($$select private.apply_event_patch(%L, '{"price_min": 11}'::jsonb, 'bogus')$$, pg_temp.id('tw2'))) like 'ERR:22023%', true, 'AC-T2-10 apply_event_patch with p_decided_by ''bogus'' -> 22023');
select is(pg_temp.x('postgres', format($$select private.apply_event_patch(%L, '{"price_min": 11}'::jsonb, 'admin:not-a-uuid')$$, pg_temp.id('tw2'))) like 'ERR:22023%', true, 'AC-T2-10 ... ''admin:not-a-uuid'' -> 22023');
select is(pg_temp.x('postgres', format($$select private.apply_event_patch(%L, '{"price_min": 11}'::jsonb, 'rule:Bad Name')$$, pg_temp.id('tw2'))) like 'ERR:22023%', true, 'AC-T2-10 ... ''rule:Bad Name'' -> 22023');
select is(pg_temp.x('postgres', format($$select private.apply_event_patch(%L, '{"price_min": 10}'::jsonb, null)$$, pg_temp.id('tw2'))) like 'ERR:22023%', true, 'AC-T2-10 ... a null p_decided_by -> 22023');
select is(pg_temp.x('postgres', $$select private.apply_event_patch(gen_random_uuid(), '{"price_min": 10}'::jsonb, 'rule:takedown_fix')$$) like 'ERR:P0002|not_found|%', true, 'AC-T2-10 an unknown event -> P0002 not_found');
select is(pg_temp.x('postgres', format($$select private.apply_event_patch(%L, '[1]'::jsonb, 'rule:takedown_fix')$$, pg_temp.id('tw2'))) like 'ERR:22023%', true, 'AC-T2-10 a patch that is not an object -> 22023');
select is(pg_temp.x('postgres', format($$select private.apply_event_patch(%L, '{"price_min": 11}'::jsonb, 'rule:takedown_fix')$$, pg_temp.id('tw2'))), 'OK', 'AC-T2-10 apply_event_patch accepts p_decided_by rule:takedown_fix');
select is(pg_temp.q(format($f$(select (select c.new_value::text from public.event_changes c where c.event_id = %L and c.field = 'price_min' order by c.id desc limit 1) || '|'
   || (select c.decided_by from public.event_changes c where c.event_id = %L and c.field = 'price_min' order by c.id desc limit 1) || '|' || (e.field_sources ->> 'price_min')
   from public.events e where e.id = %L)$f$, pg_temp.id('tw2'), pg_temp.id('tw2'), pg_temp.id('tw2'))), '11.00|rule:takedown_fix|admin',
  'AC-T2-10 ... journaled with that decided_by while field_sources keeps the value ''admin''');
select is(pg_temp.x('user', format($$select public.admin_update_event(%L, '{"price_min": 12}'::jsonb)$$, pg_temp.id('tw1'))) like 'ERR:42501|forbidden|%', true, 'AC-T2-10 a signed-in non-admin calling admin_update_event -> 42501 forbidden');
select is(pg_temp.x('anon', format($$select public.admin_update_event(%L, '{"price_min": 12}'::jsonb)$$, pg_temp.id('tw1'))) like 'ERR:42501%', true, 'AC-T2-10 anon calling admin_update_event -> 42501');
select is(pg_temp.x('user', format($$select private.apply_event_patch(%L, '{"price_min": 12}'::jsonb, 'rule:takedown_fix')$$, pg_temp.id('tw1'))) like 'ERR:42501%' and to_regprocedure('private.apply_event_patch(uuid, jsonb, text)') is not null, true,
  'AC-T2-10 a signed-in user cannot call private.apply_event_patch (the function exists)');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T2-11: G1 (the guard joins a copy to a row a person or a takedown hid; never rule:autopilot_dup or rule:takedown_undo)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.putx('g1a', 'alibi-truckee', 'Walnut Ukulele Jam', 50);
select pg_temp.rq('Rg1', 171);
select is(pg_temp.res(pg_temp.hide('Rg1', array['g1a'], 'owner')), 'ok', 'fixture: g1a hidden by a takedown (rule:takedown_hide)');
select pg_temp.putx('g1b', 'truckee-chamber', 'Walnut Ukulele Jam', 50);
select is(pg_temp.id('g1b') = pg_temp.id('g1a') and pg_temp.es('g1a') = 'hidden|true|takedown #' || pg_temp.r('Rg1'), true,
  'AC-T2-11 a same-venue, same-title copy from another source clustered after takedown_hide joins the hidden row and stays hidden');
select pg_temp.putx('g1s', 'td-g1', 'Plover Zither Night', 51);
select pg_temp.rq('Rg1s', 172);
select is(pg_temp.res(pg_temp.stop('Rg1s', 'td-g1', 'owner')), 'ok', 'fixture: g1s hidden by a source stop (rule:takedown_stop)');
select pg_temp.putx('g1t', 'truckee-chamber', 'Plover Zither Night', 51);
select is(pg_temp.id('g1t') = pg_temp.id('g1s') and pg_temp.es('g1s') like 'hidden|true|%', true, 'AC-T2-11 the same holds for a row hidden by takedown_stop');
select pg_temp.putx('g1c', 'alibi-truckee', 'Open Mic Banjo Night', 52);
update public.events set status = 'hidden' where id = pg_temp.id('g1c');
insert into public.event_changes (event_id, field, old_value, new_value, decided_by) values (pg_temp.id('g1c'), 'status', '"published"', '"hidden"', 'rule:autopilot_dup');
select pg_temp.putx('g1d', 'truckee-chamber', 'Open Mic Banjo Night', 52);
select is(pg_temp.id('g1d') <> pg_temp.id('g1c') and pg_temp.es('g1c') like 'hidden|%', true, 'AC-T2-11 control: an autopilot_dup hide still does not take the join (the copy is its own event)');
select is(pg_temp.jp(pg_temp.undo('Rg1'), array['reverted']), '1', 'fixture: the takedown of g1a is undone');
select pg_temp.putx('g1e', 'td-com', 'Walnut Ukulele Jam', 50);
select is(split_part(pg_temp.es('g1e'), '|', 1) || ' ' || pg_temp.jc('g1a', 'rule:takedown_undo') || pg_temp.na('Rg1', 'hide_event'), 'published 11', 'AC-T2-11 after takedown_undo a new copy of the same listing lists (published)');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T2-13: takedown_relist_check
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.putx('rl_h', 'td-org', 'Pumice Glow Walk', 70);
select pg_temp.putx('rl_p', 'td-agg', 'Pumice Glow Walk', 70, '19:00', 2);
select pg_temp.putx('rl_d', 'td-agg', 'Pumice Glow Walk', 71, '19:00', 2);
select pg_temp.putx('rl_u', 'td-agg', 'Quillon Fern Gathering', 70, '19:00', 2);
select pg_temp.putx('rl_s', 'td-rl', 'Rushlight Choir Evening', 72);
select pg_temp.putx('rl_q', 'td-agg', 'Sundial Pottery Sale', 73, '19:00', 2, 'https://www.rl.example.test/tix');
select pg_temp.putx('rl_x', 'td-agg', 'Tansy Orchard Tasting', 74, '19:00', 2, 'https://elsewhere.example.test/tix');
select is(pg_temp.es('rl_p') || ' ' || pg_temp.es('rl_d') || ' ' || pg_temp.es('rl_q') || ' ' || pg_temp.es('rl_h'), 'pending|false|<null> pending|false|<null> pending|false|<null> published|false|<null>',
  'fixture: the aggregator''s listings are pending, rl_h is published; rl_p and rl_h share a title and a day');
select pg_temp.rq('Rrl1', 181);
select pg_temp.rq('Rrl2', 182);
create function pg_temp.relist(p_names text[]) returns text language sql as $$
  select coalesce(pg_temp.v('postgres', format($f$(select string_agg(x.event_id::text || ':' || x.request_id::text, ',' order by x.request_id, x.event_id::text) from private.takedown_relist_check(%s) x)$f$, pg_temp.uarr(p_names))), '') $$;
select is(pg_temp.hide('Rrl1', array['rl_h'], 'owner') like '%"ok"%', true, 'fixture: rl_h hidden by takedown request Rrl1');
select is(pg_temp.res(pg_temp.stop('Rrl2', 'td-rl', 'owner')), 'ok', 'fixture: td-rl stopped by takedown request Rrl2');
select is(coalesce(pg_temp.relist(array['rl_p', 'rl_d', 'rl_u', 'rl_q', 'rl_x', 'rl_h']), '<null>'),
  (select string_agg(v, ',' order by r, v) from (values (pg_temp.id('rl_p')::text || ':' || pg_temp.r('Rrl1'), pg_temp.r('Rrl1'), pg_temp.id('rl_p')::text),
                                                        (pg_temp.id('rl_q')::text || ':' || pg_temp.r('Rrl2'), pg_temp.r('Rrl2'), pg_temp.id('rl_q')::text)) t(v, r, e2)),
  'AC-T2-13 a pending same-day identical-title event and a pending event linking a stopped source''s host (www. stripped) are returned with their request; other days, titles and hosts are not');
select is(pg_temp.relist(array['rl_h', 'rl_s']), '', 'AC-T2-13 ... and published or hidden events are never returned');
select is(pg_temp.jp(pg_temp.undo('Rrl1'), array['conflicts']) || '|' || pg_temp.relist(array['rl_p', 'rl_q']), '[]|' || pg_temp.id('rl_q')::text || ':' || pg_temp.r('Rrl2'),
  'AC-T2-13 after undo of the hide the title match is no longer returned (the host match still is)');
select is(pg_temp.jp(pg_temp.undo('Rrl2'), array['conflicts']) || '|' || pg_temp.relist(array['rl_p', 'rl_q']), '[]|', 'AC-T2-13 after undo of the stop nothing is returned');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T2-21: takedown_fix and takedown_same (Amendment 1: key mismatch -> 22023, value mismatch -> changed)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.putx('fxa', 'td-org', 'Sorrel Chess Open', 44);
select pg_temp.putx('fxb', 'td-org', 'Garnet Puppet Slam', 46);
select pg_temp.putx('fxp', 'td-org', 'Birch Mandolin Hour', 47, '19:00', 1, null, 10);
select pg_temp.rq('Rfa', 161);
select pg_temp.rq('Rfb', 162);
select pg_temp.rq('Rfp', 163);
select is(pg_temp.q(format($f$(select (e.price_min = 10 and e.price_kind = 'paid')::text from public.events e where e.id = %L)$f$, pg_temp.id('fxp'))), 'true', 'fixture: fxp is stored with price_min 10.00');
create temp table _fxa_pre as select e.starts_at from public.events e where e.id = pg_temp.id('fxa');
create temp table _fxa as select pg_temp.fix('Rfa', 'fxa', (select jsonb_build_object('starts_at', pg_temp.pst(starts_at + interval '1 hour')) from _fxa_pre),
                                              (select jsonb_build_object('starts_at', pg_temp.pst(starts_at)) from _fxa_pre)) as t;
select is(pg_temp.res((select t from _fxa)), 'ok', 'AC-T2-21 p_expected starts_at given with -08:00 against a row stored as UTC -> ok');
select is((select (e.starts_at = p.starts_at + interval '1 hour')::text from public.events e, _fxa_pre p where e.id = pg_temp.id('fxa')), 'true', 'AC-T2-21 ... starts_at moved one hour');
select is(pg_temp.na('Rfa', 'fix_event') || '|' || pg_temp.na('Rfa'), '1|1', 'AC-T2-21 ... exactly one fix_event action');
select is(pg_temp.q(format($f$(select private.takedown_same((select e from public.events e where e.id = %L), a.new)::text from private.takedown_actions a where a.request_id = %s and a.kind = 'fix_event')$f$, pg_temp.id('fxa'), pg_temp.r('Rfa'))),
  'true', 'AC-T2-21 ... the action''s new values pass takedown_same against the row');
select is(pg_temp.rcol('Rfa', $$site_state$$) || '|' || pg_temp.q(format($f$(select (e.locked_fields @> array['starts_at'] and e.field_sources ->> 'starts_at' = 'admin')::text from public.events e where e.id = %L)$f$, pg_temp.id('fxa'))), 'pending|true',
  'AC-T2-21 ... site_state pending; starts_at locked, field_sources admin');
-- an admin moved it first -> changed
select is(pg_temp.x('admin', format($$select public.admin_update_event(%L, jsonb_build_object('starts_at', %L::text))$$, pg_temp.id('fxb'), (select pg_temp.pst(starts_at + interval '30 minutes') from public.events where id = pg_temp.id('fxb')))), 'OK', 'fixture: an admin moves fxb by 30 minutes');
create temp table _fxb_pre as select pg_temp.evsnap(array['fxb']) as ev, (select starts_at from public.events where id = pg_temp.id('fxb')) as s;
create temp table _fxb as select pg_temp.fix('Rfb', 'fxb', (select jsonb_build_object('starts_at', pg_temp.pst(s + interval '1 hour')) from _fxb_pre),
                                              (select jsonb_build_object('starts_at', pg_temp.pst(s - interval '30 minutes')) from _fxb_pre)) as t;
select is(pg_temp.res((select t from _fxb)), 'changed', 'AC-T2-21 the same call after an admin moved starts_at -> changed');
select is((select (pg_temp.evsnap(array['fxb']) = ev and ev <> '-')::text from _fxb_pre) || '|' || pg_temp.na('Rfb'), 'true|0', 'AC-T2-21 ... the row and the action log are unchanged');
select is(pg_temp.res(pg_temp.fix('Rfb', 'fxb', (select jsonb_build_object('starts_at', pg_temp.pst(s + interval '1 hour')) from _fxb_pre), null)), 'ok', 'AC-T2-21 p_expected null (takedown set) skips the compare -> ok');
select is((select (e.starts_at = p.s + interval '1 hour')::text from public.events e, _fxb_pre p where e.id = pg_temp.id('fxb')), 'true', 'AC-T2-21 ... and the value was applied');
-- numeric equality
select is(pg_temp.res(pg_temp.fix('Rfp', 'fxp', '{"price_min": 12}'::jsonb, '{"price_min": 10}'::jsonb)), 'ok', 'AC-T2-21 {"price_min": 10} against a stored 10.00 is equal -> ok');
select is((select e.price_min::text from public.events e where e.id = pg_temp.id('fxp')), '12.00', 'AC-T2-21 ... price_min is now 12');
create temp table _fxp_pre as select pg_temp.evsnap(array['fxp']) as ev, pg_temp.na('Rfp') as n;
select ok(pg_temp.fix('Rfp', 'fxp', '{"price_min": 13}'::jsonb, '{"price_max": 15}'::jsonb) like 'ERR:22023%', 'AC-T2-21 p_expected keys different from the patch keys -> 22023');
select ok(pg_temp.fix('Rfp', 'fxp', '{"price_min": 13, "price_max": 15}'::jsonb, '{"price_min": 12}'::jsonb) like 'ERR:22023%', 'AC-T2-21 ... also when p_expected has fewer keys');
select ok(pg_temp.fix('Rfp', 'fxp', '{"status": "published"}'::jsonb, null) like 'ERR:22023%', 'AC-T2-21 a patch key outside the allowed set -> 22023');
select ok(pg_temp.fix('Rfp', 'fxp', '{"summary": "A new summary for the event"}'::jsonb, null) like 'ERR:22023%', 'AC-T2-21 ... summary is not fixable either -> 22023');
select is((select (pg_temp.evsnap(array['fxp']) = ev and ev <> '-' and pg_temp.na('Rfp') = n and n = '1')::text from _fxp_pre), 'true', 'AC-T2-21 ... none of those changed the row or the action log (one action from the earlier real fix)');
select is(pg_temp.res(pg_temp.fix('Rfp', 'fxp', '{"price_min": 14}'::jsonb, null, 'runner')), 'forbidden', 'AC-T2-21 p_by runner -> forbidden (fixes are owner-only)');
select is((select (pg_temp.evsnap(array['fxp']) = ev and n = '1' and pg_temp.na('Rfp') = '1')::text from _fxp_pre), 'true', 'AC-T2-21 ... and nothing changed');
select is(pg_temp.res(pg_temp.v('postgres', format('private.takedown_fix(999999999, %L::uuid, ''{"price_min": 14}''::jsonb, null, ''owner'')', pg_temp.id('fxp')))), 'no_request', 'AC-T2-21 an unknown request -> no_request');
-- takedown_same
create function pg_temp.same(p_name text, p_vals text) returns text language sql as $$
  select pg_temp.q(format($f$private.takedown_same((select e from public.events e where e.id = %L), %L::jsonb)$f$, pg_temp.id(p_name), p_vals)) $$;
select is(pg_temp.same('fxa', '{"bogus": 1}'), 'false', 'AC-T2-21 takedown_same(e, {"bogus": 1}) -> false (not a column)');
select is(pg_temp.same('fxa', '{}'), 'false', 'AC-T2-21 takedown_same(e, {}) -> false');
select is(pg_temp.same('fxa', '[1]'), 'false', 'AC-T2-21 takedown_same(e, [1]) -> false');
select is(pg_temp.same('fxa', (select jsonb_build_object('starts_at', to_jsonb(starts_at), 'bogus', 1)::text from public.events where id = pg_temp.id('fxa'))), 'false', 'AC-T2-21 takedown_same(e, {starts_at: <stored>, bogus: 1}) -> false');
select is(pg_temp.same('fxa', (select jsonb_build_object('starts_at', to_jsonb(starts_at))::text from public.events where id = pg_temp.id('fxa'))), 'true', 'control: takedown_same with the stored starts_at -> true');
select is(pg_temp.same('fxa', (select jsonb_build_object('starts_at', pg_temp.pst(starts_at))::text from public.events where id = pg_temp.id('fxa'))), 'true', 'AC-T2-21 a timestamp written with -08:00 equals the stored one');
select is(pg_temp.same('fxa', (select jsonb_build_object('starts_at', pg_temp.pst(starts_at + interval '1 minute'))::text from public.events where id = pg_temp.id('fxa'))), 'false', 'AC-T2-21 ... and one minute off is not equal');
select is(pg_temp.same('fxp', '{"price_min": 12}'), 'true', 'AC-T2-21 {"price_min": 12} equals the stored 12.00');
select is(pg_temp.same('fxp', '{"price_min": 12, "price_max": 5}'), 'false', 'AC-T2-21 a second key that differs makes it false');
select is(pg_temp.same('fxp', '{"price_min": "oops"}'), 'false', 'AC-T2-21 a value that does not cast -> false (no error)');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T2-22: takedown_site_expect
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.sx(p_k text) returns text language sql as $$
  select pg_temp.q(format($f$(select coalesce(string_agg((o ->> 'slug') || ':' || (o ->> 'feed') || ':' || (o ->> 'page') || ':' || ((o ->> 'id') = (select e.id::text from public.events e where e.slug = o ->> 'slug'))::text, ',' order by o ->> 'slug'), '')
     from jsonb_array_elements(private.takedown_site_expect(%s)) o)$f$, pg_temp.r(p_k))) $$;
create function pg_temp.live_on_site(p_name text) returns text language sql as $$
  select pg_temp.q(format($f$(select (exists (select 1 from public.list_events(120) l where l.id = e.id))::text || ':' || (exists (select 1 from jsonb_array_elements(public.list_event_pages() -> 'pages') p where p ->> 'slug' = e.slug))::text
     from public.events e where e.id = %L)$f$, pg_temp.id(p_name))) $$;
select pg_temp.putx('s1', 'td-org', 'Basil Kite Fest', 75);
select pg_temp.rq('Rs1', 191);
select is(pg_temp.res(pg_temp.hide('Rs1', array['s1'], 'owner')), 'ok', 'fixture: s1 hidden');
select is(pg_temp.sx('Rs1'), pg_temp.slug('s1') || ':false:false:true', 'AC-T2-22 a hidden upcoming event -> feed:false, page:false (with its id)');
select is(pg_temp.jp(pg_temp.undo('Rs1'), array['reverted']), '1', 'fixture: s1 restored to published');
select is(pg_temp.sx('Rs1') || '|' || pg_temp.live_on_site('s1'), pg_temp.slug('s1') || ':true:true:true|true:true', 'AC-T2-22 restored to published upcoming -> feed:true, page:true (and the site functions agree)');
select pg_temp.putx('s2', 'td-agg', 'Saltbush Sax Quartet', 76);
select pg_temp.rq('Rs2', 192);
select is(pg_temp.es('s2') || ' ' || pg_temp.res(pg_temp.hide('Rs2', array['s2'], 'owner')) || ' ' || pg_temp.jp(pg_temp.undo('Rs2'), array['reverted']), 'pending|false|<null> ok 1', 'fixture: s2 (pending) hidden then restored');
select is(pg_temp.es('s2') || ' ' || pg_temp.sx('Rs2'), 'pending|false|<null> ' || pg_temp.slug('s2') || ':false:false:true', 'AC-T2-22 restored to pending -> feed:false, page:false');
select pg_temp.putx('s3', 'td-org', 'Dune Lantern Stroll', 77);
select pg_temp.putx('s3', 'td-org', 'Dune Lantern Stroll', 77, '19:00', 1, null, null, true);
select pg_temp.rq('Rs3', 193);
select is(pg_temp.es('s3') || ' ' || pg_temp.live_on_site('s3'), 'cancelled|false|<null> false:true', 'fixture: s3 is cancelled with published_at set (not in the feed, on the page list)');
select is(pg_temp.res(pg_temp.hide('Rs3', array['s3'], 'owner')) || ' ' || pg_temp.jp(pg_temp.undo('Rs3'), array['reverted']) || ' ' || split_part(pg_temp.es('s3'), '|', 1), 'ok 1 cancelled', 'fixture: s3 hidden then restored to cancelled');
select is(pg_temp.sx('Rs3'), pg_temp.slug('s3') || ':false:true:true', 'AC-T2-22 a cancelled event with published_at set -> feed:false, page:true');
select pg_temp.putx('mp_s', 'td-org', 'Thistle Banjo Social', 78);
select pg_temp.putx('mp_l', 'td-org', 'Sumac Trombone Hour', 78, '19:00', 2);
update public.events set created_at = now() - interval '3 days' where id = pg_temp.id('mp_s');
select is(pg_temp.x('postgres', format($$select private.merge_events(%L, %L, 'rule:dedupe_guard', 't51 merge')$$, pg_temp.id('mp_s'), pg_temp.id('mp_l'))), 'OK', 'fixture: mp_l is merged into mp_s');
select pg_temp.rq('Rs4', 194);
select is(pg_temp.res(pg_temp.hide('Rs4', array['mp_l'], 'owner')), 'ok', 'fixture: hiding the merged loser hides its survivor');
select is(pg_temp.sx('Rs4'), pg_temp.slug('mp_s') || ':false:false:true', 'AC-T2-22 a merged loser target reports its survivor (one entry, the survivor''s id and slug)');
select pg_temp.rq('Rs5', 195);
select is(pg_temp.q(format($f$private.takedown_site_expect(%s)::text$f$, pg_temp.r('Rs5'))), '[]', 'AC-T2-22 a request with no event actions -> []');
select is(pg_temp.q(format($f$private.takedown_site_expect(%s)::text$f$, pg_temp.r('Rf4'))) like '%' || pg_temp.slug('f4') || '%' and split_part(pg_temp.sx('Rf4'), ':', 2) || ':' || split_part(pg_temp.sx('Rf4'), ':', 3) = pg_temp.live_on_site('f4'), true,
  'AC-T2-22 a fix_event target is listed too, and feed/page agree with what list_events(120) and list_event_pages() return for it');
select is(pg_temp.q(format($f$private.takedown_site_expect(%s)::text$f$, pg_temp.r('Rso'))) like '%' || pg_temp.slug('so') || '%' and pg_temp.q(format($f$private.takedown_site_expect(%s)::text$f$, pg_temp.r('Rso'))) like '%' || pg_temp.slug('sh') || '%', true,
  'AC-T2-22 undone actions still count: the stop request lists both its events');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T2-20 (re-run): running the whole migration again changes nothing.
-- RERUN-BODY: implementer pastes supabase/migrations/20261207000200_takedown_act.sql here, between the $mig$ tags (Learnings 2026-12-03:
--   a guard-only block passes vacuously). Until the placeholder line below is replaced, the guard assertion fails on purpose.
-- Last on purpose: every fixture above exists, so takedown_actions has rows and the functions are all in place when the snapshot is taken.
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.live(false);
create temp table _td2_mig as select $mig$
-- RERUN-BODY placeholder: replace this line with the whole text of supabase/migrations/20261207000200_takedown_act.sql
$mig$::text as body;
select ok(position('RERUN-BODY' in (select body from _td2_mig)) = 0
      and position('private.takedown_actions' in (select body from _td2_mig)) > 0
      and position('takedown_hide' in (select body from _td2_mig)) > 0
      and position('cluster_and_publish' in (select body from _td2_mig)) > 0
      and position('admin_update_event' in (select body from _td2_mig)) > 0,
  'AC-T2-20 the whole migration body is pasted into this test (the RERUN-BODY placeholder is gone)');
create temp table _td2_snap as select
  pg_temp.snap('private.takedown_actions') as acts,
  pg_temp.snap('private.takedown_requests') as reqs,
  (select md5(string_agg(pg_get_functiondef(p.oid), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'private' and p.proname in ('apply_event_patch', 'takedown_runner_ok', 'takedown_hide', 'takedown_stop_source', 'takedown_fix', 'takedown_same', 'takedown_undo',
                                                  'takedown_site_expect', 'takedown_record_issue', 'takedown_resolve_events', 'takedown_resolve_source', 'takedown_relist_check', 'cluster_and_publish'))
       or (n.nspname = 'public' and p.proname = 'admin_update_event')) as defs,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'private' and p.proname in ('apply_event_patch', 'takedown_runner_ok', 'takedown_hide', 'takedown_stop_source', 'takedown_fix', 'takedown_same', 'takedown_undo',
                                                  'takedown_site_expect', 'takedown_record_issue', 'takedown_resolve_events', 'takedown_resolve_source', 'takedown_relist_check', 'cluster_and_publish'))
       or (n.nspname = 'public' and p.proname = 'admin_update_event')) as n_defs,
  (select md5(string_agg(p.oid::regprocedure::text || ':' || coalesce(p.proacl::text, 'null'), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')) as fn_acl,
  (select md5(string_agg(c.relname || ':' || coalesce(c.relacl::text, 'null') || ':' || c.relrowsecurity::text || c.relforcerowsecurity::text, '|' order by c.relname)) from pg_class c
    join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'private') and c.relkind in ('r', 'S')) as rel_acl,
  (select count(*) from cron.job where jobname like 'tv-%') as jobs;
select is(case when position('RERUN-BODY' in (select body from _td2_mig)) = 0 then pg_temp.x('postgres', (select body from _td2_mig)) else 'placeholder not replaced' end,
  'OK', 'AC-T2-20 the whole migration re-runs without error');
select is((select (pg_temp.snap('private.takedown_actions') = acts and acts not like 'ERR:%' and acts <> '-')::text from _td2_snap), 'true', 'AC-T2-20 re-run leaves every takedown_actions row unchanged (and the table has rows)');
select is((select (pg_temp.snap('private.takedown_requests') = reqs and reqs <> '-' and position('RERUN-BODY' in (select body from _td2_mig)) = 0)::text from _td2_snap), 'true', 'AC-T2-20 ... and every takedown_requests row');
select is((select ((select md5(string_agg(pg_get_functiondef(p.oid), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'private' and p.proname in ('apply_event_patch', 'takedown_runner_ok', 'takedown_hide', 'takedown_stop_source', 'takedown_fix', 'takedown_same', 'takedown_undo',
                                                  'takedown_site_expect', 'takedown_record_issue', 'takedown_resolve_events', 'takedown_resolve_source', 'takedown_relist_check', 'cluster_and_publish'))
       or (n.nspname = 'public' and p.proname = 'admin_update_event')) = defs and n_defs = 14)::text from _td2_snap), 'true',
  'AC-T2-20 re-run leaves the fourteen function definitions (the twelve T2 functions, cluster_and_publish, admin_update_event) byte-identical, all fourteen present');
select is((select ((select md5(string_agg(p.oid::regprocedure::text || ':' || coalesce(p.proacl::text, 'null'), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')) = fn_acl and to_regprocedure('private.takedown_hide(bigint, uuid[], text)') is not null)::text from _td2_snap), 'true', 'AC-T2-20 re-run leaves every function ACL unchanged');
select is((select ((select md5(string_agg(c.relname || ':' || coalesce(c.relacl::text, 'null') || ':' || c.relrowsecurity::text || c.relforcerowsecurity::text, '|' order by c.relname)) from pg_class c
    join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'private') and c.relkind in ('r', 'S')) = rel_acl and to_regclass('private.takedown_actions') is not null)::text from _td2_snap), 'true',
  'AC-T2-20 re-run leaves every table and sequence ACL and RLS flag unchanged');
select is((select ((select count(*) from cron.job where jobname like 'tv-%') = jobs and position('RERUN-BODY' in (select body from _td2_mig)) = 0)::text from _td2_snap), 'true', 'AC-T2-20 re-run leaves the cron job count alone (T2 adds none)');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join (values ('anon'), ('authenticated'), ('service_role'), ('public')) r(role)
    where n.nspname = 'private' and p.proname in ('apply_event_patch', 'takedown_hide', 'takedown_stop_source', 'takedown_fix', 'takedown_undo', 'takedown_same') and has_function_privilege(r.role, p.oid, 'EXECUTE'))::text
   || '|' || (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname in ('apply_event_patch', 'takedown_hide', 'takedown_stop_source', 'takedown_fix', 'takedown_undo', 'takedown_same'))::text$$,
  '0|6', 'AC-T2-20 after the re-run still no T2 function is executable by anon, authenticated, service_role or PUBLIC');

select * from finish();
rollback;
