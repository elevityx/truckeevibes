-- Amendment UI-B6 (§16.26): svc_nl_confirm already path — AC-UB6-01.
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);
set local check_function_bodies = off;

create temp table settings0 as select * from private.nl_settings;
create function pg_temp.reset_nl() returns void language plpgsql as $$
begin
  delete from private.nl_challenges;
  delete from private.nl_outbox;
  delete from private.nl_prefs;
  delete from private.nl_subscribers;
  delete from private.nl_suppressions;
  delete from private.nl_settings;
  insert into private.nl_settings select * from settings0;
  update private.nl_settings set enroll_open = true;
end $$;
select pg_temp.reset_nl();

create function pg_temp.ctx(p_ctx text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', jsonb_build_object('role', p_ctx)::text, true);
  perform set_config('role', p_ctx, true);
end $$;
create function pg_temp.v(p_expr text) returns text language plpgsql as $$
declare r text; v_msg text;
begin
  perform pg_temp.ctx('service_role');
  execute 'select (' || p_expr || ')::text' into r;
  perform set_config('role', 'postgres', true);
  return coalesce(r, '<null>');
exception when others then
  get stacked diagnostics v_msg = message_text;
  perform set_config('role', 'postgres', true);
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '');
end $$;
create function pg_temp.q(p_expr text) returns text language sql as $$ select pg_temp.v(p_expr) $$;
create function pg_temp.jb(p_t text) returns jsonb language plpgsql as $$
begin return p_t::jsonb; exception when others then return null; end $$;
create function pg_temp.hq(p_t text) returns bytea language sql as $$ select extensions.digest(p_t, 'sha256') $$;
create function pg_temp.bh(p_t text) returns text language sql as $$
  select '''\x' || encode(extensions.digest(p_t, 'sha256'), 'hex') || '''::bytea' $$;
create function pg_temp.sec(p_n int) returns text language sql as $$ select 'nl-challenge-secret-' || p_n $$;
create function pg_temp.sub(p_email text, p_n int) returns text language sql as $$
  select pg_temp.v(format('public.svc_nl_subscribe(%L, %L::jsonb, %L, NULL::bytea, %s)',
                         p_email, '{}', 'sheet', pg_temp.bh(pg_temp.sec(p_n)))) $$;
create function pg_temp.conf(p_n int) returns text language sql as $$
  select pg_temp.v(format('public.svc_nl_confirm(%s)', pg_temp.bh(pg_temp.sec(p_n)))) $$;
create function pg_temp.rc(p_txt text) returns text language sql as $$
  select case when pg_temp.jb(p_txt) ->> 'ok' = 'true' then 'ok'
              else coalesce(pg_temp.jb(p_txt) ->> 'code', p_txt) end $$;
create function pg_temp.snap_sub() returns text language sql as $$
  select coalesce(md5(string_agg(s.email || '|' || s.status || '|' || s.token_version::text || '|' || coalesce(s.paused_until::text, ''), ',' order by s.email)), '-') from private.nl_subscribers s $$;
create function pg_temp.snap_consent() returns text language sql as $$
  select coalesce(md5(string_agg(c.email_hash::text || c.action, ',' order by c.at)), '-') from private.nl_consent_log c $$;

-- consumed + active -> already, no row changes, no consent row
set local nl.now = '2026-12-08 12:00:00+00';
select pg_temp.sub('ub6-act@example.test', 58001);
select pg_temp.conf(58001);
create temp table snap1 as select pg_temp.snap_sub() sub, pg_temp.snap_consent() consent;
create temp table r_act as select pg_temp.conf(58001) txt;
select is(pg_temp.rc((select txt from r_act)), 'ok', 'AC-UB6-01 consumed+active -> ok');
select is(pg_temp.jb((select txt from r_act)) ->> 'already', 'true', 'AC-UB6-01 consumed+active: already');
select is((select sub from snap1), pg_temp.snap_sub(), 'AC-UB6-01 consumed+active: no subscriber changes');
select is((select consent from snap1), pg_temp.snap_consent(), 'AC-UB6-01 consumed+active: no consent row');

-- consumed + paused (status active, paused_until set) -> already
select pg_temp.reset_nl();
set local nl.now = '2026-12-08 12:00:00+00';
select pg_temp.sub('ub6-pau@example.test', 58002);
select pg_temp.conf(58002);
select pg_temp.v(format('public.svc_nl_pause(%L::uuid, 1, %L::timestamptz, 4)',
                     (select public_id from private.nl_subscribers where email = 'ub6-pau@example.test'),
                     '2030-01-01 00:00:00+00'));
