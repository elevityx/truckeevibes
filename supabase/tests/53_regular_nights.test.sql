-- Food & drink S3 regular nights (issue 192, Spec_Food_Drink_S3 AC1-AC7). Written FIRST (TDD): every check fails until
-- 2026*_regular_nights.sql exists. Every call into code under test goes through pg_temp.v / x / q, so a missing object fails one assertion.
-- Census edits (AC8: 01_acl, 28, 30, 31, 36) are separate and land with the migration.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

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
-- insert one fixture row as postgres: ins(label, weekday, last_verified, next_check, state, misses, transient, extra-set jsonb)
create function pg_temp.ins(p_label text, p_day text, p_ver date, p_next date, p_state text default 'active', p_misses int default 0,
                            p_transient int default 0, p_over jsonb default '{}') returns text language plpgsql as $$
declare v_msg text;
begin
  insert into private.regular_nights (venue, town, area, weekdays, start_time, end_time, label, host_url, verify_url, phrases,
      approved_by_owner, approval_ref, last_verified_at, next_check_on, misses, transient, state, human_reason, hide_reason)
  values ('Test Venue', 'Truckee', 'truckee', array[p_day], nullif(p_over ->> 'start_time','')::time, nullif(p_over ->> 'end_time','')::time,
      p_label, 'https://v.example.test/' || p_label, p_over ->> 'verify_url', array['phrase ' || p_label],
      '2026-12-01', 'test approval', p_ver, p_next, p_misses, p_transient, p_state,
      case when p_state = 'needs_human' then 'blocked' end, case when p_state = 'hidden' then 'owner_drop' end);
  return 'OK';
exception when others then
  get stacked diagnostics v_msg = message_text;
  return 'ERR:' || sqlstate || '|' || v_msg;
