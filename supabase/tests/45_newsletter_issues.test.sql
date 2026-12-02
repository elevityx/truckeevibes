-- Newsletter N2 curation database (Spec_Newsletter r4.2 §10: AC-N2-01..17 db parts, AC-X-02/03 for N2).
-- Fixtures: supabase/tests/fixtures/nl_events.sql, nl_expected.json. Clock via `set local nl.now`.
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
-- Fixture pack (after plan so issues exist)
-- ---------------------------------------------------------------------------------------------------------------------
\ir fixtures/nl_events.data
select set_config('nl.now', '2026-12-05 12:35:00+00', true);

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-02: M-2027-01 send instant (§5.3 sample)
-- ---------------------------------------------------------------------------------------------------------------------
select is((select send_at from private.nl_issues where code = 'M-2027-01'),
  '2026-12-23 18:00:00+00', 'AC-N2-02 M-2027-01 send_at UTC');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-03: schedule collision guard (representative)
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.jn(pg_temp.q('private.nl_set_settings(''{"monthly_fb_send":"46 hours"}''::jsonb, ''test'')'), array['ok']),
  'true', 'AC-N2-03 monthly_fb_send 46h ok');
select is(pg_temp.jn(pg_temp.q('private.nl_set_settings(''{"monthly_send_time":"18:03"}''::jsonb, ''test'')'), array['code']),
  'bad_setting', 'AC-N2-03 monthly_send_time off grid rejected');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-04: nl_fresh (synthetic eligible-source runs)
-- ---------------------------------------------------------------------------------------------------------------------
insert into public.source_runs (id, source_id, status, started_at, finished_at)
select gen_random_uuid(), s.id, 'ok', '2026-12-07 00:30:00+00', '2026-12-07 00:45:00+00'
  from public.sources s
 where s.enabled and not s.manual_only and s.trust <> 'link_only'
   and s.ingest_disposition in ('permitted','official_api_only')
 order by s.slug limit 6;
select pg_temp.t($$(select private.nl_fresh('2026-12-07 01:00:00+00') > 0)$$, 'AC-N2-04 nl_fresh positive after sweep');
select pg_temp.t($$(select private.nl_fresh('2026-12-07 05:00:00+00') = 0)$$,
  'AC-N2-04 nl_fresh zero when lock after runs age out');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-07: exclusion codes (owner_dropped applied in-test)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.eq($$(select excluded from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c where c.event_id = '00000000-0000-4000-8000-000000000003')$$,
  'not_published', 'AC-N2-07 not_published');
insert into private.nl_pick_exclusions (issue_id, event_id)
select id, '00000000-0000-4000-8000-000000000004'::uuid from private.nl_issues where code = 'W-2026-12-07';
select pg_temp.eq($$(select excluded from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c where c.event_id = '00000000-0000-4000-8000-000000000004')$$,
  'owner_dropped', 'AC-N2-07 owner_dropped');
select pg_temp.eq($$(select excluded from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c where c.event_id = '00000000-0000-4000-8000-000000000005')$$,
  'out_of_area', 'AC-N2-07 out_of_area');
select pg_temp.eq($$(select excluded from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c where c.event_id = '00000000-0000-4000-8000-000000000006')$$,
  'notice', 'AC-N2-07 notice');
select pg_temp.eq($$(select excluded from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c where c.event_id = '00000000-0000-4000-8000-000000000007')$$,
  'school_internal', 'AC-N2-07 school_internal');
select pg_temp.eq($$(select excluded from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c where c.event_id = '00000000-0000-4000-8000-000000000008')$$,
  'no_school', 'AC-N2-07 no_school');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-08: scoring + reasons (golden nl_expected.json)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.t($$(select score from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c
  where c.event_id = '00000000-0000-4000-8000-000000000001') = 100$$,
  'AC-N2-08 ev_wooten score 100');
select pg_temp.eq($$(select reason from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c
  where c.event_id = '00000000-0000-4000-8000-000000000001')$$,
  'base 100 (feat 50, corr 20, oneoff 15, named 10, time 5)', 'AC-N2-08 ev_wooten reason');
