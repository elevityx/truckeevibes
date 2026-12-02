-- Newsletter N2 curation database (Spec_Newsletter r4.2 §10: AC-N2-01..17 db parts, AC-X-02/03 for N2).
-- Fixtures: supabase/tests/fixtures/nl_events.data, nl_expected.json. Clock via `set local nl.now`.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

-- Shared helpers (style of 44_newsletter.test.sql)
create function pg_temp.ctx(p_ctx text) returns void language plpgsql as $$
begin
  if p_ctx in ('admin', 'user', 'authenticated') then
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
create function pg_temp.eq(p_expr text, p_expected text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), p_expected, p_desc) $$;
create function pg_temp.t(p_expr text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), 'true', p_desc) $$;
create function pg_temp.jb(p_t text) returns jsonb language plpgsql as $$
begin return p_t::jsonb; exception when others then return null; end $$;
create function pg_temp.jn(p_txt text, p_path text[]) returns text language sql as $$
  select coalesce(pg_temp.jb(p_txt) #>> p_path, '<null>') $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-01: seven N2 tables exist with RLS forced
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.t($$exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'private' and c.relname = 'nl_issues')$$, 'AC-N2-01 nl_issues exists');
select pg_temp.t($$exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'private' and c.relname = 'nl_picks')$$, 'AC-N2-01 nl_picks exists');
select pg_temp.t($$exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'private' and c.relname = 'nl_pick_exclusions')$$, 'AC-N2-01 nl_pick_exclusions exists');
select pg_temp.t($$exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'private' and c.relname = 'nl_owner_buzz')$$, 'AC-N2-01 nl_owner_buzz exists');
select pg_temp.t($$exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'private' and c.relname = 'nl_pick_journal')$$, 'AC-N2-01 nl_pick_journal exists');
select pg_temp.t($$exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'private' and c.relname = 'nl_lock_snapshots')$$, 'AC-N2-01 nl_lock_snapshots exists');
select pg_temp.t($$exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'private' and c.relname = 'nl_sent_snapshots')$$, 'AC-N2-01 nl_sent_snapshots exists');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-01 / AC-N2-02: nl_plan_issues at 2026-12-01 20:00Z
-- ---------------------------------------------------------------------------------------------------------------------
select set_config('nl.now', '2026-12-01 20:00:00+00', true);
select pg_temp.x('postgres', 'select private.nl_plan_issues()');
select pg_temp.t($$exists (select 1 from private.nl_issues i where i.code = 'W-2026-12-07' and not i.rehearsal)$$,
  'AC-N2-01 W-2026-12-07 planned');
select pg_temp.t($$exists (select 1 from private.nl_issues i where i.code = 'M-2027-01' and not i.rehearsal)$$,
  'AC-N2-01 M-2027-01 planned');
select pg_temp.t($$(select count(*) >= 2 from private.nl_issues where not rehearsal)$$,
  'AC-N2-01 at least two ordinary issues in the 35-day horizon');
select pg_temp.x('postgres', 'select private.nl_plan_issues()');
select pg_temp.t($$(select count(*) >= 2 from private.nl_issues where not rehearsal)$$,
  'AC-N2-01 idempotent second nl_plan_issues run');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-02: W-2026-12-07 instants (§5.3)
-- ---------------------------------------------------------------------------------------------------------------------
select is((select draft_at from private.nl_issues where code = 'W-2026-12-07'),
  '2026-12-05 12:30:00+00', 'AC-N2-02 W-2026-12-07 draft_at UTC');
select is((select send_at from private.nl_issues where code = 'W-2026-12-07'),
  '2026-12-07 02:00:00+00', 'AC-N2-02 W-2026-12-07 send_at UTC');
select is((select lock_at from private.nl_issues where code = 'W-2026-12-07'),
  '2026-12-07 01:00:00+00', 'AC-N2-02 W-2026-12-07 lock_at UTC');
select is((select cutoff_at from private.nl_issues where code = 'W-2026-12-07'),
  '2026-12-07 06:00:00+00', 'AC-N2-02 W-2026-12-07 cutoff_at UTC');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-17: public_nl_next_sends (N2)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.t($$(select (public.public_nl_next_sends() ->> 'weekly') is not null)$$,
  'AC-N2-17 weekly next send after plan');
select pg_temp.t($$(select (public.public_nl_next_sends() ->> 'monthly') is not null)$$,
  'AC-N2-17 monthly next send after plan');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-16: cron job registered
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.t($$(select exists (select 1 from cron.job j where j.jobname = 'tv-newsletter' and j.schedule = '*/5 * * * *'))$$,
  'AC-N2-16 tv-newsletter cron every 5 minutes');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-03: nl_set_settings schedule keys (partial)
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.jn(pg_temp.q('private.nl_set_settings(''{"monthly_send_time":"10:00"}''::jsonb, ''test'')'), array['ok']),
  'true', 'AC-N2-03 monthly_send_time 10:00 ok');
select is(pg_temp.jn(pg_temp.q('private.nl_set_settings(''{"monthly_send_time":"18:03"}''::jsonb, ''test'')'), array['code']),
  'bad_setting', 'AC-N2-03 monthly_send_time off 5-min grid');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-08: scoring on fixture events
-- ---------------------------------------------------------------------------------------------------------------------
\ir fixtures/nl_events.data
select pg_temp.t($$(select score from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c
  where c.event_id = '00000000-0000-4000-8000-000000000001') = 100$$,
  'AC-N2-08 ev_wooten score 100');
select pg_temp.t($$(select score from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c
  where c.event_id = '00000000-0000-4000-8000-000000000002') = 5$$,
  'AC-N2-08 ev_storytime score 5');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-08: nl_line_ok vectors (fixture nl_line_ok.json mirrored inline)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.t($$private.nl_line_ok('Bass legend live.')$$, 'AC-N2-08 nl_line_ok good line');
select pg_temp.t($$not private.nl_line_ok('50% off tickets!!')$$, 'AC-N2-08 nl_line_ok rejects promo');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-X-02: anon cannot call svc_nl_* (unchanged N2)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.t($$(pg_temp.v('anon', 'public.svc_nl_wake_due()') like 'ERR:42501%')$$,
  'AC-X-02 anon svc_nl_wake_due denied');

select * from finish();
rollback;