end $$;
create function pg_temp.rid(p_label text) returns bigint language plpgsql as $$
declare r bigint;
begin select id into r from private.regular_nights where label = p_label; return r;
exception when others then return null; end $$;
create function pg_temp.col(p_label text, p_col text) returns text language plpgsql as $$
declare r text;
begin execute format('select %I::text from private.regular_nights where label = %L', p_col, p_label) into r; return coalesce(r, '<null>');
exception when others then return 'ERR:' || sqlstate; end $$;
-- a valid insert payload
create function pg_temp.pl(p_over jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('candidate_no', 11, 'venue', 'Tacos Jalisco (Truckee)', 'town', 'Truckee', 'area', 'truckee', 'weekday', 'tue',
    'label', 'Taco Tuesday', 'host_url', 'https://authentictacosjalisco.com/x/', 'phrases', jsonb_build_array('Taco Tuesday'),
    'approved_by_owner', '2026-12-06', 'approval_ref', 'owner reply 2026-12-06', 'verified_on', '2026-12-07') || p_over $$;
create function pg_temp.verdict(p_label text, p_out text, p_today text) returns text language sql as $$
  select pg_temp.v('postgres', format('private.regular_night_verdict(%s, %L, %L::date)', pg_temp.rid(p_label), p_out, p_today)) $$;

-- AC1 shape and access -------------------------------------------------------------------------------------------------
select pg_temp.eq($$(select count(*) from pg_class where oid = 'private.regular_nights'::regclass and relrowsecurity and relforcerowsecurity)$$, '1', 'AC1 RLS enabled and forced');
select ok(pg_temp.x('anon', 'select * from private.regular_nights') like 'ERR:42501%', 'AC1 anon select -> 42501');
select ok(pg_temp.x('user', 'select * from private.regular_nights') like 'ERR:42501%', 'AC1 authenticated select -> 42501');
select pg_temp.eq($$(select bool_or(has_table_privilege('service_role', 'private.regular_nights', p)) from unnest(array['select','insert','update','delete','truncate','references','trigger']) p)$$, 'false', 'AC1 service_role has no table privilege');
select pg_temp.eq($$(select p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=""'] from pg_proc p where p.oid = 'public.list_regular_nights()'::regprocedure)$$, 'true', 'AC1 list_regular_nights is security definer, stable, search_path empty');
select pg_temp.eq($$(has_function_privilege('anon', 'public.list_regular_nights()', 'execute') and has_function_privilege('authenticated', 'public.list_regular_nights()', 'execute'))$$, 'true', 'AC1 anon and authenticated may execute list_regular_nights');
select pg_temp.eq($$(has_function_privilege('service_role', 'public.list_regular_nights()', 'execute') or has_function_privilege('public', 'public.list_regular_nights()', 'execute'))$$, 'false', 'AC1 service_role and PUBLIC may not');
select pg_temp.eq($$(select count(*) from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname in ('regular_night_insert','regular_night_verdict','regular_night_owner','regular_nights_due','regular_nights_expire','regular_nights_needs','regular_nights_visible','rn_url_ok','rn_phrases_ok','rn_pacific_today') and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute')))$$, '0', 'AC1 no private function is executable by anon/authenticated/service_role');
select pg_temp.eq($$(select count(*) from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname in ('regular_night_insert','regular_night_verdict','regular_night_owner','regular_nights_due','regular_nights_expire','regular_nights_needs','regular_nights_visible','rn_url_ok','rn_phrases_ok','rn_pacific_today'))$$, '10', 'AC1 all 10 private functions exist');

-- AC2 only approved one-day entries -----------------------------------------------------------------------------------
select ok(pg_temp.ins('ok-base', 'tue', '2026-12-07', '2027-01-06') = 'OK', 'AC2 a valid row inserts (control)');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','truckee','{tue,wed}','c1','https://a.test/1','{"phrase one"}','2026-12-01','ref','2026-12-02','2027-01-01')$q$) like 'ERR:23514%', 'AC2 two weekdays refused');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','truckee','{}','c2','https://a.test/2','{"phrase one"}','2026-12-01','ref','2026-12-02','2027-01-01')$q$) like 'ERR:23514%', 'AC2 empty weekdays refused');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','truckee','{tuesday}','c3','https://a.test/3','{"phrase one"}','2026-12-01','ref','2026-12-02','2027-01-01')$q$) like 'ERR:23514%', 'AC2 long day name refused');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','truckee','{tue}','c4','https://a.test/4','{"phrase one"}',null,'ref','2026-12-02','2027-01-01')$q$) like 'ERR:23502%', 'AC2 null approved_by_owner refused');
select ok(pg_temp.ins('c5', 'tue', '2026-12-07', '2027-01-06', 'active', 0, 0, '{}') = 'OK', 'AC2 control for url cases');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','truckee','{tue}','c6','http://x.test/','{"phrase one"}','2026-12-01','ref','2026-12-02','2027-01-01')$q$) like 'ERR:23514%', 'AC2 http url refused');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','truckee','{tue}','c7','https://X.test/','{"phrase one"}','2026-12-01','ref','2026-12-02','2027-01-01')$q$) like 'ERR:23514%', 'AC2 uppercase host refused');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','truckee','{tue}','c8','https://x.test:8443/','{"phrase one"}','2026-12-01','ref','2026-12-02','2027-01-01')$q$) like 'ERR:23514%', 'AC2 port refused');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','truckee','{tue}',repeat('x',41),'https://a.test/9','{"phrase one"}','2026-12-01','ref','2026-12-02','2027-01-01')$q$) like 'ERR:23514%', 'AC2 41-char label refused');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','truckee','{tue}','c10','https://a.test/10','{}','2026-12-01','ref','2026-12-02','2027-01-01')$q$) like 'ERR:23514%', 'AC2 empty phrases refused');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','truckee','{tue}','c11','https://a.test/11','{abc}','2026-12-01','ref','2026-12-02','2027-01-01')$q$) like 'ERR:23514%', 'AC2 3-char phrase refused');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','tahoe','{tue}','c12','https://a.test/12','{"phrase one"}','2026-12-01','ref','2026-12-02','2027-01-01')$q$) like 'ERR:23503%', 'AC2 unknown area -> 23503');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,end_time,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','truckee','{tue}','17:00','c13','https://a.test/13','{"phrase one"}','2026-12-01','ref','2026-12-02','2027-01-01')$q$) like 'ERR:23514%', 'AC2 end_time without start_time refused');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on) values ('V1','Truckee','truckee','{tue}','c14','https://a.test/14','{"phrase one"}','2026-12-05','ref','2026-12-02','2027-01-01')$q$) like 'ERR:23514%', 'AC2 last_verified_at < approved_by_owner refused');
select ok(pg_temp.x('postgres', $q$insert into private.regular_nights (venue,town,area,weekdays,label,host_url,phrases,approved_by_owner,approval_ref,last_verified_at,next_check_on,state) values ('V1','Truckee','truckee','{tue}','c15','https://a.test/15','{"phrase one"}','2026-12-01','ref','2026-12-02','2027-01-01','hidden')$q$) like 'ERR:23514%', 'AC2 hidden without hide_reason refused');

-- AC3 insert -----------------------------------------------------------------------------------------------------------
select pg_temp.eq($$(private.regular_night_insert(pg_temp.pl(), '2026-12-07'::date) ->> 'result')$$, 'inserted', 'AC3 insert returns inserted');
select pg_temp.eq($$(select state || '|' || misses || '|' || transient || '|' || last_verified_at || '|' || next_check_on || '|' || last_outcome || '|' || weekdays::text from private.regular_nights where label = 'Taco Tuesday')$$,
  'active|0|0|2026-12-07|2027-01-06|found|{tue}', 'AC3 the row reads as specified');
select pg_temp.eq($$(private.regular_night_insert(pg_temp.pl(), '2026-12-07'::date) ->> 'result')$$, 'exists', 'AC3 same host_url+label -> exists');
select pg_temp.eq($$(select count(*) from private.regular_nights where label = 'Taco Tuesday')$$, '1', 'AC3 still one row');
select ok(pg_temp.x('postgres', $q$select private.regular_night_insert(pg_temp.pl('{"foo":1}'), '2026-12-07'::date)$q$) like 'ERR:22023|rn_bad_input|foo%', 'AC3 extra key foo -> 22023 rn_bad_input');
select ok(pg_temp.x('postgres', $q$select private.regular_night_insert(pg_temp.pl('{"verified_on":"2026-12-08","label":"Other"}'), '2026-12-07'::date)$q$) like 'ERR:22023%', 'AC3 verified_on after p_today -> 22023');

-- AC4 visibility ---------------------------------------------------------------------------------------------------------
select ok(pg_temp.ins('v-45', 'wed', '2027-01-06', '2027-02-05') = 'OK', 'setup');
select ok(pg_temp.ins('v-46', 'wed', '2027-01-05', '2027-02-05') = 'OK', 'setup');
select ok(pg_temp.ins('v-nh', 'mon', '2027-01-10', '2027-02-05', 'needs_human') = 'OK', 'setup');
select ok(pg_temp.ins('v-hid', 'mon', '2027-02-01', '2027-02-05', 'hidden') = 'OK', 'setup');
select ok(pg_temp.ins('v-sun', 'sun', '2027-02-10', '2027-03-05', 'active', 0, 0, '{"start_time":"09:30","end_time":"11:00"}') = 'OK', 'setup');
select pg_temp.eq($$(select string_agg(label, ',' order by ord) from (select label, row_number() over () ord from private.regular_nights_visible('2027-02-20'::date) where label in ('v-45','v-46','v-nh','v-hid','v-sun')) s)$$,
  'v-nh,v-45,v-sun', 'AC4 visibility: 45-day active in, 46-day out, needs_human in, hidden out, Mon->Sun order');
select pg_temp.eq($$(select start_time || '-' || end_time from private.regular_nights_visible('2027-02-20'::date) where label = 'v-sun')$$, '09:30-11:00', 'AC4 times are HH:MM text');
select pg_temp.eq($$(select string_agg(a, ',' order by o) from (select unnest(proargnames[(pronargs+1):]) a, generate_series(1, 9) o from pg_proc where oid = 'private.regular_nights_visible(date)'::regprocedure) s)$$,
  'weekday,start_time,end_time,label,detail,venue,town,area,host_url', 'AC4 result columns are exactly the nine public ones');
select pg_temp.eq($$(select (select count(*) from public.list_regular_nights()) = (select count(*) from private.regular_nights_visible(private.rn_pacific_today())))$$, 'true', 'AC4 list_regular_nights equals visible(rn_pacific_today())');
select ok(
  pg_temp.v('anon', $ae$(select coalesce(md5(string_agg(row_text, '|' order by row_text)), '-') from (select label || '|' || weekday || '|' || host_url as row_text from public.list_regular_nights() order by label) s)$ae$)
  = pg_temp.q($$(select coalesce(md5(string_agg(row_text, '|' order by row_text)), '-') from (select label || '|' || weekday || '|' || host_url as row_text from private.regular_nights_visible(private.rn_pacific_today()) order by label) s)$$),
  'AC4 anon list_regular_nights matches visible set');
select ok(pg_temp.x('anon', 'select * from public.list_regular_nights()') = 'OK', 'AC4 anon can call list_regular_nights');

-- AC5 verdict matrix -------------------------------------------------------------------------------------------------------
select ok(pg_temp.ins('m-found', 'mon', '2026-12-07', '2026-12-30', 'active', 1, 2) = 'OK', 'setup');
select pg_temp.eq($$pg_temp.verdict('m-found', 'found', '2027-01-06')$$, 'active', 'AC5 found -> active');
select pg_temp.eq($$(select misses || '|' || transient || '|' || next_check_on || '|' || last_verified_at || '|' || last_outcome || '|' || last_checked_on from private.regular_nights where label = 'm-found')$$, '0|0|2027-02-05|2027-01-06|found|2027-01-06', 'AC5 found resets counters, +30 days, sets verified');
select ok(pg_temp.ins('m-miss', 'mon', '2026-12-07', '2026-12-30') = 'OK', 'setup');
select pg_temp.eq($$pg_temp.verdict('m-miss', 'missing', '2027-01-06')$$, 'active', 'AC5 first missing stays active');
select pg_temp.eq($$(select misses || '|' || next_check_on from private.regular_nights where label = 'm-miss')$$, '1|2027-01-13', 'AC5 first missing: misses 1, +7 days');
select pg_temp.eq($$pg_temp.verdict('m-miss', 'gone', '2027-01-13')$$, 'hidden', 'AC5 second miss (gone) hides');
select pg_temp.eq($$(select hide_reason from private.regular_nights where label = 'm-miss')$$, 'host_dropped', 'AC5 hide_reason host_dropped');
select ok(pg_temp.ins('m-mtm', 'mon', '2026-12-07', '2026-12-30') = 'OK', 'setup');
select pg_temp.eq($$pg_temp.verdict('m-mtm', 'missing', '2027-01-06')$$, 'active', 'setup m-mtm first missing');
select pg_temp.eq($$pg_temp.verdict('m-mtm', 'transient', '2027-01-07')$$, 'active', 'AC5 transient between misses stays active');
select pg_temp.eq($$(select misses || '|' || transient || '|' || next_check_on from private.regular_nights where label = 'm-mtm')$$, '1|1|2027-01-08', 'AC5 transient leaves misses, +1 day');
select pg_temp.eq($$pg_temp.verdict('m-mtm', 'missing', '2027-01-08')$$, 'hidden', 'AC5 missing, transient, missing hides');
select ok(pg_temp.ins('m-mf', 'mon', '2026-12-07', '2026-12-30') = 'OK', 'setup');
select pg_temp.eq($$pg_temp.verdict('m-mf', 'missing', '2027-01-06')$$, 'active', 'setup m-mf missing');
select pg_temp.eq($$pg_temp.verdict('m-mf', 'found', '2027-01-13')$$, 'active', 'setup m-mf found');
select pg_temp.eq($$(select misses from private.regular_nights where label = 'm-mf')$$, '0', 'AC5 missing then found resets misses');
select ok(pg_temp.ins('m-tr', 'mon', '2026-12-07', '2026-12-30') = 'OK', 'setup');
select pg_temp.eq($$pg_temp.verdict('m-tr', 'transient', '2027-01-06')$$, 'active', 'setup m-tr t1');
select pg_temp.eq($$pg_temp.verdict('m-tr', 'transient', '2027-01-07')$$, 'active', 'setup m-tr t2');
select pg_temp.eq($$pg_temp.verdict('m-tr', 'transient', '2027-01-08')$$, 'needs_human', 'AC5 third transient -> needs_human');
select pg_temp.eq($$(select human_reason from private.regular_nights where label = 'm-tr')$$, 'transient', 'AC5 human_reason transient');
select ok(pg_temp.ins('m-rob', 'mon', '2026-12-07', '2026-12-30') = 'OK', 'setup');
select pg_temp.eq($$pg_temp.verdict('m-rob', 'robots', '2027-01-06')$$, 'hidden', 'AC5 robots -> hidden');
select pg_temp.eq($$(select hide_reason from private.regular_nights where label = 'm-rob')$$, 'robots', 'AC5 hide_reason robots');
select ok(pg_temp.ins('m-b1', 'mon', '2026-12-07', '2026-12-30') = 'OK', 'setup');
select ok(pg_temp.ins('m-b2', 'tue', '2026-12-07', '2026-12-30') = 'OK', 'setup');
select ok(pg_temp.ins('m-b3', 'wed', '2026-12-07', '2026-12-30') = 'OK', 'setup');
select ok(pg_temp.ins('m-b4', 'thu', '2026-12-07', '2026-12-30') = 'OK', 'setup');
select ok(pg_temp.ins('m-b5', 'fri', '2026-12-07', '2026-12-30') = 'OK', 'setup');
select ok(pg_temp.ins('m-b6', 'sat', '2026-12-07', '2026-12-30') = 'OK', 'setup');
select pg_temp.eq($$pg_temp.verdict('m-b1', 'blocked', '2027-01-06')$$, 'needs_human', 'setup m-b1 blocked');
select pg_temp.eq($$(select state || '/' || human_reason from private.regular_nights where label = 'm-b1')$$, 'needs_human/blocked', 'AC5 blocked -> needs_human');
select pg_temp.eq($$pg_temp.verdict('m-b2', 'needs_js', '2027-01-06')$$, 'needs_human', 'setup m-b2 needs_js');
select pg_temp.eq($$(select state || '/' || human_reason from private.regular_nights where label = 'm-b2')$$, 'needs_human/needs_js', 'AC5 needs_js');
select pg_temp.eq($$pg_temp.verdict('m-b3', 'redirect', '2027-01-06')$$, 'needs_human', 'setup m-b3 redirect');
select pg_temp.eq($$(select state || '/' || human_reason from private.regular_nights where label = 'm-b3')$$, 'needs_human/redirect', 'AC5 redirect');
select pg_temp.eq($$pg_temp.verdict('m-b4', 'private_ip', '2027-01-06')$$, 'needs_human', 'setup m-b4 private_ip');
select pg_temp.eq($$(select state || '/' || human_reason from private.regular_nights where label = 'm-b4')$$, 'needs_human/private_ip', 'AC5 private_ip');
select pg_temp.eq($$pg_temp.verdict('m-b5', 'http_other', '2027-01-06')$$, 'needs_human', 'setup m-b5 http_other');
select pg_temp.eq($$(select state || '/' || human_reason from private.regular_nights where label = 'm-b5')$$, 'needs_human/http_other', 'AC5 http_other');
select pg_temp.eq($$pg_temp.verdict('m-b6', 'crawl_delay', '2027-01-06')$$, 'needs_human', 'setup m-b6 crawl_delay');
select pg_temp.eq($$(select state || '/' || human_reason from private.regular_nights where label = 'm-b6')$$, 'needs_human/crawl_delay', 'AC5 crawl_delay');
select pg_temp.eq($$pg_temp.verdict('m-b1', 'found', '2027-01-07')$$, 'ignored', 'AC5 verdict on needs_human row -> ignored');
select pg_temp.eq($$pg_temp.verdict('m-rob', 'found', '2027-01-07')$$, 'ignored', 'AC5 verdict on hidden row -> ignored');
select pg_temp.eq($$(select state from private.regular_nights where label = 'm-rob')$$, 'hidden', 'AC5 ignored changes nothing');
select pg_temp.eq($$private.regular_night_verdict(-1, 'found', '2027-01-06'::date)$$, 'not_found', 'AC5 unknown id -> not_found');
select ok(pg_temp.x('postgres', format($q$select private.regular_night_verdict(%s, 'ok', '2027-01-06'::date)$q$, pg_temp.rid('m-found'))) like 'ERR:22023%', 'AC5 unknown outcome ok -> 22023');
select ok(pg_temp.err(pg_temp.x('postgres', format($q$select private.regular_night_verdict(%s, null, '2027-01-06'::date)$q$, pg_temp.rid('m-found'))), '22023', 'rn_bad_input', 'p_outcome'), 'AC5 null p_outcome -> 22023');
select pg_temp.eq($$pg_temp.col('m-found', 'last_checked_on')$$, '2027-01-06', 'AC5 control: last_checked_on before the null-today call');
select ok(pg_temp.x('postgres', format($q$select private.regular_night_verdict(%s, 'found', null)$q$, pg_temp.rid('m-found'))) like 'ERR:22023%', 'AC5 null p_today -> 22023');
select pg_temp.eq($$pg_temp.col('m-found', 'last_checked_on')$$, '2027-01-06', 'AC5 null p_today changed nothing');

-- AC6 due / expire ---------------------------------------------------------------------------------------------------------
select ok(pg_temp.ins('d-due', 'mon', '2026-12-20', '2027-01-06', 'active', 0, 0, '{"verify_url":"https://verify.example.test/boot"}') = 'OK', 'setup');
select ok(pg_temp.ins('d-later', 'mon', '2026-12-20', '2027-01-07') = 'OK', 'setup');
select ok(pg_temp.ins('d-nh', 'mon', '2026-12-20', '2027-01-06', 'needs_human') = 'OK', 'setup');
select ok(pg_temp.ins('d-hid', 'mon', '2026-12-20', '2027-01-06', 'hidden') = 'OK', 'setup');
select pg_temp.eq($$(select string_agg(url, ',') from private.regular_nights_due('2027-01-06'::date) where id = pg_temp.rid('d-due'))$$, 'https://verify.example.test/boot', 'AC6 due returns the row with verify_url as url');
select pg_temp.eq($$(select count(*) from private.regular_nights_due('2027-01-06'::date) where id in (pg_temp.rid('d-later'), pg_temp.rid('d-nh'), pg_temp.rid('d-hid')))$$, '0', 'AC6 not-due, needs_human and hidden rows are never due');
select ok(pg_temp.x('postgres', $q$
  insert into private.regular_nights (venue, town, area, weekdays, label, host_url, phrases, approved_by_owner, approval_ref, last_verified_at, next_check_on, state)
  select 'Cap Venue', 'Truckee', 'truckee', array['tue'], 'due-cap-' || g, 'https://cap.example.test/' || g, array['phrase cap'], '2026-12-01'::date, 'cap test', '2026-12-07'::date, '2026-12-01'::date, 'active'
    from generate_series(1, 55) g
$q$) = 'OK', 'setup: 55 active rows due by 2099-01-01 for the p_limit cap');
select pg_temp.eq($$(select count(*) from private.regular_nights_due('2099-01-01'::date, 1000))$$, '50', 'AC6 due is capped at 50');
select ok(pg_temp.x('postgres', $q$delete from private.regular_nights$q$) = 'OK', 'setup: isolate AC6 expire boundary');
select ok(pg_temp.ins('e-46', 'tue', '2026-12-26', '2027-03-01', 'needs_human') = 'OK', 'setup');
select pg_temp.eq($$private.regular_nights_expire('2027-02-09'::date)$$, '0', 'AC6 expire on day 45 returns 0');
select pg_temp.eq($$pg_temp.col('e-46', 'state')$$, 'needs_human', 'AC6 e-46 still needs_human after day-45 expire');
select pg_temp.eq($$private.regular_nights_expire('2027-02-10'::date)$$, '1', 'AC6 expire on day 46 returns 1');
select pg_temp.eq($$(select state || '|' || hide_reason || '|' || coalesce(human_reason, '<null>') from private.regular_nights where label = 'e-46')$$, 'hidden|expired|<null>', 'AC6 e-46 expired on day 46');
select ok(pg_temp.ins('e-x', 'tue', '2027-01-06', '2027-03-01', 'needs_human') = 'OK', 'setup');
select pg_temp.eq($$private.regular_nights_expire('2027-02-21'::date)$$, '1', 'AC6 e-x expires on 2027-02-21 returning 1');
select pg_temp.eq($$(select state || '|' || hide_reason || '|' || coalesce(human_reason, '<null>') from private.regular_nights where label = 'e-x')$$, 'hidden|expired|<null>', 'AC6 46-day needs_human row expired, human_reason cleared');
select pg_temp.eq($$private.regular_nights_expire('2027-02-21'::date)$$, '0', 'AC6 second expire returns 0');

-- AC7 owner ------------------------------------------------------------------------------------------------------------------
select ok(pg_temp.ins('o-nh', 'mon', '2026-12-20', '2027-01-06', 'needs_human', 2, 2) = 'OK', 'setup');
select pg_temp.eq($$private.regular_night_owner(pg_temp.rid('o-nh'), 'ok', 'owner_chat', '2027-01-20'::date)$$, 'active', 'AC7 ok -> active');
select pg_temp.eq($$(select last_verified_at || '|' || misses || '|' || transient || '|' || next_check_on || '|' || last_outcome from private.regular_nights where label = 'o-nh')$$, '2027-01-20|0|0|2027-02-19|owner_ok:owner_chat', 'AC7 ok resets and sets +30');
select pg_temp.eq($$private.regular_night_owner(pg_temp.rid('o-nh'), 'drop', 'conductor', '2027-01-21'::date)$$, 'hidden', 'AC7 drop -> hidden');
select pg_temp.eq($$(select hide_reason from private.regular_nights where label = 'o-nh')$$, 'owner_drop', 'AC7 hide_reason owner_drop');
select pg_temp.eq($$private.regular_night_owner(pg_temp.rid('o-nh'), 'ok', 'owner_chat', '2027-01-22'::date)$$, 'active', 'AC7 ok revives a hidden row');
select ok(pg_temp.x('postgres', format($q$select private.regular_night_owner(%s, 'ok', 'cc', '2027-01-22'::date)$q$, pg_temp.rid('o-nh'))) like 'ERR:22023%', 'AC7 p_by cc -> 22023');
select ok(pg_temp.x('postgres', format($q$select private.regular_night_owner(%s, null, 'owner_chat', '2027-01-22'::date)$q$, pg_temp.rid('o-nh'))) like 'ERR:22023%', 'AC7 null p_action -> 22023');
select ok(pg_temp.x('postgres', format($q$select private.regular_night_owner(%s, 'ok', null, '2027-01-22'::date)$q$, pg_temp.rid('o-nh'))) like 'ERR:22023%', 'AC7 null p_by -> 22023');
select pg_temp.eq($$private.regular_night_owner(-1, 'ok', 'owner_chat', '2027-01-22'::date)$$, 'not_found', 'AC7 unknown id -> not_found');

select * from finish();
rollback;