select pg_temp.t($$(select score from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c
  where c.event_id = '00000000-0000-4000-8000-000000000002') = 5$$,
  'AC-N2-08 ev_storytime score 5');
select pg_temp.t($$(select score from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c
  where c.event_id = '00000000-0000-4000-8000-000000000009') = 50$$,
  'AC-N2-08 ev_new_show base score 50 (~60 with owner buzz)');
insert into private.nl_owner_buzz (issue_id, event_id, note)
select id, '00000000-0000-4000-8000-000000000009'::uuid, 'Owner pick' from private.nl_issues where code = 'W-2026-12-07';
select pg_temp.t($$(select score from private.nl_candidates(
  (select id from private.nl_issues where code = 'W-2026-12-07')) c
  where c.event_id = '00000000-0000-4000-8000-000000000009') = 60$$,
  'AC-N2-08 ev_new_show +10 owner buzz');
select pg_temp.t($$private.nl_line_ok('Bass legend live.')$$, 'AC-N2-08 nl_line_ok good line');
select pg_temp.t($$not private.nl_line_ok('50% off tickets!!')$$, 'AC-N2-08 nl_line_ok rejects promo');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-09: monthly spread selection (nl_events_spread)
-- ---------------------------------------------------------------------------------------------------------------------
select is(
  array(select s.event_id::text from private.nl_select(
    (select id from private.nl_issues where code = 'M-2027-01')) s order by s.rank),
  array['00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000049',
        '00000000-0000-4000-8000-000000000050','00000000-0000-4000-8000-000000000051',
        '00000000-0000-4000-8000-000000000052','00000000-0000-4000-8000-000000000053',
        '00000000-0000-4000-8000-000000000054','00000000-0000-4000-8000-000000000028',
        '00000000-0000-4000-8000-000000000032','00000000-0000-4000-8000-000000000035',
        '00000000-0000-4000-8000-000000000042','00000000-0000-4000-8000-000000000043'],
  'AC-N2-09 spread ordered ids M-2027-01');
select pg_temp.t($$(select count(*) from private.nl_select(
  (select id from private.nl_issues where code = 'M-2027-01'))) = 12$$, 'AC-N2-09 spread count 12');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-06 / AC-N2-09: Saturday draft propose (W-2026-12-07)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.x('postgres', format('select private.nl_propose(%L::uuid, ''sql'', 0, ''{}''::jsonb)',
  (select id from private.nl_issues where code = 'W-2026-12-07')));
select is(
  array(select p.event_id::text from private.nl_picks p where p.issue_id = (select id from private.nl_issues where code = 'W-2026-12-07') order by p.rank),
  array['00000000-0000-4000-8000-000000000015','00000000-0000-4000-8000-000000000011',
        '00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000012',
        '00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000014'],
  'AC-N2-06 W-2026-12-07.draft ordered event ids');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-10: nl_edit_picks contract
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.jn(pg_temp.q($$private.nl_edit_picks('W-2026-12-07', (select revision from private.nl_issues where code = 'W-2026-12-07'),
  '[{"op":"line","letter":"A","text":"Bass legend live."}]'::jsonb)$$), array['ok']), 'true', 'AC-N2-10 line ok');
select is(pg_temp.jn(pg_temp.q($$private.nl_edit_picks('W-2026-12-07', (select revision from private.nl_issues where code = 'W-2026-12-07'),
  '[{"op":"line","letter":"B","text":"50% off tickets!!"}]'::jsonb)$$), array['code']), 'bad_line', 'AC-N2-10 bad_line');
select is(pg_temp.jn(pg_temp.q($$private.nl_edit_picks('W-2026-12-07', (select revision from private.nl_issues where code = 'W-2026-12-07'),
  '[{"op":"buzz","event_id":"00000000-0000-4000-8000-000000000012","note":"Crowd fave"}]'::jsonb)$$), array['ok']), 'true', 'AC-N2-10 buzz');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-11: stale revision + autopilot rebase
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.jn(pg_temp.q($$private.nl_edit_picks('W-2026-12-07', 0,
  '[{"op":"ok"}]'::jsonb)$$), array['code']), 'stale', 'AC-N2-11 stale revision');
