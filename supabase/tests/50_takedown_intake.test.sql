-- Takedown autopilot T1 (#193, Spec_Takedown_Autopilot §I2/§I3/§P-7, AC-T1-03..08). Written FIRST (TDD): every check fails until
-- 20261207000100_takedown_intake.sql exists. Census edits for this migration live in 01, 14, 36 and 37 (step 1.7).
-- AC map: T1-03 ACL/RLS + exact function shapes + re-run, T1-04 ingest, T1-05 check_takedown, T1-06 http_outcome, T1-07 run_notify + cron,
--         T1-08 retention. Extra contract checks (I3): update / mark / arm / open_work / report.
-- Every call into code under test goes through pg_temp.v / x / q, so a missing object fails one assertion instead of aborting the file.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------------------------------
-- Helpers: ctx/v/x/q/err/errm/snap/n/eq/t/jb verbatim from 48_duplicate_guard.test.sql.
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

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T1-03: tables, RLS, privileges, exact function shapes
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.eq($$(select count(*) from pg_class c where c.oid in ('private.takedown_requests'::regclass, 'private.takedown_state'::regclass)
   and c.relrowsecurity and c.relforcerowsecurity)$$, '2', 'AC-T1-03 takedown_requests and takedown_state have RLS enabled and forced');
select pg_temp.eq($$(select count(*) from pg_policy where polrelid in ('private.takedown_requests'::regclass, 'private.takedown_state'::regclass))$$, '0',
  'AC-T1-03 ... and no policies');
select pg_temp.eq($$(select count(*) from pg_class c
     cross join (values ('anon'), ('authenticated'), ('service_role')) r(role)
     cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
    where c.oid in ('private.takedown_requests'::regclass, 'private.takedown_state'::regclass) and has_table_privilege(r.role, c.oid, p.priv))$$, '0',
  'AC-T1-03 anon, authenticated and service_role have no table privilege on either table');
select pg_temp.eq($$(select count(*) from (values ('private.takedown_requests'), ('private.takedown_state')) t(tbl)
     join pg_attribute a on a.attrelid = t.tbl::regclass and a.attnum > 0 and not a.attisdropped
     cross join (values ('anon'), ('authenticated'), ('service_role')) r(role)
     cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(priv)
    where has_column_privilege(r.role, t.tbl::regclass, a.attnum, p.priv))$$, '0', 'AC-T1-03 ... nor any column privilege');
select pg_temp.eq($$(select count(*) from (values ('anon'), ('authenticated'), ('service_role')) r(role)
    where has_sequence_privilege(r.role, pg_get_serial_sequence('private.takedown_requests', 'id'), 'USAGE')
       or has_sequence_privilege(r.role, pg_get_serial_sequence('private.takedown_requests', 'id'), 'SELECT')
       or has_sequence_privilege(r.role, pg_get_serial_sequence('private.takedown_requests', 'id'), 'UPDATE'))$$, '0',
  'AC-T1-03 ... nor any privilege on the id sequence (and the sequence exists)');
select pg_temp.eq($$(select count(*)::text || '|' || bool_and(id)::text || '|' || bool_and(armed_at is null and last_ok_at is null and alarm_at is null)::text
   from private.takedown_state)$$, '1|true|true', 'AC-T1-03 the single state row exists with armed_at, last_ok_at and alarm_at null');
select pg_temp.eq($$(select count(*) from private.takedown_requests)$$, '0', 'AC-T1-03 takedown_requests starts empty');
select ok(to_regclass('private.takedown_requests') is not null and pg_temp.x('service_role', 'select 1 from private.takedown_requests') like 'ERR:42501%', 'AC-T1-03 service_role cannot read takedown_requests (the table exists)');
select ok(to_regclass('private.takedown_state') is not null and pg_temp.x('anon', 'select 1 from private.takedown_state') like 'ERR:42501%', 'AC-T1-03 anon cannot read takedown_state (the table exists)');
select pg_temp.eq($$(select string_agg(format('%s(%s):%s:%s', p.proname, oidvectortypes(p.proargtypes), p.prosecdef::text, (p.proconfig = array['search_path=""'])::text), ',' order by p.proname)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname in ('check_takedown', 'takedown_arm', 'takedown_http_outcome', 'takedown_ingest', 'takedown_mark',
                                                   'takedown_open_work', 'takedown_report', 'takedown_update'))$$,
  'check_takedown(timestamp with time zone):true:true,takedown_arm(boolean):true:true,takedown_http_outcome(bigint):true:true,'
  || 'takedown_ingest(jsonb):true:true,takedown_mark(boolean, text):true:true,takedown_open_work(timestamp with time zone):false:true,'
  || 'takedown_report(timestamp with time zone, timestamp with time zone):true:true,takedown_update(bigint, jsonb):true:true',
  'AC-T1-03 the eight T1 functions exist with these signatures, security definer (open_work: invoker), search_path pinned');
select pg_temp.eq($$(select (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     cross join (values ('anon'), ('authenticated'), ('service_role'), ('public')) r(role)
    where n.nspname = 'private' and p.proname in ('check_takedown', 'takedown_arm', 'takedown_http_outcome', 'takedown_ingest', 'takedown_mark',
                                                  'takedown_open_work', 'takedown_report', 'takedown_update', 'retention_sweep')
      and has_function_privilege(r.role, p.oid, 'EXECUTE'))::text || '|' || (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname in ('check_takedown', 'takedown_arm', 'takedown_http_outcome', 'takedown_ingest', 'takedown_mark',
                                                  'takedown_open_work', 'takedown_report', 'takedown_update', 'retention_sweep'))::text)$$, '0|9',
  'AC-T1-03 none of the nine functions (eight T1 + retention_sweep) is executable by anon, authenticated, service_role or PUBLIC (0 executable | 9 exist)');
select ok(to_regprocedure('private.takedown_ingest(jsonb)') is not null and pg_temp.v('service_role', $$private.takedown_ingest('{}'::jsonb)$$) like 'ERR:42501%', 'AC-T1-03 service_role calling takedown_ingest -> 42501 (the function exists)');
select ok(to_regprocedure('private.check_takedown(timestamptz)') is not null and pg_temp.v('user', $$private.check_takedown()$$) like 'ERR:42501%', 'AC-T1-03 authenticated calling check_takedown -> 42501 (the function exists)');
select pg_temp.eq($$(select (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname like 'takedown%' or p.proname like 'svc\_takedown%'))::text || '|' || (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname like 'takedown\_%')::text)$$, '0|7', 'AC-T1-03 T1 adds no function to the public schema (0 in public | 7 takedown_* in private)');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T1-04: takedown_ingest
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.eq($$(pg_temp.jb(pg_temp.ing(pg_temp.pl(1, jsonb_build_object('received_at', to_char((now() - interval '5 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))))
   ->> 'new')$$, 'true', 'AC-T1-04 a new msg_key -> {new: true}');
select pg_temp.eq($$(select (state || '|' || kind || '|' || auth || '|' || origin || '|' || has_attachments::text || '|' || truncated::text || '|' || legal::text
   || '|' || cardinality(links)::text || '|' || (dup_of is null)::text || '|' || (stored_at is not null)::text) from private.takedown_requests where id = pg_temp.rid(1))$$,
  'new|unclassified|unknown|mail|false|false|false|1|true|true', 'AC-T1-04 ... the row has the defaults (new, unclassified, auth unknown, origin mail) and the payload facts');
select pg_temp.eq($$(select from_domain || '|' || envelope_from || '|' || header_from || '|' || message_id || '|' || subject || '|' || body_text || '|' || links[1]
   from private.takedown_requests where id = pg_temp.rid(1))$$,
  'example.org|sender@example.org|sender@example.org|<m1@example.org>|Please remove our event|Hello, please remove it.|lake-fest-a1b2c3',
  'AC-T1-04 ... and stores the exact strings it was given');
create temp table ing1 as select pg_temp.rid(1) as id;  -- null until the table exists (rid never raises)
select pg_temp.eq($$(pg_temp.jb(pg_temp.ing(pg_temp.pl(1))) ->> 'new') || '|' || ((pg_temp.jb(pg_temp.ing(pg_temp.pl(1))) ->> 'id')::bigint = (select id from ing1))::text$$,
  'false|true', 'AC-T1-04 the same msg_key -> the same id, {new: false}');
select pg_temp.eq($$(select count(*) from private.takedown_requests where msg_key = pg_temp.mk(1))$$, '1', 'AC-T1-04 ... and still exactly one row');
-- same Message-ID three days later -> duplicate, ignored
select pg_temp.eq($$(((pg_temp.jb(pg_temp.ing(pg_temp.pl(2, jsonb_build_object('message_id', '<m1@example.org>',
     'received_at', to_char((now() - interval '2 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))))) ->> 'dup_of')::bigint) = (select id from ing1))$$, 'true',
  'AC-T1-04 the same message_id received 3 days later -> {dup_of: first id}');
select pg_temp.eq($$(select state || '|' || (dup_of = (select id from ing1))::text from private.takedown_requests where id = pg_temp.rid(2))$$, 'ignored|true',
  'AC-T1-04 ... the row is stored with dup_of set and state ignored');
-- a message_id first seen more than 14 days ago is not a duplicate
select pg_temp.eq($$(pg_temp.jb(pg_temp.ing(pg_temp.pl(3, jsonb_build_object('message_id', '<old@example.org>',
     'received_at', to_char((now() - interval '40 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))))) ->> 'new')$$, 'true', 'AC-T1-04 control: an old message (setup)');
select pg_temp.eq($$(pg_temp.jb(pg_temp.ing(pg_temp.pl(4, jsonb_build_object('message_id', '<old@example.org>',
     'received_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))))) ->> 'new')$$, 'true', 'AC-T1-04 the same message_id 40 days after the first is stored as a new request');
select pg_temp.eq($$(select coalesce(dup_of::text, 'none') || '|' || state from private.takedown_requests where id = pg_temp.rid(4))$$, 'none|new',
  'AC-T1-04 ... it is not a duplicate (dup_of null) and stays new');
-- refusals: each is rejected (22023 or 23514) and leaves no row
select ok(pg_temp.refused(pg_temp.v('postgres', format('private.takedown_ingest(%L::jsonb)', pg_temp.pl(10, '{"bogus_key": 1}')::text))), 'AC-T1-04 an unknown key is refused');
select ok(pg_temp.v('postgres', format('private.takedown_ingest(%L::jsonb)', pg_temp.pl(10, '{"bogus_key": 1}')::text)) like 'ERR:22023%', 'AC-T1-04 ... with 22023');
select ok(pg_temp.refused(pg_temp.ing(pg_temp.pl(11, jsonb_build_object('from_domain', E'evil\n.com')))), 'AC-T1-04 from_domain with a newline is refused');
select ok(pg_temp.refused(pg_temp.ing(pg_temp.pl(12, '{"from_domain": "localhost"}'))), 'AC-T1-04 from_domain localhost is refused');
select ok(pg_temp.refused(pg_temp.ing(pg_temp.pl(13, '{"message_id": "<a b>"}'))), 'AC-T1-04 message_id <a b> is refused');
select ok(pg_temp.refused(pg_temp.ing(pg_temp.pl(14, '{"links": ["x"]}'))), 'AC-T1-04 links [x] is refused');
select ok(pg_temp.refused(pg_temp.ing(pg_temp.pl(15, jsonb_build_object('subject', repeat('s', 201))))), 'AC-T1-04 a 201-character subject is refused');
select ok(pg_temp.refused(pg_temp.ing(pg_temp.pl(16, '{"msg_key": "m-bad"}'))), 'AC-T1-04 a malformed msg_key is refused');
select ok(pg_temp.refused(pg_temp.ing(pg_temp.pl(17, '{"auto_kind": "spam"}'))), 'AC-T1-04 an auto_kind outside the list is refused');
select pg_temp.eq($$(select count(*) from private.takedown_requests where msg_key in (pg_temp.mk(10), pg_temp.mk(11), pg_temp.mk(12), pg_temp.mk(13), pg_temp.mk(14), pg_temp.mk(15), pg_temp.mk(16), pg_temp.mk(17)))$$,
  '0', 'AC-T1-04 ... and none of the refused payloads left a row');
select pg_temp.eq($$(select count(*) from private.takedown_requests)$$, '4', 'AC-T1-04 exactly the four accepted rows exist (1, 2, 3, 4)');
-- boundary values that must be accepted
select pg_temp.eq($$(pg_temp.jb(pg_temp.ing(pg_temp.pl(18, jsonb_build_object('subject', repeat('s', 200), 'auto_kind', 'bounce')))) ->> 'new')$$, 'true',
  'AC-T1-04 a 200-character subject and auto_kind bounce are accepted');

-- ---------------------------------------------------------------------------------------------------------------------
-- I3 contract checks that AC-T1-05 and the runner rely on: update, mark, arm, open_work, report
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.eq($$private.takedown_update(pg_temp.rid(1), '{"kind": "spam", "state": "done", "parsed": {"why": "test"}}'::jsonb)$$, 'true', 'I3 takedown_update with allowed keys -> true');
select pg_temp.eq($$(select kind || '|' || state || '|' || (parsed ->> 'why') || '|' || (updated_at >= stored_at)::text from private.takedown_requests where id = pg_temp.rid(1))$$,
  'spam|done|test|true', 'I3 ... the row carries the new values and updated_at moved');
select ok(pg_temp.v('postgres', $$private.takedown_update(pg_temp.rid(1), '{"msg_key": "x"}'::jsonb)$$) like 'ERR:22023%', 'I3 takedown_update with a key outside the list (msg_key) -> 22023');
select ok(pg_temp.v('postgres', $$private.takedown_update(pg_temp.rid(1), '{"state": "bogus"}'::jsonb)$$) like 'ERR:23514%', 'I3 takedown_update with a bad state -> 23514 (table CHECK)');
select pg_temp.eq($$(select state from private.takedown_requests where id = pg_temp.rid(1))$$, 'done', 'I3 ... and the refused update changed nothing');
select ok(pg_temp.v('postgres', $$private.takedown_mark(false, 'Bad Code!')$$) like 'ERR:22023%', 'I3 takedown_mark(false, ''Bad Code!'') -> 22023');
select pg_temp.x('postgres', $$select private.takedown_mark(false, 'kv_list')$$);
select pg_temp.eq($$(select last_error_code || '|' || (last_error_at is not null)::text || '|' || (last_ok_at is null)::text from private.takedown_state)$$, 'kv_list|true|true',
  'I3 takedown_mark(false, kv_list) records the code and time, not an ok');
select pg_temp.x('postgres', $$select private.takedown_mark(true, null)$$);
select pg_temp.eq($$(select (last_ok_at is not null)::text from private.takedown_state)$$, 'true', 'I3 takedown_mark(true, null) sets last_ok_at');
select pg_temp.eq($$(private.takedown_arm(true) ->> 'armed_at') is not null$$, 'true', 'I3 takedown_arm(true) returns the row with armed_at set');
select pg_temp.eq($$(select (armed_at is not null)::text from private.takedown_state)$$, 'true', 'I3 ... and stores it');
select pg_temp.eq($$(private.takedown_arm(false) ->> 'armed_at') is null$$, 'true', 'I3 takedown_arm(false) clears armed_at');
select pg_temp.eq($$(select (armed_at is null)::text from private.takedown_state)$$, 'true', 'I3 ... in the table');

-- open_work: state new AND no dup_of AND no auto_kind AND retry_after due, OR site_state pending. Rows: 1 (done), 2 (dup), 3 (old new), 4 (new), 18 (bounce).
select pg_temp.eq($$private.takedown_open_work(now())$$, '2', 'I3 open_work counts the two clean new rows (3 and 4); a done row, a duplicate and an auto_kind row do not count');
select pg_temp.x('postgres', $$select private.takedown_update(pg_temp.rid(3), jsonb_build_object('retry_after', now() + interval '1 hour'))$$);
select pg_temp.eq($$private.takedown_open_work(now())$$, '1', 'I3 open_work: a row with retry_after in the future waits');
select pg_temp.eq($$private.takedown_open_work(now() + interval '2 hours')$$, '2', 'I3 ... and counts once p_now passes retry_after');
select pg_temp.x('postgres', $$select private.takedown_update(pg_temp.rid(18), '{"site_state": "pending"}'::jsonb)$$);
select pg_temp.eq($$private.takedown_open_work(now())$$, '2', 'I3 open_work: site_state pending counts even with an auto_kind');
select pg_temp.x('postgres', $$select private.takedown_update(pg_temp.rid(1), '{"site_state": "cleared"}'::jsonb)$$);
select pg_temp.eq($$private.takedown_open_work(now())$$, '2', 'I3 ... and site_state cleared does not');

-- report: typed fields only, never subject or body
create temp table rep as select pg_temp.jb(pg_temp.q($q$private.takedown_report(now() - interval '30 days', now() + interval '1 day')$q$)) as j;
select pg_temp.eq($$(select string_agg(k, ',' order by k collate "C") from (select jsonb_object_keys(j -> 'state') k from rep) s)$$,
  'armed_at,last_error_at,last_error_code,last_ok_at', 'I3 takedown_report state has exactly armed_at, last_ok_at, last_error_code, last_error_at');
select pg_temp.eq($$(select jsonb_array_length(j -> 'rows') from rep)$$, '4', 'I3 takedown_report rows: ids 1, 2, 4 and 18 (row 3 was received 40 days ago and is still new, so it is outside the window)');
select pg_temp.eq($$(select string_agg(k, ',' order by k collate "C") from (select jsonb_object_keys(j -> 'rows' -> 0) k from rep) s)$$,
  'ask,auto_kind,dup_of,fix_field,from_domain,id,kind,legal,origin,owner_answer,owner_answered_at,received_at,site_cleared_at,site_state,slugs,source_slug,state',
  'I3 each takedown_report row has exactly the 17 typed fields');
select pg_temp.eq($$(select (j::text like '%Please remove our event%' or j::text like '%Hello, please remove it.%' or j::text like '%sender@example.org%' or j::text like '%m1@example.org%')::text from rep)$$,
  'false', 'I3 takedown_report never carries a subject, body, address or message id');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T1-06: takedown_http_outcome (real function, before any override below)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.eq($$private.takedown_http_outcome(-1)$$, 'unknown', 'AC-T1-06 takedown_http_outcome(-1) -> unknown, no exception');
select pg_temp.eq($$private.takedown_http_outcome(null)$$, 'unknown', 'AC-T1-06 takedown_http_outcome(null) -> unknown, no exception');
insert into net._http_response (id, status_code, content_type, content) values
  (-101, 200, 'application/json', '{"sent": true, "kind": "autopilot_down"}'),
  (-102, 200, 'application/json', '{"skipped": "budget", "kind": "autopilot_down"}'),
  (-103, 502, 'application/json', '{"error": "unavailable"}'),
  (-104, 200, 'text/plain', 'not json'),
  (-105, 500, 'application/json', '{"sent": true}');
select pg_temp.eq($$private.takedown_http_outcome(-101)$$, 'sent', 'AC-T1-06 a 2xx with {sent: true} -> sent');
select pg_temp.eq($$private.takedown_http_outcome(-102)$$, 'not_sent', 'AC-T1-06 a 2xx {skipped: budget} -> not_sent');
select pg_temp.eq($$private.takedown_http_outcome(-103)$$, 'not_sent', 'AC-T1-06 a 5xx -> not_sent');
select pg_temp.eq($$private.takedown_http_outcome(-104)$$, 'not_sent', 'AC-T1-06 a body that is not JSON -> not_sent, no exception');
select pg_temp.eq($$private.takedown_http_outcome(-105)$$, 'not_sent', 'AC-T1-06 a 500 even with {sent: true} -> not_sent');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T1-07: run_notify and the cron job (Vault configured as in 37_autopilot, so a NULL means the call was refused)
-- ---------------------------------------------------------------------------------------------------------------------
delete from vault.secrets where name in ('project_url', 'notify_function_url', 'notify_cron_secret');
select pg_temp.eq($$private.run_notify('autopilot_down', null, 'takedown_stale') is null$$, 'true', 'AC-T1-07 with Vault unconfigured run_notify returns null even for takedown_stale (control for the checks below)');
select vault.create_secret('https://abcdefghijklmnop.supabase.test', 'project_url');
select pg_temp.x('postgres', $$select private.set_notify_secret('notify_cron_secret', 'local-test-bearer')$$);
select pg_temp.x('postgres', $$select private.set_notify_secret('notify_function_url', 'https://abcdefghijklmnop.supabase.test/functions/v1/weekly-email')$$);
create temp table q07 as select count(*) as n from net.http_request_queue;
select pg_temp.t($$private.run_notify('autopilot_down', null, 'takedown_stale') is not null$$, 'AC-T1-07 run_notify(''autopilot_down'', null, ''takedown_stale'') passes the guards and queues');
select is(pg_temp.last_body(), '{"kind": "autopilot_down", "reason": "takedown_stale"}', 'AC-T1-07 ... body {kind: autopilot_down, reason: takedown_stale}');
select pg_temp.eq($$private.run_notify('autopilot_down', null, 'bogus')$$, '<null>', 'AC-T1-07 reason bogus -> null');
select pg_temp.eq($$private.run_notify('weekly', null, 'takedown_stale')$$, '<null>', 'AC-T1-07 takedown_stale is only a reason of autopilot_down: weekly with a reason -> null');
select pg_temp.eq($$private.run_notify('autopilot_down')$$, '<null>', 'AC-T1-07 autopilot_down without a reason -> null');
select pg_temp.eq($$(select count(*) from net.http_request_queue) - (select n from q07)$$, '1', 'AC-T1-07 exactly one request was queued by the four calls after the baseline (only takedown_stale)');
select pg_temp.eq($$(select schedule || '|' || command from cron.job where jobname = 'tv-takedown-watch')$$, '45 * * * *|select private.check_takedown()',
  'AC-T1-07 cron tv-takedown-watch runs select private.check_takedown() at 45 * * * *');
select pg_temp.eq($$(select count(*) from cron.job where jobname = 'tv-takedown-watch')$$, '1', 'AC-T1-07 ... exactly one such job');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T1-08: retention (400 days; the identifying columns are blanked, the typed facts stay)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.eq($$(pg_temp.jb(pg_temp.ing(pg_temp.pl(30, jsonb_build_object('message_id', '<r401@example.org>', 'received_at', to_char((now() - interval '401 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))))) ->> 'new')$$, 'true', 'AC-T1-08 setup: a request received 401 days ago');
select pg_temp.eq($$(pg_temp.jb(pg_temp.ing(pg_temp.pl(31, jsonb_build_object('message_id', '<r399@example.org>', 'received_at', to_char((now() - interval '399 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))))) ->> 'new')$$, 'true', 'AC-T1-08 setup: a request received 399 days ago');
select pg_temp.x('postgres', $$select private.takedown_update(pg_temp.rid(30), '{"kind": "spam", "state": "done", "parsed": {"a": 1}}'::jsonb)$$);
select pg_temp.x('postgres', $$select private.takedown_update(pg_temp.rid(31), '{"kind": "spam", "state": "done", "parsed": {"a": 1}}'::jsonb)$$);
create temp table ret_before as select pg_temp.rid(31) as id, pg_temp.snap(format('(select * from private.takedown_requests where id = %s)', coalesce(pg_temp.rid(31), -1))) as h;
select pg_temp.x('postgres', $$select private.retention_sweep()$$);
select pg_temp.eq($$(select concat_ws('|', envelope_from is null, header_from is null, subject is null, body_text is null, message_id is null, parsed is null)
   from private.takedown_requests where id = pg_temp.rid(30))$$, 't|t|t|t|t|t', 'AC-T1-08 401 days: envelope_from, header_from, subject, body_text, message_id and parsed are null');
select pg_temp.eq($$(select concat_ws('|', from_domain, kind, state) from private.takedown_requests where id = pg_temp.rid(30))$$, 'example.org|spam|done',
  'AC-T1-08 ... and from_domain, kind and state are kept');
select pg_temp.eq($$(select count(*) from private.takedown_requests where id = pg_temp.rid(30))$$, '1', 'AC-T1-08 ... the row itself is kept');
select pg_temp.eq($$(select (pg_temp.snap(format('(select * from private.takedown_requests where id = %s)', b.id)) = b.h)::text from ret_before b)$$, 'true',
  'AC-T1-08 399 days: the row is byte-for-byte unchanged');
select pg_temp.eq($$(select concat_ws('|', subject, message_id, body_text) from private.takedown_requests where id = pg_temp.rid(31))$$,
  'Please remove our event|<r399@example.org>|Hello, please remove it.', 'AC-T1-08 ... subject, message_id and body_text are still there');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T1-03 (last part): re-running the whole migration changes nothing.
-- RERUN-BODY: implementer pastes supabase/migrations/20261207000100_takedown_intake.sql here, between the $mig$ tags (Learnings 2026-12-03:
--   a guard-only block passes vacuously). Until the placeholder line below is replaced, the guard assertion fails on purpose.
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.x('postgres', $$select private.takedown_arm(true)$$);
select pg_temp.x('postgres', $$select private.takedown_mark(true, null)$$);
create temp table _td_mig as select $mig$
-- RERUN-BODY: implementer pastes supabase/migrations/20261207000100_takedown_intake.sql here
$mig$::text as body;
select ok(position('RERUN-BODY' in (select body from _td_mig)) = 0
      and position('private.takedown_requests' in (select body from _td_mig)) > 0
      and position('check_takedown' in (select body from _td_mig)) > 0
      and position('tv-takedown-watch' in (select body from _td_mig)) > 0,
  'AC-T1-03 the whole migration body is pasted into this test (the RERUN-BODY placeholder is gone)');
create temp table _td_snap as select
  pg_temp.snap('private.takedown_requests') as req,
  pg_temp.snap('private.takedown_state') as st,
  (select md5(string_agg(pg_get_functiondef(p.oid), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname in ('check_takedown', 'takedown_arm', 'takedown_http_outcome', 'takedown_ingest', 'takedown_mark',
                                                  'takedown_open_work', 'takedown_report', 'takedown_update', 'run_notify', 'retention_sweep')) as defs,
  (select md5(string_agg(p.oid::regprocedure::text || ':' || coalesce(p.proacl::text, 'null'), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private') as private_acl,
  (select md5(string_agg(c.relname || ':' || coalesce(c.relacl::text, 'null') || ':' || c.relrowsecurity::text || c.relforcerowsecurity::text, '|' order by c.relname)) from pg_class c
    join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'private') and c.relkind in ('r', 'S')) as rel_acl,
  (select count(*) from cron.job where jobname = 'tv-takedown-watch') as jobs,
  (select schedule || '|' || command from cron.job where jobname = 'tv-takedown-watch') as job;
-- (every assertion below also requires the real objects to exist, so none passes vacuously on an empty placeholder)
select is(case when position('RERUN-BODY' in (select body from _td_mig)) = 0 then pg_temp.x('postgres', (select body from _td_mig)) else 'placeholder not replaced' end,
  'OK', 'AC-T1-03 the whole migration re-runs without error');
select is((select (pg_temp.snap('private.takedown_requests') = req and req not like 'ERR:%' and req <> '-')::text from _td_snap), 'true',
  'AC-T1-03 re-run leaves every takedown_requests row unchanged (and the table has rows)');
select is((select (pg_temp.snap('private.takedown_state') = st and st not like 'ERR:%' and st <> '-')::text from _td_snap), 'true',
  'AC-T1-03 re-run leaves the state row unchanged (armed_at and last_ok_at kept, not reset)');
select is((select ((select md5(string_agg(pg_get_functiondef(p.oid), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname in ('check_takedown', 'takedown_arm', 'takedown_http_outcome', 'takedown_ingest', 'takedown_mark',
                                                  'takedown_open_work', 'takedown_report', 'takedown_update', 'run_notify', 'retention_sweep')) = defs
    and (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname in ('check_takedown', 'takedown_arm', 'takedown_http_outcome', 'takedown_ingest', 'takedown_mark',
                                                  'takedown_open_work', 'takedown_report', 'takedown_update', 'run_notify', 'retention_sweep')) = 10)::text from _td_snap),
  'true', 'AC-T1-03 re-run leaves the ten function definitions byte-identical (all ten exist)');
select is((select md5(string_agg(p.oid::regprocedure::text || ':' || coalesce(p.proacl::text, 'null'), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private') = (select private_acl from _td_snap) and to_regprocedure('private.check_takedown(timestamptz)') is not null, true,
  'AC-T1-03 re-run leaves every private function ACL unchanged');
select is((select md5(string_agg(c.relname || ':' || coalesce(c.relacl::text, 'null') || ':' || c.relrowsecurity::text || c.relforcerowsecurity::text, '|' order by c.relname)) from pg_class c
    join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'private') and c.relkind in ('r', 'S')) = (select rel_acl from _td_snap)
    and to_regclass('private.takedown_requests') is not null, true, 'AC-T1-03 re-run leaves every table and sequence ACL and RLS flag unchanged');
select is((select count(*) from cron.job where jobname = 'tv-takedown-watch')::text || '|' || (select jobs from _td_snap)::text, '1|1', 'AC-T1-03 re-run leaves exactly one tv-takedown-watch job');
select is((select schedule || '|' || command from cron.job where jobname = 'tv-takedown-watch'), '45 * * * *|select private.check_takedown()', 'AC-T1-03 ... with the same schedule and command');
select is((select (select schedule || '|' || command from cron.job where jobname = 'tv-takedown-watch') = job from _td_snap), true, 'AC-T1-03 ... equal to what it was before the re-run');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join (values ('anon'), ('authenticated'), ('service_role'), ('public')) r(role)
    where n.nspname = 'private' and p.proname in ('check_takedown', 'takedown_arm', 'takedown_http_outcome', 'takedown_ingest', 'takedown_mark',
                                                  'takedown_open_work', 'takedown_report', 'takedown_update', 'retention_sweep') and has_function_privilege(r.role, p.oid, 'EXECUTE'))::text
   || '|' || (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname in ('check_takedown', 'takedown_ingest'))::text$$, '0|2',
  'AC-T1-03 after the re-run still no T1 function is executable by anon, authenticated, service_role or PUBLIC');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T1-05: check_takedown(p_now). Last on purpose: the cases below replace private.takedown_http_outcome inside this transaction
-- (rolled back at the end), so the re-run snapshot above and AC-T1-06 saw the real function.
-- ---------------------------------------------------------------------------------------------------------------------
-- reset: switch, armed / last ok / switch-changed ages in minutes (null armed = not armed, null ok = never, null changed = 10 days), no alarm history
create function pg_temp.td_reset(p_enabled boolean, p_armed_min int, p_ok_min int, p_changed_min int default null) returns void language plpgsql as $$
begin
  update private.autopilot_control set enabled = p_enabled, changed_at = now() - make_interval(mins => coalesce(p_changed_min, 14400)) where id;
  update private.takedown_state set
    armed_at = case when p_armed_min is null then null else now() - make_interval(mins => p_armed_min) end,
    last_ok_at = case when p_ok_min is null then null else now() - make_interval(mins => p_ok_min) end,
    alarm_request_id = null, alarm_at = null, alarm_ok = null
   where id;
  delete from private.notify_log where kind = 'takedown_stale';
end $$;
create function pg_temp.stale_rows() returns bigint language sql as $$ select count(*) from private.notify_log where kind = 'takedown_stale' $$;
create temp table ad0 as select count(*) as n from private.notify_log where kind = 'autopilot_down';

-- Vault unconfigured: the alarm cannot be sent, nothing is logged as sent
delete from vault.secrets where name in ('project_url', 'notify_function_url', 'notify_cron_secret');
select pg_temp.x('postgres', $$select pg_temp.td_reset(true, 240, null)$$);
select pg_temp.eq($$private.check_takedown(now())$$, 'notify_unconfigured', 'AC-T1-05 stale but Vault unconfigured -> notify_unconfigured');
select pg_temp.eq($$pg_temp.stale_rows()::text || '|' || (select (alarm_at is null)::text from private.takedown_state)$$, '0|true', 'AC-T1-05 ... no notify_log row (nothing was sent) and no alarm recorded');
select vault.create_secret('https://abcdefghijklmnop.supabase.test', 'project_url');
select pg_temp.x('postgres', $$select private.set_notify_secret('notify_cron_secret', 'local-test-bearer')$$);
select pg_temp.x('postgres', $$select private.set_notify_secret('notify_function_url', 'https://abcdefghijklmnop.supabase.test/functions/v1/weekly-email')$$);

-- the plain states
select pg_temp.x('postgres', $$select pg_temp.td_reset(false, 600, null)$$);
select pg_temp.eq($$private.check_takedown(now())::text || '|' || pg_temp.stale_rows()::text$$, 'off|0', 'AC-T1-05 autopilot switch off -> off, nothing logged');
select pg_temp.x('postgres', $$select pg_temp.td_reset(true, null, null)$$);
select pg_temp.eq($$private.check_takedown(now())$$, 'not_armed', 'AC-T1-05 switch on, not armed -> not_armed');
select pg_temp.x('postgres', $$select pg_temp.td_reset(true, 120, null)$$);
select pg_temp.eq($$private.check_takedown(now())::text || '|' || pg_temp.stale_rows()::text$$, 'ok|0', 'AC-T1-05 armed 2 h ago, no stamp -> ok, nothing logged');
select pg_temp.x('postgres', $$select pg_temp.td_reset(true, 600, 120)$$);
select pg_temp.eq($$private.check_takedown(now())$$, 'ok', 'AC-T1-05 last_ok_at 2 h ago -> ok');
select pg_temp.x('postgres', $$select pg_temp.td_reset(true, 600, 300, 60)$$);
select pg_temp.eq($$private.check_takedown(now())$$, 'ok', 'AC-T1-05 switch changed 1 h ago with old stamps -> ok');

-- the alarm: armed 3 h 01 ago with no stamp
select pg_temp.x('postgres', $$select pg_temp.td_reset(true, 181, null)$$);
select pg_temp.eq($$private.check_takedown(now())$$, 'alarm', 'AC-T1-05 armed 3 h 01 ago, no stamp -> alarm');
select pg_temp.eq($$pg_temp.stale_rows()$$, '1', 'AC-T1-05 ... exactly one notify_log takedown_stale row');
select pg_temp.eq($$(select (alarm_request_id is not null and alarm_at = now() and alarm_ok is null)::text from private.takedown_state)$$, 'true',
  'AC-T1-05 ... and the state row records the request id, alarm_at = p_now and alarm_ok null');
select is(pg_temp.last_body(), '{"kind": "autopilot_down", "reason": "takedown_stale"}', 'AC-T1-05 ... the queued request is {kind: autopilot_down, reason: takedown_stale}');
select pg_temp.x('postgres', $$select pg_temp.td_reset(true, 600, 181)$$);
select pg_temp.eq($$private.check_takedown(now())$$, 'alarm', 'AC-T1-05 last_ok_at 3 h 01 ago -> alarm');
select pg_temp.eq($$pg_temp.stale_rows()$$, '1', 'AC-T1-05 ... one row');
select pg_temp.x('postgres', $$select pg_temp.td_reset(true, 600, 179)$$);
select pg_temp.eq($$private.check_takedown(now())$$, 'ok', 'AC-T1-05 last_ok_at 2 h 59 ago -> ok (boundary)');

-- after an alarm: the delivery outcome of the alarm decides
create function pg_temp.had_alarm(p_ago_min int) returns void language plpgsql as $$
begin
  update private.takedown_state set alarm_request_id = 424242, alarm_at = now() - make_interval(mins => p_ago_min), alarm_ok = null where id;
  insert into private.notify_log (kind, sent_at) values ('takedown_stale', now() - make_interval(mins => p_ago_min));
end $$;
select pg_temp.x('postgres', $f$create or replace function private.takedown_http_outcome(p_id bigint) returns text language sql as $b$ select 'sent'::text $b$ $f$);
select pg_temp.x('postgres', $$select pg_temp.td_reset(true, 600, 300)$$);
select pg_temp.x('postgres', $$select pg_temp.had_alarm(60)$$);
select pg_temp.eq($$private.check_takedown(now())$$, 'quiet', 'AC-T1-05 alarm 1 h ago and its outcome is sent -> quiet');
select pg_temp.eq($$(select alarm_ok::text from private.takedown_state)$$, 'true', 'AC-T1-05 ... alarm_ok is saved true');
select pg_temp.eq($$pg_temp.stale_rows()$$, '1', 'AC-T1-05 ... and no second row');
select pg_temp.eq($$private.check_takedown(now())$$, 'quiet', 'AC-T1-05 ... still quiet on the next call (alarm_ok true)');

select pg_temp.x('postgres', $$select pg_temp.td_reset(true, 600, 300)$$);
select pg_temp.x('postgres', $$select pg_temp.had_alarm(21 * 60)$$);
select pg_temp.eq($$private.check_takedown(now())$$, 'alarm', 'AC-T1-05 a delivered alarm 21 h ago is older than 20 h -> alarm again');
select pg_temp.eq($$pg_temp.stale_rows()$$, '2', 'AC-T1-05 ... a second row');

select pg_temp.x('postgres', $f$create or replace function private.takedown_http_outcome(p_id bigint) returns text language sql as $b$ select 'not_sent'::text $b$ $f$);
select pg_temp.x('postgres', $$select pg_temp.td_reset(true, 600, 300)$$);
select pg_temp.x('postgres', $$select pg_temp.had_alarm(60)$$);
select pg_temp.eq($$private.check_takedown(now())$$, 'alarm', 'AC-T1-05 alarm 1 h ago whose outcome is not_sent (budget skip or 5xx) -> alarm again');
select pg_temp.eq($$pg_temp.stale_rows()$$, '2', 'AC-T1-05 ... a second row');
select pg_temp.eq($$(select (alarm_at = now() and alarm_ok is null)::text from private.takedown_state)$$, 'true', 'AC-T1-05 ... and the new alarm is recorded');

select pg_temp.x('postgres', $f$create or replace function private.takedown_http_outcome(p_id bigint) returns text language sql as $b$ select 'unknown'::text $b$ $f$);
select pg_temp.x('postgres', $$select pg_temp.td_reset(true, 600, 300)$$);
select pg_temp.x('postgres', $$insert into private.notify_log (kind, sent_at) values ('takedown_stale', now() - interval '2 hours')$$);
select pg_temp.x('postgres', $$select pg_temp.had_alarm(60)$$);
select pg_temp.eq($$private.check_takedown(now())$$, 'alarm', 'AC-T1-05 outcome unknown with 2 alarm rows in 20 h -> alarm again');
select pg_temp.eq($$pg_temp.stale_rows()$$, '3', 'AC-T1-05 ... the third row');
select pg_temp.eq($$private.check_takedown(now())$$, 'quiet_fallback', 'AC-T1-05 outcome unknown and 3 takedown_stale rows in 20 h -> quiet_fallback');
select pg_temp.eq($$pg_temp.stale_rows()$$, '3', 'AC-T1-05 ... and no fourth row');

-- the two alarms never take each other's slot
select pg_temp.eq($$((select count(*) from private.notify_log where kind = 'autopilot_down') - (select n from ad0))::text || '|' || pg_temp.stale_rows()::text$$, '0|3',
  'AC-T1-05 across all the cases above no notify_log autopilot_down row was written (0 | the 3 takedown_stale rows exist)');
select pg_temp.x('postgres', $f$create or replace function private.takedown_http_outcome(p_id bigint) returns text language sql as $b$ select 'unknown'::text $b$ $f$);
-- 08:30 Pacific today: a takedown_stale alarm one hour earlier does not suppress the daily no_report alarm.
-- The stamps are set relative to that instant (not to now()), so the case does not depend on the time of day the suite runs.
create temp table t0830 as select ((date_trunc('day', now() at time zone 'America/Los_Angeles') + interval '8 hours 30 minutes') at time zone 'America/Los_Angeles') as ts;
select pg_temp.x('postgres', $$select pg_temp.td_reset(true, 600, 300)$$);
select pg_temp.x('postgres', $$update private.takedown_state set armed_at = (select ts from t0830) - interval '10 hours', last_ok_at = (select ts from t0830) - interval '5 hours' where id$$);
select pg_temp.x('postgres', $$insert into private.notify_log (kind, sent_at) values ('takedown_stale', (select ts from t0830) - interval '1 hour')$$);
select pg_temp.eq($$private.check_autopilot((select ts from t0830))$$, 'no_report', 'AC-T1-05 check_autopilot at 08:30 with no report still returns no_report on a day takedown_stale already fired');
select pg_temp.eq($$(select count(*) from private.notify_log where kind = 'autopilot_down' and sent_at = (select ts from t0830))$$, '1', 'AC-T1-05 ... and wrote its own autopilot_down row');
-- and after that no_report alarm, check_takedown still alarms (stale stamps, no takedown alarm in the last 20 h)
select pg_temp.x('postgres', $$delete from private.notify_log where kind = 'takedown_stale'$$);
select pg_temp.x('postgres', $$update private.takedown_state set alarm_request_id = null, alarm_at = null, alarm_ok = null where id$$);
select pg_temp.eq($$private.check_takedown((select ts from t0830))$$, 'alarm', 'AC-T1-05 check_takedown still alarms after a no_report alarm (separate notify_log kinds)');
select pg_temp.eq($$(select count(*) from private.notify_log where kind = 'takedown_stale')$$, '1', 'AC-T1-05 ... with its own row');

select * from finish();
rollback;
