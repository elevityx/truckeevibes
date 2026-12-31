-- Takedown autopilot T3 (#193, Spec_Takedown_Autopilot §I2/§I3/§P-8/§P-9, AC-T3-01..04). Written FIRST (TDD): every check fails until
-- 20261207000300_takedown_ack.sql exists. Census edits for this migration live in 01, 10, 28, 30, 31 (step 3.2) and the T1/T2 re-run
-- checks in 50 and 51 (the function-count lines; 50's definition snapshot no longer pins takedown_report and run_notify, which T3 re-creates).
-- AC map: T3-01 predicate + run_notify kind + report, T3-02 caps/terminal states/claim/mark, T3-03 provider events, T3-04 grants + re-run.
-- Every call into code under test goes through pg_temp.v / x / q, so a missing object fails one assertion instead of aborting the file.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------------------------------
-- Helpers: ctx/v/x/q/err/errm/snap/n/eq/t/jb verbatim from 50_takedown_intake.test.sql.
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
create function pg_temp.mk(p_n int) returns text language sql as $$
  select 'm-20261206T' || lpad(p_n::text, 9, '0') || 'Z-' || lpad(to_hex(p_n), 16, '0') $$;
-- a valid takedown_ingest payload for msg_key n (sender sN@example.org, received 1 h ago), overrides merged on top
create function pg_temp.pl(p_n int, p_over jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object(
    'msg_key', pg_temp.mk(p_n), 'received_at', to_char((now() - interval '1 hour') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'envelope_from', 's' || p_n || '@example.org', 'header_from', 's' || p_n || '@example.org', 'from_domain', 'example.org',
    'message_id', '<a' || p_n || '@example.org>', 'subject', 'Please remove our event', 'body_text', 'Hello, please remove it.',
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
-- one classified request: kind (null keeps 'unclassified') and state 'done' so it never counts as open work
create function pg_temp.ack_row(p_n int, p_over jsonb default '{}', p_kind text default 'remove_events') returns bigint language plpgsql as $$
begin
  perform pg_temp.ing(pg_temp.pl(p_n, p_over));
  perform private.takedown_update(pg_temp.rid(p_n), case when p_kind is null then '{"state": "done"}'::jsonb
                                                          else jsonb_build_object('kind', p_kind, 'state', 'done') end);
  return pg_temp.rid(p_n);
end $$;
create function pg_temp.qn(p_n int, p_on boolean default true) returns text language sql as $$
  select pg_temp.v('postgres', format('private.takedown_ack_queue(%s, %L::boolean)', coalesce(pg_temp.rid(p_n)::text, 'null'), p_on)) $$;
create function pg_temp.st(p_n int) returns text language sql as $$
  select coalesce((select coalesce(ack_state, '<null>') from private.takedown_requests where id = pg_temp.rid(p_n)), '<no row>') $$;
create function pg_temp.live(p_on boolean) returns void language sql as $$
  update private.autopilot_control set enabled = p_on, mode = case when p_on then 'live' else 'dry_run' end, changed_at = now() where id $$;
create function pg_temp.wipe() returns void language sql as $$ delete from private.takedown_requests $$;
create function pg_temp.sv(p_ctx text, p_expr text) returns text language sql as $$ select pg_temp.v(p_ctx, p_expr) $$;
create function pg_temp.last_body() returns text language sql as $$
  select coalesce((select convert_from(r.body, 'UTF8')::jsonb::text from net.http_request_queue r order by r.id desc limit 1), '<none>') $$;
create function pg_temp.ago(p_n int, p_min int) returns void language sql as $$
  update private.takedown_requests set ack_at = now() - make_interval(mins => p_min) where id = pg_temp.rid(p_n) $$;
create function pg_temp.setst(p_n int, p_state text) returns void language sql as $$
  update private.takedown_requests set ack_state = p_state, ack_at = coalesce(ack_at, now()) where id = pg_temp.rid(p_n) $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Schema: the five ack columns and their CHECKs (§I2 T3)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.eq($$(select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod), ',' order by a.attname) from pg_attribute a
    where a.attrelid = 'private.takedown_requests'::regclass and a.attnum > 0 and not a.attisdropped and a.attname like 'ack\_%')$$,
  'ack_at:timestamp with time zone,ack_code:text,ack_last_event:text,ack_ref:uuid,ack_state:text', 'AC-T3-04 takedown_requests has exactly the five ack columns with the spec types');
select pg_temp.eq($$(select count(*) from pg_constraint c where c.conrelid = 'private.takedown_requests'::regclass and c.contype = 'u'
    and c.conkey = array[(select attnum from pg_attribute where attrelid = 'private.takedown_requests'::regclass and attname = 'ack_ref')]::int2[])$$,
  '1', 'AC-T3-04 ack_ref is unique');
select pg_temp.x('postgres', $$select pg_temp.ack_row(1)$$);
select pg_temp.eq($$pg_temp.x('postgres', 'update private.takedown_requests set ack_state = ''bogus'' where id = ' || pg_temp.rid(1)) like 'ERR:23514%'$$, 'true', 'I2 ack_state ''bogus'' -> 23514');
select pg_temp.eq($$pg_temp.x('postgres', 'update private.takedown_requests set ack_state = ''skip_from_mismatch'' where id = ' || pg_temp.rid(1))$$, 'OK', 'I2 ack_state skip_<code> is accepted');
select pg_temp.eq($$pg_temp.x('postgres', 'update private.takedown_requests set ack_code = ''Bad Code'' where id = ' || pg_temp.rid(1)) like 'ERR:23514%'$$, 'true', 'I2 ack_code with a space or capital -> 23514');
select pg_temp.eq($$pg_temp.x('postgres', 'update private.takedown_requests set ack_last_event = ''has space'' where id = ' || pg_temp.rid(1)) like 'ERR:23514%'$$, 'true', 'I2 ack_last_event with a space -> 23514');
select pg_temp.x('postgres', $$select pg_temp.wipe()$$);

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T3-04: grants. The three svc_takedown_ack_* are service_role only; takedown_ack_queue is private and granted to no one.
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.eq($$(select string_agg(format('%s(%s):%s:%s', p.proname, oidvectortypes(p.proargtypes), p.prosecdef::text, (p.proconfig = array['search_path=""'])::text), ',' order by p.proname)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private') and p.proname in ('takedown_ack_check', 'takedown_ack_queue', 'svc_takedown_ack_claim', 'svc_takedown_ack_mark', 'svc_takedown_ack_event'))$$,
  'svc_takedown_ack_claim(bigint):true:true,svc_takedown_ack_event(text, text, uuid, text):true:true,svc_takedown_ack_mark(bigint, text, text):true:true,takedown_ack_check(private.takedown_requests, timestamp with time zone):false:true,takedown_ack_queue(bigint, boolean):true:true',
  'AC-T3-04 the five functions exist; queue and svc are SECURITY DEFINER; pin search_path = ''''');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join (values ('anon'), ('authenticated'), ('service_role'), ('public')) r(role)
    where n.nspname = 'private' and p.proname = 'takedown_ack_check' and has_function_privilege(r.role, p.oid, 'EXECUTE'))::text
   || '|' || (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname = 'takedown_ack_check')::text$$, '0|1',
  'AC-T3-04 takedown_ack_check is executable by nobody on the API (0 executable | 1 exists)');
select pg_temp.eq($$(select string_agg(p.proname || ':' || (has_function_privilege('service_role', p.oid, 'EXECUTE'))::text || ':' || (has_function_privilege('anon', p.oid, 'EXECUTE'))::text
     || ':' || (has_function_privilege('authenticated', p.oid, 'EXECUTE'))::text || ':' || (has_function_privilege('public', p.oid, 'EXECUTE'))::text, ',' order by p.proname)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'svc\_takedown\_ack\_%')$$,
  'svc_takedown_ack_claim:true:false:false:false,svc_takedown_ack_event:true:false:false:false,svc_takedown_ack_mark:true:false:false:false',
  'AC-T3-04 the three svc_takedown_ack_* are executable by service_role only (not anon, authenticated or PUBLIC)');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join (values ('anon'), ('authenticated'), ('service_role'), ('public')) r(role)
    where n.nspname = 'private' and p.proname = 'takedown_ack_queue' and has_function_privilege(r.role, p.oid, 'EXECUTE'))::text
   || '|' || (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname = 'takedown_ack_queue')::text$$, '0|1',
  'AC-T3-04 takedown_ack_queue is executable by nobody on the API (0 executable | 1 exists)');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'svc\_takedown%')$$, '3',
  'AC-T3-04 exactly three svc_takedown_* functions in public');
select ok(to_regprocedure('public.svc_takedown_ack_claim(bigint)') is not null and pg_temp.v('anon', $$public.svc_takedown_ack_claim(1)$$) like 'ERR:42501%', 'AC-T3-04 anon calling svc_takedown_ack_claim -> 42501 (it exists)');
select ok(to_regprocedure('public.svc_takedown_ack_claim(bigint)') is not null and pg_temp.v('user', $$public.svc_takedown_ack_claim(1)$$) like 'ERR:42501%', 'AC-T3-04 authenticated calling svc_takedown_ack_claim -> 42501');
select ok(to_regprocedure('public.svc_takedown_ack_mark(bigint, text, text)') is not null and pg_temp.v('anon', $$public.svc_takedown_ack_mark(1, 'sent', 'ok')$$) like 'ERR:42501%', 'AC-T3-04 anon calling svc_takedown_ack_mark -> 42501');
select ok(to_regprocedure('public.svc_takedown_ack_mark(bigint, text, text)') is not null and pg_temp.v('user', $$public.svc_takedown_ack_mark(1, 'sent', 'ok')$$) like 'ERR:42501%', 'AC-T3-04 authenticated calling svc_takedown_ack_mark -> 42501');
select ok(to_regprocedure('public.svc_takedown_ack_event(text, text, uuid, text)') is not null and pg_temp.v('anon', $$public.svc_takedown_ack_event('m', 'email.complained', gen_random_uuid(), null)$$) like 'ERR:42501%', 'AC-T3-04 anon calling svc_takedown_ack_event -> 42501');
select ok(to_regprocedure('public.svc_takedown_ack_event(text, text, uuid, text)') is not null and pg_temp.v('user', $$public.svc_takedown_ack_event('m', 'email.complained', gen_random_uuid(), null)$$) like 'ERR:42501%', 'AC-T3-04 authenticated calling svc_takedown_ack_event -> 42501');
select ok(to_regprocedure('private.takedown_ack_queue(bigint, boolean)') is not null and pg_temp.v('service_role', $$private.takedown_ack_queue(1, true)$$) like 'ERR:42501%', 'AC-T3-04 service_role calling takedown_ack_queue -> 42501');

-- ---------------------------------------------------------------------------------------------------------------------
-- skip_notify: Vault unconfigured, so run_notify answers null and the queued note is withdrawn
-- ---------------------------------------------------------------------------------------------------------------------
delete from vault.secrets where name in ('project_url', 'notify_function_url', 'notify_cron_secret');
select pg_temp.x('postgres', $$select pg_temp.live(true)$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(2)$$);
select pg_temp.eq($$pg_temp.qn(2)$$, 'skip_notify', 'P-8 an eligible request with Vault unconfigured (run_notify null) -> skip_notify');
select pg_temp.eq($$pg_temp.st(2)$$, 'skip_notify', 'P-8 ... and the row keeps skip_notify');
select pg_temp.x('postgres', $$select pg_temp.wipe()$$);
select vault.create_secret('https://abcdefghijklmnop.supabase.test', 'project_url');
select pg_temp.x('postgres', $$select private.set_notify_secret('notify_cron_secret', 'local-test-bearer')$$);
select pg_temp.x('postgres', $$select private.set_notify_secret('notify_function_url', 'https://abcdefghijklmnop.supabase.test/functions/v1/weekly-email')$$);

-- ---------------------------------------------------------------------------------------------------------------------
-- run_notify: the new kind takedown_ack (needs report >= 1, no reason)
-- ---------------------------------------------------------------------------------------------------------------------
create temp table rn0 as select count(*) as n from net.http_request_queue;
select pg_temp.t($$private.run_notify('takedown_ack', 7) is not null$$, 'AC-T3-01 run_notify(''takedown_ack'', 7) passes the guards and queues');
select is(pg_temp.last_body(), '{"kind": "takedown_ack", "report": 7}', 'AC-T3-01 ... body {kind: takedown_ack, report: 7}');
select pg_temp.eq($$private.run_notify('takedown_ack')$$, '<null>', 'AC-T3-01 takedown_ack without a report -> null');
select pg_temp.eq($$private.run_notify('takedown_ack', 0)$$, '<null>', 'AC-T3-01 takedown_ack with report 0 -> null');
select pg_temp.eq($$private.run_notify('takedown_ack', 7, 'takedown_stale')$$, '<null>', 'AC-T3-01 takedown_ack with a reason -> null');
select pg_temp.eq($$private.run_notify('autopilot_down', null, 'takedown_stale') is not null$$, 'true', 'AC-T3-01 the T1 autopilot_down / takedown_stale call still queues');
select pg_temp.eq($$(select count(*) from net.http_request_queue) - (select n from rn0)$$, '2', 'AC-T3-01 exactly two requests were queued by the six calls (takedown_ack 7 and takedown_stale)');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T3-01: the predicate, one cause per request. Each case ends with ack_state skip_<code>; the control is queued.
-- ---------------------------------------------------------------------------------------------------------------------
-- control: eligible
select pg_temp.x('postgres', $$select pg_temp.ack_row(10)$$);
create temp table qq0 as select count(*) as n from net.http_request_queue;
select pg_temp.eq($$pg_temp.qn(10)$$, 'queued', 'AC-T3-01 control: an eligible request -> queued');
select pg_temp.eq($$(select (ack_ref is not null and ack_at is not null and ack_code is null)::text from private.takedown_requests where id = pg_temp.rid(10))$$, 'true',
  'AC-T3-01 ... with ack_ref and ack_at set');
select pg_temp.eq($$(select count(*) from net.http_request_queue) - (select n from qq0)$$, '1', 'AC-T3-01 ... and exactly one notify request was queued');
select is(pg_temp.last_body(), '{"kind": "takedown_ack", "report": ' || pg_temp.rid(10) || '}', 'AC-T3-01 ... {kind: takedown_ack, report: <id>}');
select pg_temp.eq($$pg_temp.qn(10)$$, 'queued', 'AC-T3-01 a second queue call on the same request returns its state and changes nothing');
select pg_temp.eq($$(select count(*) from net.http_request_queue) - (select n from qq0)$$, '1', 'AC-T3-01 ... without a second notify request');
select pg_temp.x('postgres', $$select pg_temp.setst(10, 'failed')$$);  -- keep the Pacific-day count below its cap for the cases that follow

-- forged pair, missing from
select pg_temp.x('postgres', $$select pg_temp.ack_row(11, '{"envelope_from": "other@example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(11)$$, 'skip_from_mismatch', 'AC-T3-01 envelope <> From -> skip_from_mismatch');
select pg_temp.x('postgres', $$select pg_temp.ack_row(12, '{"envelope_from": "S12@Example.org", "header_from": "s12@example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(12)$$, 'queued', 'AC-T3-01 envelope and From that differ only in case match -> queued');
select pg_temp.x('postgres', $$select pg_temp.setst(12, 'failed')$$);  -- keep the Pacific-day count below its cap for the cases that follow
select pg_temp.x('postgres', $$select pg_temp.ack_row(13, '{"envelope_from": null}')$$);
select pg_temp.eq($$pg_temp.qn(13)$$, 'skip_from_mismatch', 'AC-T3-01 a null envelope sender -> skip_from_mismatch');
select pg_temp.x('postgres', $$select pg_temp.ack_row(14, '{"header_from": null}')$$);
select pg_temp.eq($$pg_temp.qn(14)$$, 'skip_from_mismatch', 'AC-T3-01 a null From -> skip_from_mismatch');
-- auto, noreply, kinds, legal, late, auth
select pg_temp.x('postgres', $$select pg_temp.ack_row(15, '{"auto_kind": "auto_reply"}')$$);
select pg_temp.eq($$pg_temp.qn(15)$$, 'skip_auto', 'AC-T3-01 auto_kind set -> skip_auto');
select pg_temp.x('postgres', $$select pg_temp.ack_row(16, '{"envelope_from": "noreply@example.org", "header_from": "noreply@example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(16)$$, 'skip_noreply', 'AC-T3-01 noreply@ -> skip_noreply');
select pg_temp.x('postgres', $$select pg_temp.ack_row(17, '{"envelope_from": "Do-Not-Reply@example.org", "header_from": "Do-Not-Reply@example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(17)$$, 'skip_noreply', 'AC-T3-01 Do-Not-Reply@ (case-insensitive) -> skip_noreply');
select pg_temp.x('postgres', $$select pg_temp.ack_row(18, '{"envelope_from": "bounces+x@example.org", "header_from": "bounces+x@example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(18)$$, 'skip_noreply', 'AC-T3-01 bounces+x@ -> skip_noreply');
select pg_temp.x('postgres', $$select pg_temp.ack_row(19, '{"envelope_from": "reply-team@example.org", "header_from": "reply-team@example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(19)$$, 'queued', 'AC-T3-01 reply-team@ is not a noreply local part -> queued');
select pg_temp.x('postgres', $$select pg_temp.setst(19, 'failed')$$);  -- keep the Pacific-day count below its cap for the cases that follow
select pg_temp.x('postgres', $$select pg_temp.ack_row(20, '{}', 'spam')$$);
select pg_temp.eq($$pg_temp.qn(20)$$, 'skip_kind', 'AC-T3-01 kind spam -> skip_kind');
select pg_temp.x('postgres', $$select pg_temp.ack_row(21, '{}', null)$$);
select pg_temp.eq($$pg_temp.qn(21)$$, 'skip_kind', 'AC-T3-01 kind unclassified -> skip_kind');
select pg_temp.x('postgres', $$select pg_temp.ack_row(22, '{}', 'other')$$);
select pg_temp.eq($$pg_temp.qn(22)$$, 'queued', 'AC-T3-01 kind other is acknowledged -> queued');
select pg_temp.x('postgres', $$select pg_temp.setst(22, 'failed')$$);  -- keep the Pacific-day count below its cap for the cases that follow
select pg_temp.x('postgres', $$select pg_temp.ack_row(23, '{"legal": true}')$$);
select pg_temp.eq($$pg_temp.qn(23)$$, 'skip_legal', 'AC-T3-01 legal -> skip_legal');
select pg_temp.x('postgres', $$select pg_temp.ack_row(239)$$);
select pg_temp.x('postgres', $$update private.takedown_requests set parsed = '{"legal_language": true}'::jsonb where id = pg_temp.rid(239)$$);
select pg_temp.eq($$pg_temp.qn(239)$$, 'skip_legal', 'AC-T3-01 legal=false with parsed.legal_language true -> skip_legal');
select pg_temp.x('postgres', $$select pg_temp.ack_row(24, jsonb_build_object('received_at', to_char((now() - interval '49 hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))$$);
select pg_temp.eq($$pg_temp.qn(24)$$, 'skip_late', 'AC-T3-01 49 h old -> skip_late');
select pg_temp.x('postgres', $$select pg_temp.ack_row(25, jsonb_build_object('received_at', to_char((now() - interval '47 hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))$$);
select pg_temp.eq($$pg_temp.qn(25)$$, 'queued', 'AC-T3-01 47 h old -> queued');
select pg_temp.x('postgres', $$select pg_temp.setst(25, 'failed')$$);  -- keep the Pacific-day count below its cap for the cases that follow
select pg_temp.x('postgres', $$select pg_temp.ack_row(26)$$);
select pg_temp.x('postgres', $$update private.takedown_requests set auth = 'fail' where id = pg_temp.rid(26)$$);
select pg_temp.eq($$pg_temp.qn(26)$$, 'skip_auth_fail', 'AC-T3-01 auth = fail -> skip_auth_fail');
select pg_temp.x('postgres', $$select pg_temp.ack_row(27)$$);
select pg_temp.x('postgres', $$update private.takedown_requests set auth = 'none' where id = pg_temp.rid(27)$$);
select pg_temp.eq($$pg_temp.qn(27)$$, 'queued', 'AC-T3-01 auth = none is not a failure -> queued');
select pg_temp.x('postgres', $$select pg_temp.setst(27, 'failed')$$);  -- keep the Pacific-day count below its cap for the cases that follow
select pg_temp.x('postgres', $$select pg_temp.ack_row(28)$$);
select pg_temp.x('postgres', $$update private.takedown_requests set origin = 'owner', msg_key = 'owner-' || md5('t3') where id = pg_temp.rid(28)$$);
select pg_temp.eq($$(select coalesce(ack_state, '<null>') from private.takedown_requests where msg_key = 'owner-' || md5('t3'))$$, '<null>', 'AC-T3-01 (setup) the owner-origin row exists, untouched');
select pg_temp.eq($$private.takedown_ack_queue((select id from private.takedown_requests where msg_key = 'owner-' || md5('t3')), true)$$, 'skip_origin', 'AC-T3-01 origin owner -> skip_origin');
select pg_temp.x('postgres', $$select pg_temp.ack_row(29)$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(30, '{"message_id": "<a29@example.org>"}')$$);
select pg_temp.eq($$(select (dup_of = pg_temp.rid(29))::text from private.takedown_requests where id = pg_temp.rid(30))$$, 'true', 'AC-T3-01 (setup) the repeated Message-ID is a duplicate');
select pg_temp.eq($$pg_temp.qn(30)$$, 'skip_dup', 'AC-T3-01 a duplicate (dup_of set) -> skip_dup');
-- address in nl_suppressions
select pg_temp.x('postgres', $$select pg_temp.ack_row(31)$$);
select pg_temp.x('postgres', $$insert into private.nl_suppressions (email_hash, reason) values (extensions.digest('s31@example.org', 'sha256'), 'manual')$$);
select pg_temp.eq($$pg_temp.qn(31)$$, 'skip_suppressed', 'AC-T3-01 address hash in nl_suppressions -> skip_suppressed');
select pg_temp.x('postgres', $$select pg_temp.ack_row(32, '{"envelope_from": "MiXed32@Example.org", "header_from": "MiXed32@Example.org"}')$$);
select pg_temp.x('postgres', $$insert into private.nl_suppressions (email_hash, reason) values (extensions.digest('mixed32@example.org', 'sha256'), 'complaint')$$);
select pg_temp.eq($$pg_temp.qn(32)$$, 'skip_suppressed', 'AC-T3-01 the hash is of the lower-cased address -> skip_suppressed');
-- ack off: state stays null
select pg_temp.x('postgres', $$select pg_temp.ack_row(33)$$);
select pg_temp.eq($$pg_temp.qn(33, false)$$, 'ack_off', 'AC-T3-01 p_ack_on false -> ack_off');
select pg_temp.eq($$pg_temp.st(33)$$, '<null>', 'AC-T3-01 ... the state stays null');
select pg_temp.eq($$pg_temp.qn(33)$$, 'queued', 'AC-T3-01 ... and a later call with ack on queues it (ack_off was not a state)');
-- switch off / dry_run / enabled but not live
select pg_temp.x('postgres', $$select pg_temp.ack_row(34)$$);
select pg_temp.x('postgres', $$select pg_temp.live(false)$$);
select pg_temp.eq($$pg_temp.qn(34)$$, 'skip_switch', 'AC-T3-01 switch off (dry_run) -> skip_switch');
select pg_temp.x('postgres', $$select pg_temp.ack_row(35)$$);
select pg_temp.x('postgres', $$update private.autopilot_control set enabled = true, mode = 'dry_run', changed_at = now() where id$$);
select pg_temp.eq($$pg_temp.qn(35)$$, 'skip_switch', 'AC-T3-01 enabled but dry_run -> skip_switch');
select pg_temp.x('postgres', $$select pg_temp.ack_row(36)$$);
select pg_temp.x('postgres', $$update private.autopilot_control set enabled = false, mode = 'live', changed_at = now() where id$$);
select pg_temp.eq($$pg_temp.qn(36)$$, 'skip_switch', 'AC-T3-01 live but disabled -> skip_switch');
select pg_temp.x('postgres', $$select pg_temp.live(true)$$);
select pg_temp.eq($$pg_temp.qn(36)$$, 'skip_switch', 'AC-T3-01 a skip is terminal: turning the switch on later does not revive it');
select pg_temp.eq($$pg_temp.qn(999999)$$, '<null>', 'AC-T3-01 an unknown request id -> null (no raise)');
select pg_temp.x('postgres', $$select pg_temp.wipe()$$);

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T3-02: caps and terminal states
-- ---------------------------------------------------------------------------------------------------------------------
-- one address, two requests in one transaction: the second is skip_recent
select pg_temp.x('postgres', $$select pg_temp.ack_row(40, '{"envelope_from": "same@example.org", "header_from": "same@example.org"}')$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(41, '{"envelope_from": "Same@Example.org", "header_from": "Same@Example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(40)$$, 'queued', 'AC-T3-02 first request from an address -> queued');
select pg_temp.eq($$pg_temp.qn(41)$$, 'skip_recent', 'AC-T3-02 the second from the same address (case-insensitive) in the same transaction -> skip_recent');
-- states that count toward recent: sending, sent, unconfirmed; states that do not: failed, skip_*
select pg_temp.x('postgres', $$select pg_temp.ack_row(42, '{"envelope_from": "again@example.org", "header_from": "again@example.org"}')$$);
select pg_temp.x('postgres', $$select pg_temp.setst(42, 'failed')$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(43, '{"envelope_from": "again@example.org", "header_from": "again@example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(43)$$, 'queued', 'AC-T3-02 a failed earlier note does not count: the next request from that address -> queued');
select pg_temp.x('postgres', $$select pg_temp.ack_row(44, '{"envelope_from": "skipper@example.org", "header_from": "skipper@example.org"}')$$);
select pg_temp.x('postgres', $$select pg_temp.setst(44, 'skip_legal')$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(45, '{"envelope_from": "skipper@example.org", "header_from": "skipper@example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(45)$$, 'queued', 'AC-T3-02 an earlier skip_* does not count toward recent -> queued');
select pg_temp.x('postgres', $$select pg_temp.ack_row(46, '{"envelope_from": "old@example.org", "header_from": "old@example.org"}')$$);
select pg_temp.x('postgres', $$select pg_temp.setst(46, 'sent')$$);
select pg_temp.x('postgres', $$select pg_temp.ago(46, 8 * 24 * 60)$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(47, '{"envelope_from": "old@example.org", "header_from": "old@example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(47)$$, 'queued', 'AC-T3-02 a sent note 8 days ago is outside the 7-day window -> queued');
select pg_temp.x('postgres', $$select pg_temp.ack_row(48, '{"envelope_from": "recent6@example.org", "header_from": "recent6@example.org"}')$$);
select pg_temp.x('postgres', $$select pg_temp.setst(48, 'unconfirmed')$$);
select pg_temp.x('postgres', $$select pg_temp.ago(48, 6 * 24 * 60)$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(49, '{"envelope_from": "recent6@example.org", "header_from": "recent6@example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(49)$$, 'skip_recent', 'AC-T3-02 an unconfirmed note 6 days ago is inside the window -> skip_recent');
select pg_temp.x('postgres', $$select pg_temp.wipe()$$);

-- the Pacific-day cap: five states count, the sixth is skip_day_cap
select pg_temp.x('postgres', $$select pg_temp.ack_row(50 + g) from generate_series(0, 5) g$$);
select pg_temp.eq($$pg_temp.qn(50) || '|' || pg_temp.qn(51)$$, 'queued|queued', 'AC-T3-02 (setup) day cap: first two queue');
select pg_temp.x('postgres', $$select pg_temp.setst(52, 'sent')$$);
select pg_temp.x('postgres', $$select pg_temp.setst(53, 'complained')$$);
select pg_temp.x('postgres', $$select pg_temp.setst(54, 'bounced')$$);
select pg_temp.eq($$pg_temp.qn(55)$$, 'skip_day_cap', 'AC-T3-02 the sixth note of a Pacific day (queued, queued, sent, complained, bounced before it) -> skip_day_cap');
select pg_temp.x('postgres', $$select pg_temp.wipe()$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(56 + g) from generate_series(0, 5) g$$);
select pg_temp.x('postgres', $$select pg_temp.setst(56 + g, 'sent') from generate_series(0, 4) g$$);
select pg_temp.x('postgres', $$update private.takedown_requests set ack_at = now() - interval '2 days' where id in (pg_temp.rid(56), pg_temp.rid(57), pg_temp.rid(58), pg_temp.rid(59), pg_temp.rid(60))$$);
select pg_temp.eq($$pg_temp.qn(61)$$, 'queued', 'AC-T3-02 five notes two days ago are another Pacific day -> queued');
select pg_temp.x('postgres', $$select pg_temp.wipe()$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(70 + g) from generate_series(0, 5) g$$);
select pg_temp.x('postgres', $$select pg_temp.setst(70 + g, 'sent') from generate_series(0, 3) g$$);
select pg_temp.x('postgres', $$select pg_temp.setst(74, 'failed')$$);
select pg_temp.eq($$pg_temp.qn(75)$$, 'queued', 'AC-T3-02 a failed note does not count toward the day cap (four sent + one failed before it) -> queued');
select pg_temp.x('postgres', $$select pg_temp.wipe()$$);

-- a queued row that is 61 min old: report shows skip_lost at once; the next queue call (any request) sweeps it
select pg_temp.x('postgres', $$select pg_temp.ack_row(80)$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(81)$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(82)$$);
select pg_temp.eq($$pg_temp.qn(80) || '|' || pg_temp.qn(81)$$, 'queued|queued', 'AC-T3-02 (setup) two queued notes');
select pg_temp.x('postgres', $$select pg_temp.ago(80, 61)$$);
select pg_temp.x('postgres', $$select pg_temp.ago(81, 59)$$);
select pg_temp.eq($$(select r ->> 'ack_state' from jsonb_array_elements(private.takedown_report(now() - interval '1 day', now() + interval '1 day') -> 'rows') r where (r ->> 'id')::bigint = pg_temp.rid(80))$$,
  'skip_lost', 'AC-T3-02 takedown_report shows the 61-minute queued note as skip_lost');
select pg_temp.eq($$(select r ->> 'ack_state' from jsonb_array_elements(private.takedown_report(now() - interval '1 day', now() + interval '1 day') -> 'rows') r where (r ->> 'id')::bigint = pg_temp.rid(81))$$,
  'queued', 'AC-T3-02 ... and the 59-minute note as queued');
select pg_temp.eq($$(select r ->> 'ack_state' from jsonb_array_elements(private.takedown_report(now() - interval '1 day', now() + interval '1 day') -> 'rows') r where (r ->> 'id')::bigint = pg_temp.rid(82))$$,
  '<null>', 'AC-T3-02 ... and a request with no note as null');
select pg_temp.eq($$pg_temp.st(80)$$, 'queued', 'AC-T3-02 before the next queue call the table still says queued');
select pg_temp.eq($$pg_temp.qn(82)$$, 'queued', 'AC-T3-02 queue call for another request -> queued');
select pg_temp.eq($$pg_temp.st(80)$$, 'skip_lost', 'AC-T3-02 ... and it swept the 61-minute row to skip_lost');
select pg_temp.eq($$pg_temp.st(81)$$, 'queued', 'AC-T3-02 ... leaving the 59-minute row queued');
select pg_temp.eq($$pg_temp.qn(80)$$, 'skip_lost', 'AC-T3-02 a skip_lost request is terminal (the call returns it)');
-- no stale-note work: open work is 0 (every row is done), so takedown-start has nothing to start
select pg_temp.eq($$private.takedown_open_work()$$, '0', 'AC-T3-02 with only stale queued notes and no new request, takedown_open_work() is 0');
select pg_temp.x('postgres', $$select pg_temp.wipe()$$);

-- claim / mark
select pg_temp.x('postgres', $$select pg_temp.ack_row(90)$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(91, '{"message_id": null}')$$);
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_claim(%s)', pg_temp.rid(90)))$$, '<null>', 'AC-T3-02 claim of a request whose note is null -> null');
select pg_temp.eq($$pg_temp.qn(90) || '|' || pg_temp.qn(91)$$, 'queued|queued', 'AC-T3-02 (setup) two queued');
create temp table _claim90 as select pg_temp.jb(pg_temp.sv('service_role', format('public.svc_takedown_ack_claim(%s)', pg_temp.rid(90)))) as j;
select pg_temp.eq($$(select j ->> 'to' from _claim90)$$, 's90@example.org', 'AC-T3-02 claim returns {to} = the From address');
select pg_temp.eq($$(select j ->> 'message_id' from _claim90)$$, '<a90@example.org>', 'AC-T3-02 claim returns {message_id} when the row has one');
select pg_temp.eq($$pg_temp.st(90)$$, 'sending', 'AC-T3-02 ... and the state is sending');
create temp table _claim91 as select pg_temp.jb(pg_temp.sv('service_role', format('public.svc_takedown_ack_claim(%s)', pg_temp.rid(91)))) as j;
select pg_temp.eq($$(select (ack_ref::text = (select j ->> 'ack_ref' from _claim91))::text from private.takedown_requests where id = pg_temp.rid(91))$$, 'true',
  'AC-T3-02 claim returns {ack_ref} = the stored ack_ref');
select pg_temp.eq($$(select (select j ->> 'message_id' from _claim91) is null)::text$$, 'true',
  'AC-T3-02 claim returns null {message_id} when the row has none');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_claim(%s)', pg_temp.rid(90)))$$, '<null>', 'AC-T3-02 a second claim of a sending row -> null');
select pg_temp.eq($$(select (pg_temp.jb(pg_temp.sv('service_role', format('public.svc_takedown_ack_claim(%s)', 0)))) is null)::text$$, 'true', 'AC-T3-02 claim of an unknown id -> null');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_mark(%s, ''queued'', ''ok'')', pg_temp.rid(90)))$$, 'false', 'AC-T3-02 mark to a state outside sent|failed|unconfirmed|skip_budget -> false');
select pg_temp.eq($$pg_temp.st(90)$$, 'sending', 'AC-T3-02 ... and the row stays sending');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_mark(%s, ''sent'', ''Bad Code'')', pg_temp.rid(90)))$$, 'false', 'AC-T3-02 mark with a bad code -> false');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_mark(%s, ''sent'', ''ok'')', pg_temp.rid(90)))$$, 'true', 'AC-T3-02 mark sent/ok from sending -> true');
select pg_temp.eq($$(select ack_state || '|' || ack_code from private.takedown_requests where id = pg_temp.rid(90))$$, 'sent|ok', 'AC-T3-02 ... stored as sent / ok');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_mark(%s, ''failed'', ''http_422'')', pg_temp.rid(90)))$$, 'false', 'AC-T3-02 mark from sent -> false (only sending may be marked)');
select pg_temp.eq($$pg_temp.st(90)$$, 'sent', 'AC-T3-02 ... state unchanged');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_mark(%s, ''failed'', ''http_422'')', 0))$$, 'false', 'AC-T3-02 mark of an unknown id -> false');
select pg_temp.eq($$(select (pg_temp.jb(pg_temp.sv('service_role', format('public.svc_takedown_ack_claim(%s)', pg_temp.rid(91))))) is null)::text$$, 'true', 'AC-T3-02 (setup) 91 is already sending, so a re-claim is null');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_mark(%s, ''unconfirmed'', ''network'')', pg_temp.rid(91)))$$, 'true', 'AC-T3-02 mark unconfirmed from sending -> true');
select pg_temp.eq($$pg_temp.st(91)$$, 'unconfirmed', 'AC-T3-02 ... stored unconfirmed');
select pg_temp.x('postgres', $$select pg_temp.ack_row(92)$$);
select pg_temp.eq($$pg_temp.qn(92)$$, 'queued', 'AC-T3-02 (setup) 92 queued');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_mark(%s, ''sent'', ''ok'')', pg_temp.rid(92)))$$, 'false', 'AC-T3-02 mark from queued (never claimed) -> false');
select pg_temp.x('postgres', $$select pg_temp.ack_row(93)$$);
select pg_temp.eq($$pg_temp.qn(93)$$, 'queued', 'AC-T3-02 (setup) 93 queued');
select pg_temp.x('postgres', $$select pg_temp.live(false)$$);
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_claim(%s)', pg_temp.rid(93)))$$, '<null>', 'AC-T3-02 claim with the switch off -> null');
select pg_temp.eq($$pg_temp.st(93)$$, 'skip_switch', 'AC-T3-02 ... and the state becomes skip_switch (the predicate is re-checked at claim)');
select pg_temp.x('postgres', $$select pg_temp.live(true)$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(94)$$);
select pg_temp.eq($$pg_temp.qn(94)$$, 'queued', 'AC-T3-02 (setup) 94 queued');
select pg_temp.x('postgres', $$update private.takedown_requests set auth = 'fail' where id = pg_temp.rid(94)$$);
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_claim(%s)', pg_temp.rid(94))) || '|' || pg_temp.st(94)$$, '<null>|skip_auth_fail', 'AC-T3-02 claim re-checks the predicate (auth turned to fail) -> null, skip_auth_fail');
select pg_temp.x('postgres', $$select pg_temp.wipe()$$);

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T3-03: provider events
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.x('postgres', $$select pg_temp.ack_row(100)$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(101)$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(102)$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(103)$$);
select pg_temp.x('postgres', $$select pg_temp.ack_row(104)$$);
select pg_temp.eq($$pg_temp.qn(100) || '|' || pg_temp.qn(101) || '|' || pg_temp.qn(102) || '|' || pg_temp.qn(103)$$, 'queued|queued|queued|queued', 'AC-T3-03 (setup) four queued');
select pg_temp.x('postgres', $$select pg_temp.setst(100, 'sent')$$);
select pg_temp.x('postgres', $$select pg_temp.setst(101, 'sent')$$);
select pg_temp.x('postgres', $$select pg_temp.setst(102, 'unconfirmed')$$);
select pg_temp.x('postgres', $$select pg_temp.setst(103, 'sending')$$);
select pg_temp.x('postgres', $$update private.takedown_requests set ack_ref = gen_random_uuid() where id = pg_temp.rid(104)$$);
create temp table ev0 as select
  (select md5(coalesce(string_agg(t::text, '|' order by t::text), '-')) from private.nl_provider_events t) as pe,
  (select md5(coalesce(string_agg(t::text, '|' order by t::text), '-')) from private.nl_suppressions t) as sup,
  (select md5(coalesce(string_agg(t::text, '|' order by t::text), '-')) from private.nl_alerts t) as al,
  (select md5(coalesce(string_agg(t::text, '|' order by t::text), '-')) from private.nl_sends t) as sn,
  (select md5(coalesce(string_agg(t::text, '|' order by t::text), '-')) from private.nl_outbox t) as ob;
create function pg_temp.ref(p_n int) returns text language sql as $$ select ack_ref::text from private.takedown_requests where id = pg_temp.rid(p_n) $$;
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_event(%L, %L, %L::uuid, null)', 'm1', 'email.complained', pg_temp.ref(100)))$$, 'complained', 'AC-T3-03 svc_takedown_ack_event(m1, email.complained, ref, null) -> complained');
select pg_temp.eq($$(select ack_state || '|' || coalesce(ack_last_event, '<null>') from private.takedown_requests where id = pg_temp.rid(100))$$, 'complained|m1', 'AC-T3-03 ... state complained and ack_last_event = the svix id');
select pg_temp.x('postgres', $$select pg_temp.ack_row(105, '{"envelope_from": "s100@example.org", "header_from": "s100@example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(105)$$, 'skip_blocked', 'AC-T3-03 a later request from that address -> skip_blocked');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_event(%L, %L, %L::uuid, %L)', 'm2', 'email.bounced', pg_temp.ref(101), 'permanent'))$$, 'bounced', 'AC-T3-03 email.bounced with a permanent bounce -> bounced');
select pg_temp.eq($$pg_temp.st(101)$$, 'bounced', 'AC-T3-03 ... stored bounced');
select pg_temp.x('postgres', $$select pg_temp.ack_row(106, '{"envelope_from": "s101@example.org", "header_from": "s101@example.org"}')$$);
select pg_temp.eq($$pg_temp.qn(106)$$, 'skip_blocked', 'AC-T3-03 a later request from the bounced address -> skip_blocked');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_event(%L, %L, %L::uuid, %L)', 'm3', 'email.bounced', pg_temp.ref(102), 'transient'))$$, 'ignored', 'AC-T3-03 a transient bounce -> ignored');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_event(%L, %L, %L::uuid, null)', 'm3b', 'email.bounced', pg_temp.ref(102)))$$, 'ignored', 'AC-T3-03 a bounce of unknown kind -> ignored');
select pg_temp.eq($$pg_temp.st(102)$$, 'unconfirmed', 'AC-T3-03 ... state unchanged');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_event(%L, %L, %L::uuid, null)', 'm4', 'email.delivered', pg_temp.ref(102)))$$, 'ignored', 'AC-T3-03 email.delivered -> ignored');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_event(%L, %L, %L::uuid, null)', 'm5', 'email.complained', gen_random_uuid()))$$, 'unknown', 'AC-T3-03 an unknown ref -> unknown');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_event(%L, %L, %L::uuid, null)', 'm6', 'email.complained', pg_temp.ref(103)))$$, 'complained', 'AC-T3-03 a complaint on a sending note -> complained');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_event(%L, %L, %L::uuid, null)', 'm7', 'email.complained', pg_temp.ref(104)))$$, 'ignored', 'AC-T3-03 a complaint on a note that was never sent (null state) -> ignored');
select pg_temp.eq($$pg_temp.st(104)$$, '<null>', 'AC-T3-03 ... and the state stays null');
select pg_temp.eq($$pg_temp.sv('service_role', format('public.svc_takedown_ack_event(%L, %L, %L::uuid, null)', 'bad id', 'email.complained', pg_temp.ref(102))) like 'ERR:22023%'$$, 'true', 'AC-T3-03 a svix id with a space is refused (22023)');
select pg_temp.eq($$pg_temp.st(102)$$, 'unconfirmed', 'AC-T3-03 ... without a state change');
select pg_temp.eq($$(select (pe = (select md5(coalesce(string_agg(t::text, '|' order by t::text), '-')) from private.nl_provider_events t)
   and sup = (select md5(coalesce(string_agg(t::text, '|' order by t::text), '-')) from private.nl_suppressions t)
   and al = (select md5(coalesce(string_agg(t::text, '|' order by t::text), '-')) from private.nl_alerts t)
   and sn = (select md5(coalesce(string_agg(t::text, '|' order by t::text), '-')) from private.nl_sends t)
   and ob = (select md5(coalesce(string_agg(t::text, '|' order by t::text), '-')) from private.nl_outbox t))::text from ev0)$$, 'true',
  'AC-T3-03 nl_provider_events, nl_suppressions, nl_alerts, nl_sends and nl_outbox are unchanged by every event above');
select pg_temp.x('postgres', $$select pg_temp.wipe()$$);

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T3-01 (last part): takedown_report keeps its T1 typed fields and gains ack_state; never the address or text
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.x('postgres', $$select pg_temp.ack_row(110)$$);
select pg_temp.eq($$pg_temp.qn(110)$$, 'queued', 'report (setup) 110 queued');
select pg_temp.eq($$(select (r ? 'ack_state')::text || '|' || (r ? 'id')::text || '|' || (r ? 'kind')::text from jsonb_array_elements(private.takedown_report(now() - interval '1 day', now() + interval '1 day') -> 'rows') r where (r ->> 'id')::bigint = pg_temp.rid(110))$$,
  'true|true|true', 'report row has ack_state next to the T1 fields');
select pg_temp.eq($$(select (private.takedown_report(now() - interval '1 day', now() + interval '1 day')::text like '%s110@example.org%')::text || '|' || (private.takedown_report(now() - interval '1 day', now() + interval '1 day')::text like '%Please remove%')::text)$$,
  'false|false', 'report holds neither the sender address nor the subject');
select pg_temp.x('postgres', $$select pg_temp.wipe()$$);

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-T3-01 re-run: the whole migration runs twice without a change.
-- RERUN-BODY: implementer pastes supabase/migrations/20261207000300_takedown_ack.sql here, between the $mig$ tags (Learnings 2026-12-03:
--   a guard-only block passes vacuously). Until the placeholder line below is replaced, the guard assertion fails on purpose.
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.x('postgres', $$select pg_temp.ack_row(120)$$);
select pg_temp.eq($$pg_temp.qn(120)$$, 'queued', 'rerun (setup) 120 queued, so the re-run has a row with ack columns set');
create temp table _td_mig as select $mig$
-- Takedown autopilot T3 (#193, Spec_Takedown_Autopilot §I2/§I3/§P-8/§P-9): the one neutral note to the person who wrote to takedown@.
-- The ack columns on takedown_requests, the note queue and its predicate (takedown_ack_queue + takedown_ack_check), the three service_role
-- calls the weekly-email and newsletter-events functions use (claim, mark, provider event), takedown_report with the note column, and
-- run_notify with the kind takedown_ack.
-- Idempotent: columns `if not exists`, functions `create or replace`, the canonical grant block last (plus exactly the three grants below).
-- takedown_ack_queue and takedown_ack_check are reachable by no API role; the runner calls the queue as postgres. The three svc_takedown_ack_*
-- are granted to service_role only. Callers serialize on the takedown lock pg_advisory_xact_lock(7311046301); nothing here takes the cluster
-- drain lock 7311046001, so none of it can raise `busy`.
-- Every ack_state other than null is terminal for queueing. The only transitions: null -> queued | skip_*; queued -> sending | skip_* (claim) or
-- skip_lost (sweep); sending -> sent | failed | unconfirmed | skip_budget (mark); sending | sent | unconfirmed -> complained | bounced (provider event).

-- 1 Columns (staff-only table, so no new grant)
alter table private.takedown_requests add column if not exists ack_ref uuid unique;
alter table private.takedown_requests add column if not exists ack_state text
  check (ack_state ~ '^(queued|sending|sent|failed|unconfirmed|complained|bounced|skip_[a-z_]{1,20})$');
alter table private.takedown_requests add column if not exists ack_at timestamptz;
alter table private.takedown_requests add column if not exists ack_code text check (ack_code ~ '^[a-z0-9_]{1,40}$');
alter table private.takedown_requests add column if not exists ack_last_event text check (ack_last_event ~ '^[A-Za-z0-9_.-]{1,100}$');

-- 2 takedown_ack_check (§P-8 predicate): 'ok' or the first failing code. Pure read; the caller holds the takedown lock and the row.
create or replace function private.takedown_ack_check(r private.takedown_requests, p_now timestamptz) returns text
language plpgsql stable set search_path = '' as $$
declare v_addr text; v_pt date := (p_now at time zone 'America/Los_Angeles')::date;
begin
  if not private.takedown_runner_ok() then return 'switch'; end if;
  if r.origin <> 'mail' then return 'origin'; end if;
  if r.dup_of is not null then return 'dup'; end if;
  if r.auto_kind is not null then return 'auto'; end if;
  if r.kind not in ('remove_events', 'stop_source', 'correction', 'add_calendar', 'other') then return 'kind'; end if;
  if r.legal or (r.parsed -> 'legal_language') = 'true'::jsonb then return 'legal'; end if;
  if r.envelope_from is null or r.header_from is null or lower(r.envelope_from) <> lower(r.header_from) then return 'from_mismatch'; end if;
  if split_part(lower(r.header_from), '@', 1) ~ '^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?([+._-].*)?)$' then return 'noreply'; end if;
  if r.received_at < p_now - interval '48 hours' then return 'late'; end if;
  if r.auth = 'fail' then return 'auth_fail'; end if;
  v_addr := lower(btrim(r.header_from));
  if exists (select 1 from private.takedown_requests q
              where q.id <> r.id and lower(btrim(q.header_from)) = v_addr and q.ack_state in ('complained', 'bounced')) then return 'blocked'; end if;
  if exists (select 1 from private.takedown_requests q
              where q.id <> r.id and lower(btrim(q.header_from)) = v_addr and q.ack_state in ('queued', 'sending', 'sent', 'unconfirmed')
                and q.ack_at > p_now - interval '7 days') then return 'recent'; end if;
  if exists (select 1 from private.nl_suppressions z where z.email_hash = extensions.digest(v_addr, 'sha256')) then return 'suppressed'; end if;
  if (select count(*) from private.takedown_requests q
       where q.id <> r.id and q.ack_state in ('queued', 'sending', 'sent', 'unconfirmed', 'complained', 'bounced')
         and (q.ack_at at time zone 'America/Los_Angeles')::date = v_pt) >= 5 then return 'day_cap'; end if;
  return 'ok';
end $$;

-- 3 takedown_ack_queue (§P-8): sweep stale queued rows, then queue (or skip) this request. Returns the request's ack_state, 'ack_off'
--   (nothing stored) when p_ack_on is false, or null when there is no such request.
create or replace function private.takedown_ack_queue(p_request bigint, p_ack_on boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare r private.takedown_requests; v_code text; v_rid bigint; v_now timestamptz := now();
begin
  perform pg_advisory_xact_lock(7311046301);
  update private.takedown_requests set ack_state = 'skip_lost', updated_at = v_now
   where ack_state = 'queued' and ack_at < v_now - interval '60 minutes';
  select * into r from private.takedown_requests x where x.id = p_request for update;
  if not found then return null; end if;
  if r.ack_state is not null then return r.ack_state; end if;
  if p_ack_on is not true then return 'ack_off'; end if;
  v_code := private.takedown_ack_check(r, v_now);
  if v_code <> 'ok' then
    update private.takedown_requests set ack_state = 'skip_' || v_code, ack_at = v_now, updated_at = v_now where id = r.id;
    return 'skip_' || v_code;
  end if;
  update private.takedown_requests set ack_state = 'queued', ack_at = v_now, ack_ref = coalesce(ack_ref, gen_random_uuid()), updated_at = v_now
   where id = r.id;
  v_rid := private.run_notify('takedown_ack', r.id);
  if v_rid is null then
    update private.takedown_requests set ack_state = 'skip_notify', updated_at = v_now where id = r.id;
    return 'skip_notify';
  end if;
  return 'queued';
end $$;

-- 4 svc_takedown_ack_claim: queued -> sending, after the predicate is checked again. {to, ack_ref, message_id}, or null.
create or replace function public.svc_takedown_ack_claim(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r private.takedown_requests; v_code text; v_now timestamptz := now();
begin
  perform pg_advisory_xact_lock(7311046301);
  select * into r from private.takedown_requests x where x.id = p_id for update;
  if not found or r.ack_state is distinct from 'queued' then return null; end if;
  v_code := private.takedown_ack_check(r, v_now);
  if v_code <> 'ok' then
    update private.takedown_requests set ack_state = 'skip_' || v_code, updated_at = v_now where id = r.id;
    return null;
  end if;
  update private.takedown_requests set ack_state = 'sending', updated_at = v_now where id = r.id;
  return jsonb_build_object('to', r.header_from, 'ack_ref', r.ack_ref, 'message_id', r.message_id);
end $$;

-- 5 svc_takedown_ack_mark: only a sending row, and only to sent | failed | unconfirmed | skip_budget; anything else is false.
create or replace function public.svc_takedown_ack_mark(p_id bigint, p_status text, p_code text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  if p_status is null or p_status not in ('sent', 'failed', 'unconfirmed', 'skip_budget')
     or p_code is null or p_code !~ '^[a-z0-9_]{1,40}$' then
    return false;
  end if;
  perform pg_advisory_xact_lock(7311046301);
  update private.takedown_requests set ack_state = p_status, ack_code = p_code, updated_at = now()
   where id = p_id and ack_state = 'sending';
  get diagnostics v_n = row_count;
  return v_n = 1;
end $$;

-- 6 svc_takedown_ack_event (§P-9): a Resend webhook about a note (tag td_ref). complained | bounced | ignored | unknown. Never touches nl_*.
create or replace function public.svc_takedown_ack_event(p_svix_id text, p_type text, p_ref uuid, p_bounce_kind text) returns text
language plpgsql security definer set search_path = '' as $$
declare r private.takedown_requests; v_to text;
begin
  if p_svix_id is null or p_svix_id !~ '^[A-Za-z0-9_.-]{1,100}$' then raise exception 'invalid_input' using errcode = '22023'; end if;
  if p_ref is null then return 'unknown'; end if;
  perform pg_advisory_xact_lock(7311046301);
  select * into r from private.takedown_requests x where x.ack_ref = p_ref for update;
  if not found then return 'unknown'; end if;
  v_to := case when p_type = 'email.complained' then 'complained'
               when p_type = 'email.bounced' and p_bounce_kind = 'permanent' then 'bounced' end;
  if v_to is null or r.ack_state is null or r.ack_state not in ('sending', 'sent', 'unconfirmed') then
    update private.takedown_requests set ack_last_event = p_svix_id, updated_at = now() where id = r.id;
    return 'ignored';
  end if;
  update private.takedown_requests set ack_state = v_to, ack_last_event = p_svix_id, updated_at = now() where id = r.id;
  return v_to;
end $$;

-- 7 takedown_report: T1's body plus ack_state (a note still queued after 60 min is shown as skip_lost; typed fields only, never subject, body, address or message id).
create or replace function private.takedown_report(p_since timestamptz, p_until timestamptz) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_state jsonb; v_rows jsonb;
begin
  select jsonb_build_object('armed_at', s.armed_at, 'last_ok_at', s.last_ok_at, 'last_error_code', s.last_error_code,
                            'last_error_at', s.last_error_at) into v_state
    from private.takedown_state s where s.id;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'origin', r.origin, 'kind', r.kind, 'state', r.state, 'ask', r.ask, 'legal', r.legal, 'auto_kind', r.auto_kind,
      'dup_of', r.dup_of, 'from_domain', r.from_domain, 'received_at', r.received_at, 'site_state', r.site_state,
      'site_cleared_at', r.site_cleared_at, 'owner_answer', r.owner_answer, 'owner_answered_at', r.owner_answered_at,
      'slugs', coalesce((select jsonb_agg(distinct s2) from (select e ->> 'event_slug' as s2
                           from jsonb_array_elements(case when jsonb_typeof(r.resolved #> '{events,linked}') = 'array'
                                                          then r.resolved #> '{events,linked}' else '[]'::jsonb end) e) z
                          where s2 ~ '^[a-z0-9-]{3,60}-[a-z0-9]{6}$'), '[]'::jsonb),
      'source_slug', case when r.resolved #>> '{source,slug}' ~ '^[a-z0-9][a-z0-9-]{0,79}$' then r.resolved #>> '{source,slug}' end,
      'fix_field', case when r.parsed #>> '{fix,field}' in ('title', 'date', 'start_time', 'end_time', 'all_day', 'organizer_url',
                                                             'ticket_url', 'price', 'venue') then r.parsed #>> '{fix,field}' end,
      'ack_state', case when r.ack_state = 'queued' and r.ack_at < now() - interval '60 minutes' then 'skip_lost' else r.ack_state end)
      order by r.received_at, r.id), '[]'::jsonb) into v_rows
    from private.takedown_requests r
   where (r.received_at >= p_since and r.received_at < p_until)
      or r.state in ('needs_owner', 'acted')
      or (r.owner_answered_at >= p_since and r.owner_answered_at < p_until);
  return jsonb_build_object('state', v_state, 'rows', v_rows);
end $$;

-- 8 run_notify: T1's body (20261207000100_takedown_intake.sql §2.8) with the kind takedown_ack added (needs report >= 1, no reason).
create or replace function private.run_notify(p_kind text, p_report bigint default null, p_reason text default null) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_url text; v_key text; v_body jsonb;
begin
  if p_kind is null or p_kind not in ('weekly', 'heartbeat', 'daily', 'autopilot_down', 'takedown_ack') then return null; end if;
  if p_kind in ('weekly', 'heartbeat') and (p_report is not null or p_reason is not null) then return null; end if;
  if p_kind = 'daily' and (p_report is null or p_report < 1 or p_reason is not null) then return null; end if;
  if p_kind = 'autopilot_down' and (p_reason is null or p_reason not in ('no_report', 'failed', 'stuck', 'takedown_stale')
                                    or (p_report is not null and p_report < 1)) then
    return null;
  end if;
  if p_kind = 'takedown_ack' and (p_report is null or p_report < 1 or p_reason is not null) then return null; end if;
  v_body := jsonb_build_object('kind', p_kind);
  if p_report is not null then v_body := v_body || jsonb_build_object('report', p_report); end if;
  if p_reason is not null then v_body := v_body || jsonb_build_object('reason', p_reason); end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'notify_function_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'notify_cron_secret';
  if coalesce(v_url, '') = '' or coalesce(v_key, '') = '' then return null; end if;   -- not configured: no-op
  if not private.notify_url_ok(v_url) then return null; end if;                        -- only ever this project's function
  return net.http_post(
    url := v_url,
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_key, 'Content-Type', 'application/json'),
    body := v_body,
    timeout_milliseconds := 30000);
end $$;

-- 9 Grants: the canonical block verbatim from 20261207000200_takedown_act.sql (2.6 Grants to EOF), plus exactly the three grants below.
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
grant execute on function public.svc_takedown_ack_claim(bigint) to service_role;
grant execute on function public.svc_takedown_ack_mark(bigint, text, text) to service_role;
grant execute on function public.svc_takedown_ack_event(text, text, uuid, text) to service_role;
-- Food & drink S3 (#192): later migration 20261209000200_regular_nights.sql adds this public read; the re-run snapshot is taken after all migrations, so the pasted body must restore it (same as 51_takedown_act).
grant execute on function public.list_regular_nights() to anon, authenticated;
grant execute on function public.public_nl_latest_picks() to anon, authenticated;
-- Newsletter admin tab (#255): later migration 20261211000500_newsletter_admin.sql adds these six staff-only grants; the re-run snapshot is taken after all migrations, so the pasted body must restore them (same as 51_takedown_act).
grant execute on function public.admin_nl_overview(boolean) to authenticated;
grant execute on function public.admin_nl_subscribers(text, text, boolean, text, integer) to authenticated;
grant execute on function public.admin_nl_remove(uuid) to authenticated;
grant execute on function public.admin_nl_issues(boolean, text, integer) to authenticated;
grant execute on function public.admin_nl_issue(text) to authenticated;
grant execute on function public.admin_nl_health() to authenticated;
-- Organizer submissions (#organizer-intake): later migrations 20261216000100_organizer_submissions.sql and
-- 20261216000200_organizer_media_read.sql; the re-run snapshot is taken after all migrations, so the pasted body must restore them.
grant execute on function public.svc_submission_create(jsonb) to service_role;
grant execute on function public.svc_submission_upload_slots(uuid, text) to service_role;
grant execute on function public.svc_submission_media_verify(uuid, smallint, jsonb) to service_role;
grant execute on function public.svc_submission_finalize(uuid, text) to service_role;
grant execute on function public.svc_submission_notify_claim(uuid, integer) to service_role;
grant execute on function public.svc_submission_notify_payload(uuid) to service_role;
grant execute on function public.svc_submission_notify_prepare(uuid, uuid) to service_role;
grant execute on function public.svc_submission_notify_mark(uuid, uuid, text, text, integer) to service_role;
grant execute on function public.svc_submission_approve(uuid, jsonb) to service_role;
grant execute on function public.svc_submission_decline(uuid, text) to service_role;
grant execute on function public.svc_submission_map_calendar(uuid, text, text) to service_role;
grant execute on function public.svc_submission_stop_series(uuid, boolean) to service_role;
grant execute on function public.svc_submission_storage_claim(integer) to service_role;
grant execute on function public.svc_submission_storage_mark(uuid, text) to service_role;
grant execute on function public.svc_submission_sweep() to service_role;
grant execute on function public.admin_submissions_list() to authenticated;
grant execute on function public.admin_submission_detail(uuid) to authenticated;
grant execute on function public.admin_retry_submission_notify(uuid) to authenticated;
grant execute on function public.public_event_media(uuid) to anon, authenticated;
$mig$::text as body;
select ok(position('RERUN-BODY' in (select body from _td_mig)) = 0
      and position('takedown_ack_queue' in (select body from _td_mig)) > 0
      and position('svc_takedown_ack_event' in (select body from _td_mig)) > 0
      and position('ack_ref' in (select body from _td_mig)) > 0,
  'AC-T3-04 the whole migration body is pasted into this test (the RERUN-BODY placeholder is gone)');
create temp table _td_snap as select
  pg_temp.snap('private.takedown_requests') as req,
  (select md5(string_agg(pg_get_functiondef(p.oid), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'private' and p.proname in ('takedown_ack_check', 'takedown_ack_queue', 'takedown_report', 'run_notify'))
       or (n.nspname = 'public' and p.proname in ('svc_takedown_ack_claim', 'svc_takedown_ack_mark', 'svc_takedown_ack_event'))) as defs,
  (select md5(string_agg(p.oid::regprocedure::text || ':' || (select coalesce(string_agg(a::text, ',' order by a::text), '-') from unnest(coalesce(p.proacl, '{}'::aclitem[])) a), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')) as fn_acl,
  (select md5(string_agg(c.relname || ':' || coalesce(c.relacl::text, 'null') || ':' || c.relrowsecurity::text || c.relforcerowsecurity::text, '|' order by c.relname)) from pg_class c
    join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'private') and c.relkind in ('r', 'S')) as rel_acl,
  (select md5(string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnum, '|' order by a.attnum)) from pg_attribute a
    where a.attrelid = 'private.takedown_requests'::regclass and a.attnum > 0 and not a.attisdropped) as cols,
  (select count(*) from cron.job where jobname like 'tv-%') as jobs;
select is(case when position('RERUN-BODY' in (select body from _td_mig)) = 0 then pg_temp.x('postgres', (select body from _td_mig)) else 'placeholder not replaced' end,
  'OK', 'AC-T3-04 the whole migration re-runs without error');
select is((select (pg_temp.snap('private.takedown_requests') = req and req not like 'ERR:%' and req <> '-')::text from _td_snap), 'true',
  'AC-T3-04 re-run leaves every takedown_requests row unchanged (ack_ref and ack_state kept, not reset; the table has rows)');
select is((select ((select md5(string_agg(pg_get_functiondef(p.oid), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'private' and p.proname in ('takedown_ack_check', 'takedown_ack_queue', 'takedown_report', 'run_notify'))
       or (n.nspname = 'public' and p.proname in ('svc_takedown_ack_claim', 'svc_takedown_ack_mark', 'svc_takedown_ack_event'))) = defs
    and (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'private' and p.proname in ('takedown_ack_check', 'takedown_ack_queue', 'takedown_report', 'run_notify'))
       or (n.nspname = 'public' and p.proname in ('svc_takedown_ack_claim', 'svc_takedown_ack_mark', 'svc_takedown_ack_event'))) = 7)::text from _td_snap),
  'true', 'AC-T3-04 re-run leaves the seven function definitions byte-identical (all seven exist)');
select is((select md5(string_agg(p.oid::regprocedure::text || ':' || (select coalesce(string_agg(a::text, ',' order by a::text), '-') from unnest(coalesce(p.proacl, '{}'::aclitem[])) a), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')) = (select fn_acl from _td_snap) and to_regprocedure('public.svc_takedown_ack_event(text, text, uuid, text)') is not null, true,
  'AC-T3-04 re-run leaves every function ACL in public and private unchanged');
select is((select md5(string_agg(c.relname || ':' || coalesce(c.relacl::text, 'null') || ':' || c.relrowsecurity::text || c.relforcerowsecurity::text, '|' order by c.relname)) from pg_class c
    join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'private') and c.relkind in ('r', 'S')) = (select rel_acl from _td_snap)
    and to_regclass('private.takedown_requests') is not null, true, 'AC-T3-04 re-run leaves every table and sequence ACL and RLS flag unchanged');
select is((select md5(string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnum, '|' order by a.attnum)) from pg_attribute a
    where a.attrelid = 'private.takedown_requests'::regclass and a.attnum > 0 and not a.attisdropped) = (select cols from _td_snap), true, 'AC-T3-04 re-run leaves the takedown_requests columns as they were (no duplicate or moved column)');
select is((select count(*) from cron.job where jobname like 'tv-%'), (select jobs from _td_snap), 'AC-T3-04 re-run leaves the cron jobs as they were');
select pg_temp.eq($$(select string_agg(p.proname || ':' || (has_function_privilege('service_role', p.oid, 'EXECUTE'))::text || ':' || (has_function_privilege('anon', p.oid, 'EXECUTE'))::text
     || ':' || (has_function_privilege('authenticated', p.oid, 'EXECUTE'))::text, ',' order by p.proname)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'svc\_takedown\_ack\_%')$$,
  'svc_takedown_ack_claim:true:false:false,svc_takedown_ack_event:true:false:false,svc_takedown_ack_mark:true:false:false', 'AC-T3-04 after the re-run the three grants are still service_role only');

select * from finish();
rollback;