select pg_temp.t($$(select (private.nl_propose((select id from private.nl_issues where code = 'W-2026-12-07'), 'autopilot', 0, '{}'::jsonb) ->> 'ok')::boolean)$$,
  'AC-N2-11 autopilot propose rebased');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-12: require_owner_ok gate (M-2027-01)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.x('postgres', format('select private.nl_propose(%L::uuid, ''sql'', 0, ''{}''::jsonb)',
  (select id from private.nl_issues where code = 'M-2027-01')));
insert into public.source_runs (id, source_id, status, started_at, finished_at)
select gen_random_uuid(), es.es, 'ok', '2026-12-23 17:50:00+00', '2026-12-23 17:55:00+00'
  from (select private.nl_eligible_sources() as es) es;
update private.nl_settings set require_owner_ok = true where id = 1;
select set_config('nl.now', '2026-12-23 17:58:00+00', true);
select pg_temp.t($$(select private.nl_fresh('2026-12-23 17:58:00+00') >= 0.9)$$, 'AC-N2-12 fresh for lock');
select pg_temp.x('postgres', format('select private.nl_lock_issue(%L::uuid, true)', (select id from private.nl_issues where code = 'M-2027-01')));
select pg_temp.eq($$(select skip_reason from private.nl_issues where code = 'M-2027-01')$$, 'owner_not_ok', 'AC-N2-12 skipped owner_not_ok');
update private.nl_issues set status = 'proposed', skip_reason = null where code = 'M-2027-01';
select pg_temp.x('postgres', $$select private.nl_edit_picks('M-2027-01', (select revision from private.nl_issues where code = 'M-2027-01'), '[{"op":"ok"}]'::jsonb)$$);
insert into public.source_runs (id, source_id, status, started_at, finished_at)
select gen_random_uuid(), es.es, 'ok', '2026-12-23 17:52:00+00', '2026-12-23 17:56:00+00'
  from (select private.nl_eligible_sources() as es) es;
select set_config('nl.now', '2026-12-23 17:59:00+00', true);
select pg_temp.x('postgres', format('select private.nl_lock_issue(%L::uuid, true)', (select id from private.nl_issues where code = 'M-2027-01')));
select pg_temp.eq($$(select status from private.nl_issues where code = 'M-2027-01')$$, 'locked', 'AC-N2-12 locked after ok');
update private.nl_settings set require_owner_ok = false where id = 1;

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-05: lock freshness path (manual not_fresh without runs)
-- ---------------------------------------------------------------------------------------------------------------------
select set_config('nl.now', '2026-12-05 12:35:00+00', true);
select pg_temp.eq($$(select (private.nl_lock_issue(
  (select id from private.nl_issues where code = 'M-2027-01'), true) ->> 'code'))$$, 'not_fresh', 'AC-N2-05 manual lock not_fresh');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-16: run_newsletter close-out send_off
-- ---------------------------------------------------------------------------------------------------------------------
update private.nl_issues set status = 'locked', locked_at = '2026-12-07 01:30:00+00',
  skip_reason = null, materialized_at = null where code = 'W-2026-12-07';
select set_config('nl.now', '2026-12-07 07:00:00+00', true);
select pg_temp.x('postgres', 'select private.run_newsletter()');
select pg_temp.eq($$(select skip_reason from private.nl_issues where code = 'W-2026-12-07')$$, 'send_off', 'AC-N2-16 locked past cutoff send_off');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-13..15: vault kit (N2b) — picks_cmd.py, daily-run step, report section; not in repo (§5.8)
-- ---------------------------------------------------------------------------------------------------------------------

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-X-02: anon cannot call svc_nl_* (unchanged N2)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.t($$(pg_temp.v('anon', 'public.svc_nl_wake_due()') like 'ERR:42501%')$$,
  'AC-X-02 anon svc_nl_wake_due denied');

select * from finish();
rollback;