create temp table r_pau as select pg_temp.conf(58002) txt;
select is(pg_temp.rc((select txt from r_pau)), 'ok', 'AC-UB6-01 consumed+paused -> ok');
select is(pg_temp.jb((select txt from r_pau)) ->> 'already', 'true', 'AC-UB6-01 consumed+paused: already');

-- old consumed link after unsubscribe + re-opt confirm -> used
select pg_temp.reset_nl();
set local nl.now = '2026-12-08 12:00:00+00';
select pg_temp.sub('ub6-reopt@example.test', 58009);
select pg_temp.conf(58009);
select pg_temp.v(format('public.svc_nl_unsubscribe(%L::uuid, 1, NULL::timestamptz, false)',
                     (select public_id from private.nl_subscribers where email = 'ub6-reopt@example.test')));
set local nl.now = '2026-12-08 13:00:00+00';
select pg_temp.sub('ub6-reopt@example.test', 58010);
select pg_temp.conf(58010);
select is(pg_temp.rc(pg_temp.conf(58009)), 'used', 'AC-UB6-01 consumed before re-opt -> used');

-- consumed + active but suppressed tombstone -> used
select pg_temp.reset_nl();
set local nl.now = '2026-12-08 12:00:00+00';
select pg_temp.sub('ub6-tomb@example.test', 58011);
select pg_temp.conf(58011);
insert into private.nl_suppressions (email_hash, reason, at)
  select s.email_hash, 'manual', private.nl_now() from private.nl_subscribers s where s.email = 'ub6-tomb@example.test';
select is(pg_temp.rc(pg_temp.conf(58011)), 'used', 'AC-UB6-01 consumed+suppression row -> used');

-- consumed + unsubscribed -> used
select pg_temp.reset_nl();
set local nl.now = '2026-12-08 12:00:00+00';
select pg_temp.sub('ub6-un@example.test', 58003);
select pg_temp.conf(58003);
select pg_temp.v(format('public.svc_nl_unsubscribe(%L::uuid, 1, NULL::timestamptz, false)',
                     (select public_id from private.nl_subscribers where email = 'ub6-un@example.test')));
select is(pg_temp.rc(pg_temp.conf(58003)), 'used', 'AC-UB6-01 consumed+unsubscribed -> used');

-- consumed + pending impossible: force pending while consumed -> used
select pg_temp.reset_nl();
set local nl.now = '2026-12-08 12:00:00+00';
select pg_temp.sub('ub6-pend@example.test', 58004);
select pg_temp.conf(58004);
update private.nl_subscribers set status = 'pending', confirmed_at = null where email = 'ub6-pend@example.test';
select is(pg_temp.rc(pg_temp.conf(58004)), 'used', 'AC-UB6-01 consumed+pending (invalid) -> used');

-- superseded + active -> already
select pg_temp.reset_nl();
set local nl.now = '2026-12-08 10:00:00+00';
select pg_temp.sub('ub6-sup@example.test', 58005);
set local nl.now = '2026-12-08 10:11:00+00';
select pg_temp.sub('ub6-sup@example.test', 58006);
set local nl.now = '2026-12-08 10:10:00+00';
select pg_temp.conf(58005);
create temp table r_sup as select pg_temp.conf(58006) txt;
select is(pg_temp.rc((select txt from r_sup)), 'ok', 'AC-UB6-01 superseded+active -> ok');
select is(pg_temp.jb((select txt from r_sup)) ->> 'already', 'true', 'AC-UB6-01 superseded+active: already');

-- older than 30 days after expiry -> used
select pg_temp.reset_nl();
set local nl.now = '2026-12-01 10:00:00+00';
select pg_temp.sub('ub6-old@example.test', 58007);
set local nl.now = '2026-12-01 10:30:00+00';
select pg_temp.conf(58007);
set local nl.now = '2027-01-09 10:00:01+00';
select is(pg_temp.rc(pg_temp.conf(58007)), 'used', 'AC-UB6-01 after expires_at + 30 days -> used');

-- expired unconsumed -> expired
select pg_temp.reset_nl();
set local nl.now = '2026-12-01 10:00:00+00';
select pg_temp.sub('ub6-exp@example.test', 58008);
set local nl.now = '2026-12-08 10:00:00+00';
select is(pg_temp.rc(pg_temp.conf(58008)), 'expired', 'AC-UB6-01 expired unconsumed -> expired');

-- unknown -> unknown
select is(pg_temp.rc(pg_temp.conf(58999)), 'unknown', 'AC-UB6-01 unknown secret -> unknown');

select * from finish();
rollback;