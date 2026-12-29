-- Newsletter N2 curation database (Spec_Newsletter r4.2 §5, §6.3, §9, §10 AC-N2-01..12/16/17, AC-X-02; Amendment N2a-1 §16.12).
-- Fixtures: supabase/tests/fixtures/nl_events.sql; goldens nl_expected.json and vectors nl_line_ok.json (read below; psql runs with
-- cwd = supabase/tests). Clock via `set local nl.now`. One timeline of issues; each section names the AC it proves.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

\set nl_expected `cat fixtures/nl_expected.json`
\set nl_line_ok `cat fixtures/nl_line_ok.json`
select set_config('nl.expected', :'nl_expected', true);
select set_config('nl.line_ok', :'nl_line_ok', true);

-- Shared helpers (style of 44_newsletter.test.sql)
create function pg_temp.ctx(p_ctx text) returns void language plpgsql as $$
begin
  if p_ctx in ('anon', 'service_role') then
    perform set_config('request.jwt.claims', jsonb_build_object('role', p_ctx)::text, true);
    perform set_config('role', p_ctx, true);
  end if;
end $$;
create function pg_temp.v(p_ctx text, p_expr text) returns text language plpgsql as $$
declare r text; v_msg text;
begin
  perform pg_temp.ctx(p_ctx);
  execute 'select (' || p_expr || ')::text' into r;
  perform set_config('role', 'postgres', true);
  return coalesce(r, '<null>');
exception when others then
  get stacked diagnostics v_msg = message_text;
  perform set_config('role', 'postgres', true);
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '');
end $$;
create function pg_temp.x(p_sql text) returns text language plpgsql as $$
declare v_msg text;
begin
  execute p_sql;
  return 'OK';
exception when others then
  get stacked diagnostics v_msg = message_text;
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '');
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
create function pg_temp.ev(n int) returns uuid language sql as $$
  select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.iid(p_code text) returns uuid language sql as $$
  select id from private.nl_issues where code = p_code $$;
create function pg_temp.clock(p_t text) returns void language sql as $$ select set_config('nl.now', p_t, true) $$;
create function pg_temp.exp(variadic p_path text[]) returns jsonb language sql as $$
  select current_setting('nl.expected')::jsonb #> p_path $$;
create function pg_temp.rev(p_code text) returns int language sql as $$
  select revision from private.nl_issues where code = p_code $$;
-- nl_edit_picks / nl_propose / nl_lock_issue results as jsonb text; an error becomes {"err": "<sqlstate>|<message>"}
create function pg_temp.qj(p_expr text) returns text language sql as $$
  select case when r like 'ERR:%' then jsonb_build_object('err', substr(r, 5))::text else r end from pg_temp.q(p_expr) r $$;
create function pg_temp.edit(p_code text, p_ops text, p_rev int default null) returns text language sql as $$
  select pg_temp.qj(format('private.nl_edit_picks(%L, %s, %L::jsonb)', p_code,
    coalesce(p_rev, (select revision from private.nl_issues where code = p_code)), p_ops)) $$;
create function pg_temp.propose(p_code text, p_by text, p_base int, p_lines text default '{}') returns text language sql as $$
  select pg_temp.qj(format('private.nl_propose(%L::uuid, %L, %s, %L::jsonb)', pg_temp.iid(p_code), p_by, p_base, p_lines)) $$;
create function pg_temp.lock(p_code text, p_manual boolean) returns text language sql as $$
  select pg_temp.qj(format('private.nl_lock_issue(%L::uuid, %L::boolean)', pg_temp.iid(p_code), p_manual)) $$;
-- full observable state of one issue (row, picks, exclusions, buzz, snapshots, journal count)
create function pg_temp.state(p_code text) returns text language sql as $$
  select md5(coalesce((select row_to_json(i)::text from private.nl_issues i where i.code = p_code), '-') || '|' ||
    coalesce((select string_agg(row_to_json(p)::text, '|' order by p.event_id) from private.nl_picks p where p.issue_id = pg_temp.iid(p_code)), '-') || '|' ||
    coalesce((select string_agg(row_to_json(x)::text, '|' order by x.event_id) from private.nl_pick_exclusions x where x.issue_id = pg_temp.iid(p_code)), '-') || '|' ||
    coalesce((select string_agg(row_to_json(b)::text, '|' order by b.event_id) from private.nl_owner_buzz b where b.issue_id = pg_temp.iid(p_code)), '-') || '|' ||
    coalesce((select row_to_json(s)::text from private.nl_lock_snapshots s where s.issue_id = pg_temp.iid(p_code)), '-') || '|' ||
    (select count(*)::text from private.nl_pick_journal j where j.issue_id = pg_temp.iid(p_code))) $$;
create function pg_temp.picks_by_rank(p_code text) returns jsonb language sql as $$
  select coalesce(jsonb_agg(to_jsonb(p.event_id::text) order by p.rank), '[]') from private.nl_picks p where p.issue_id = pg_temp.iid(p_code) $$;
create function pg_temp.select_ids(p_code text) returns jsonb language sql as $$
  select coalesce(jsonb_agg(to_jsonb(s.event_id::text) order by s.rank), '[]') from private.nl_select(pg_temp.iid(p_code)) s $$;
create function pg_temp.fresh(p_at timestamptz) returns void language sql as $$
  insert into public.source_runs (id, source_id, status, started_at, finished_at)
  select gen_random_uuid(), es, 'ok', p_at - interval '10 minutes', p_at from private.nl_eligible_sources() es $$;
create function pg_temp.defaults() returns void language sql as $$
  update private.nl_settings set weekly_send_time = '18:00', weekly_lock_lead = '1 hour', weekly_draft_lead = '37 hours 30 minutes',
    weekly_cutoff = '4 hours', weekly_fb_send = '13 hours', weekly_fb_lock_lead = '30 minutes', weekly_fb_cutoff = '4 hours',
    monthly_send_time = '18:00', monthly_draft_lead = '61 hours 30 minutes', monthly_lock_lead = '1 hour', monthly_cutoff = '5 hours',
    monthly_fb_send = '18 hours', monthly_fb_lock_lead = '30 minutes', monthly_fb_cutoff = '4 hours', min_spacing = '4 hours'
   where id = 1 $$;
create function pg_temp.replan(p_t text) returns void language plpgsql as $$
begin
  perform pg_temp.clock(p_t);
  delete from private.nl_issues;
  perform private.nl_plan_issues();
end $$;
create function pg_temp.sched() returns text language sql as $$
  select md5(row_to_json(s)::text) from private.nl_settings s where id = 1 $$;
create function pg_temp.issues_md5() returns text language sql as $$
  select md5(coalesce(string_agg(row_to_json(i)::text, '|' order by i.code), '-')) from private.nl_issues i $$;
create function pg_temp.insert_issue(p_code text, p_kind text, p_start date, p_end date, p_status text) returns uuid language sql as $$
  insert into private.nl_issues (kind, code, rehearsal, period_start, period_end, draft_at, lock_at, send_at, cutoff_at,
    fb_lock_at, fb_send_at, fb_cutoff_at, status)
  values (p_kind, p_code, p_code ~ '-R\d{1,2}$', p_start, p_end, p_start - 3, p_start - 2, p_start - 2 + interval '1 hour',
    p_start - 2 + interval '5 hours', p_start - 1, p_start - 1 + interval '1 hour', p_start - 1 + interval '5 hours', p_status)
  returning id $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Tables: seven N2 tables, RLS forced
-- ---------------------------------------------------------------------------------------------------------------------
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relname in ('nl_issues','nl_picks','nl_pick_exclusions','nl_owner_buzz','nl_pick_journal',
                                                          'nl_lock_snapshots','nl_sent_snapshots')
              and c.relrowsecurity and c.relforcerowsecurity), 7, 'N2 tables: seven, RLS enabled and forced');
select ok(jsonb_typeof(current_setting('nl.expected')::jsonb) = 'object', 'fixture nl_expected.json loaded');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-01: nl_plan_issues at 2026-12-01 20:00Z (default schedule)
-- ---------------------------------------------------------------------------------------------------------------------
-- The tv-newsletter cron (*/5) can plan wall-clock issues between db:reset and this file (#199), so the test owns its state,
-- rolled back with the file's transaction. The lock is the first one private.run_newsletter() takes: it waits for a tick in
-- progress and holds later ticks until the rollback.
lock table private.nl_issues in share row exclusive mode;
delete from private.nl_issues;
select pg_temp.defaults();
select pg_temp.clock('2026-12-01 20:00:00+00');
select is(pg_temp.x('select private.nl_plan_issues()'), 'OK', 'AC-N2-01 nl_plan_issues runs');
select is(array(select code from private.nl_issues order by code),
  array['M-2027-01','W-2026-12-07','W-2026-12-14','W-2026-12-21','W-2026-12-28','W-2027-01-04'],
  'AC-N2-01 exactly the issues of the 35-day horizon');
select is((select count(*)::int from private.nl_issues where rehearsal or status <> 'planned' or stage <> 'primary' or revision <> 0), 0,
  'AC-N2-01 all ordinary, planned, primary, revision 0');
create temp table t_plan1 as select pg_temp.issues_md5() as h;
select pg_temp.x('select private.nl_plan_issues()');
select is(pg_temp.issues_md5(), (select h from t_plan1), 'AC-N2-01 a second run creates and changes nothing');
-- §5.3 rows (UTC)
select is((select array[draft_at, lock_at, send_at, cutoff_at, fb_lock_at, fb_send_at, fb_cutoff_at]::text from private.nl_issues where code = 'W-2026-12-07'),
  array['2026-12-05 12:30:00+00','2026-12-07 01:00:00+00','2026-12-07 02:00:00+00','2026-12-07 06:00:00+00',
        '2026-12-07 14:30:00+00','2026-12-07 15:00:00+00','2026-12-07 19:00:00+00']::timestamptz[]::text, 'AC-N2-01 W-2026-12-07 instants');
select is((select period_start || '..' || period_end from private.nl_issues where code = 'W-2026-12-07'), '2026-12-07..2026-12-14', 'AC-N2-01 W-2026-12-07 period');
select is((select array[draft_at, lock_at, send_at, cutoff_at, fb_lock_at, fb_send_at, fb_cutoff_at]::text from private.nl_issues where code = 'M-2027-01'),
  array['2026-12-21 12:30:00+00','2026-12-24 01:00:00+00','2026-12-24 02:00:00+00','2026-12-24 07:00:00+00',
        '2026-12-24 19:30:00+00','2026-12-24 20:00:00+00','2026-12-25 00:00:00+00']::timestamptz[]::text, 'AC-N2-01 M-2027-01 instants');
select is((select period_start || '..' || period_end from private.nl_issues where code = 'M-2027-01'), '2027-01-01..2027-02-01', 'AC-N2-01 M-2027-01 period');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-17: public_nl_next_sends (N2): next ordinary weekly and monthly; rehearsal ignored; null when none
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.insert_issue('W-2026-12-07-R1', 'weekly', '2026-12-07', '2026-12-14', 'planned');
update private.nl_issues set send_at = '2026-12-02 02:00:00+00' where code = 'W-2026-12-07-R1';
select pg_temp.insert_issue('M-2027-01-R1', 'monthly', '2027-01-01', '2027-02-01', 'planned');
update private.nl_issues set send_at = '2026-12-02 03:00:00+00' where code = 'M-2027-01-R1';
select is(pg_temp.jn(pg_temp.q('public.public_nl_next_sends()'), array['weekly'])::timestamptz, '2026-12-07 02:00:00+00'::timestamptz,
  'AC-N2-17 weekly = W-2026-12-07 send (rehearsal with an earlier send ignored)');
select is(pg_temp.jn(pg_temp.q('public.public_nl_next_sends()'), array['monthly'])::timestamptz, '2026-12-24 02:00:00+00'::timestamptz,
  'AC-N2-17 monthly = M-2027-01 send (rehearsal ignored)');
select pg_temp.clock('2028-06-01 00:00:00+00');
select is(pg_temp.q('public.public_nl_next_sends()'), '{"weekly": null, "monthly": null}', 'AC-N2-17 nulls when nothing is ahead');
select pg_temp.clock('2026-12-01 20:00:00+00');
delete from private.nl_issues where rehearsal;

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-02: §5.3 rows across DST, year end and the leap month (UTC), each planned at its own clock
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.clock('2027-01-15 20:00:00+00'); select pg_temp.x('select private.nl_plan_issues()');
select pg_temp.clock('2027-03-01 20:00:00+00'); select pg_temp.x('select private.nl_plan_issues()');
select pg_temp.clock('2027-11-01 20:00:00+00'); select pg_temp.x('select private.nl_plan_issues()');
select pg_temp.clock('2027-12-01 20:00:00+00'); select pg_temp.x('select private.nl_plan_issues()');
select pg_temp.clock('2028-01-15 20:00:00+00'); select pg_temp.x('select private.nl_plan_issues()');
select is((select send_at from private.nl_issues where code = 'W-2027-03-15'), '2027-03-15 01:00:00+00', 'AC-N2-02 W-2027-03-15 send Sun 18:00 PDT');
select is((select fb_send_at from private.nl_issues where code = 'W-2027-03-15'), '2027-03-15 14:00:00+00', 'AC-N2-02 W-2027-03-15 fallback Mon 07:00 PDT');
select is((select send_at from private.nl_issues where code = 'W-2027-11-08'), '2027-11-08 02:00:00+00', 'AC-N2-02 W-2027-11-08 send Sun 18:00 PST');
select is((select fb_send_at from private.nl_issues where code = 'W-2027-11-08'), '2027-11-08 15:00:00+00', 'AC-N2-02 W-2027-11-08 fallback Mon 07:00 PST');
select is((select send_at || ' ' || period_start || '..' || period_end from private.nl_issues where code = 'W-2027-12-27'),
  '2027-12-27 02:00:00+00 2027-12-27..2028-01-03', 'AC-N2-02 W-2027-12-27 send and period');
select is((select send_at from private.nl_issues where code = 'M-2027-02'), '2027-01-21 02:00:00+00', 'AC-N2-02 M-2027-02 Wed 2027-01-20 18:00 PST');
select is((select send_at from private.nl_issues where code = 'M-2027-03'), '2027-02-18 02:00:00+00', 'AC-N2-02 M-2027-03 Wed 2027-02-17 18:00 PST');
select is((select send_at from private.nl_issues where code = 'M-2028-01'), '2027-12-23 02:00:00+00', 'AC-N2-02 M-2028-01 Wed 2027-12-22 18:00 PST');
select is((select send_at || ' ' || period_start || '..' || period_end from private.nl_issues where code = 'M-2028-02'),
  '2028-01-20 02:00:00+00 2028-02-01..2028-03-01', 'AC-N2-02 M-2028-02 send and leap-month period');
select is((select send_at from private.nl_issues where code = 'M-2028-03'), '2028-02-17 02:00:00+00', 'AC-N2-02 M-2028-03 Wed 2028-02-16 18:00 PST');
select pg_temp.replan('2026-12-01 20:00:00+00');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-03: schedule settings (bounds, cross-kind collisions only, transition union a–c)
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.jn(pg_temp.q($$private.nl_set_settings('{"monthly_send_time":"10:00"}'::jsonb, 'test')$$), array['ok']), 'true',
  'AC-N2-03 monthly_send_time 10:00 ok');
select is((select send_at from private.nl_issues where code = 'M-2027-01'), '2026-12-23 18:00:00+00', 'AC-N2-03 planned monthly regenerated at 10:00 PST');
select pg_temp.defaults(); select pg_temp.replan('2026-12-01 20:00:00+00');
create temp table t_s0 as select pg_temp.sched() s, pg_temp.issues_md5() i;
select is(pg_temp.jn(pg_temp.q($$private.nl_set_settings('{"weekly_fb_send":"48 hours","weekly_fb_cutoff":"12 hours","monthly_send_time":"09:55"}'::jsonb, 'test')$$), array['code']),
  'collision', 'AC-N2-03 weekly fallback Tue 18:00–Wed 06:00 vs monthly Wed 09:55 (gap 3 h 55) → collision');
select is(pg_temp.sched() || pg_temp.issues_md5(), (select s || i from t_s0), 'AC-N2-03 refused change changes nothing');
-- bounds (§5.1): every refusal is bad_setting and changes nothing
select is(pg_temp.jn(pg_temp.q(format('private.nl_set_settings(%L::jsonb, ''test'')', b)), array['code']), 'bad_setting', 'AC-N2-03 bounds ' || b)
  from unnest(array['{"weekly_cutoff":"13 hours"}', '{"monthly_send_time":"18:03"}', '{"weekly_send_time":"18:00:01"}',
                    '{"weekly_fb_lock_lead":"-1 hours"}', '{"monthly_fb_lock_lead":"73 hours"}', '{"weekly_fb_cutoff":"0 hours"}',
                    '{"monthly_fb_cutoff":"13 hours"}', '{"min_spacing":"30 minutes"}', '{"min_spacing":"25 hours"}',
                    '{"weekly_lock_lead":"40 hours"}', '{"weekly_fb_send":"49 hours"}', '{"weekly_send_time":"banana"}',
                    '{"monthly_cutoff":"soon"}',
                    -- N2a-2 item 4: a fallback send falls after its primary cutoff; the fallback lock never precedes the draft
                    '{"weekly_fb_send":"4 hours"}', '{"weekly_fb_send":"3 hours"}', '{"monthly_fb_send":"5 hours"}',
                    '{"monthly_cutoff":"12 hours","monthly_fb_send":"12 hours"}',
                    '{"weekly_fb_lock_lead":"72 hours"}', '{"monthly_fb_lock_lead":"72 hours","monthly_fb_send":"10 hours"}']) b;
select is(pg_temp.sched() || pg_temp.issues_md5(), (select s || i from t_s0), 'AC-N2-03 bad settings change nothing');
-- same-kind windows are never compared (weekly fallback 1 h after the weekly cutoff, closer than min_spacing, is fine)
select is(pg_temp.jn(pg_temp.q($$private.nl_set_settings('{"weekly_fb_send":"5 hours"}'::jsonb, 'test')$$), array['ok']), 'true',
  'AC-N2-03 weekly fallback 1 h after the weekly cutoff (same kind) → ok');
select pg_temp.defaults(); select pg_temp.replan('2026-12-01 20:00:00+00');
select is(pg_temp.jn(pg_temp.q($$private.nl_set_settings('{"weekly_fb_lock_lead":"50 hours 30 minutes"}'::jsonb, 'test')$$), array['ok']), 'true',
  'N2a-2 weekly fallback lock exactly at the draft instant (13 h + 37 h 30 − 50 h 30 = 0) → ok');
select pg_temp.defaults(); select pg_temp.replan('2026-12-01 20:00:00+00');
select is(pg_temp.jn(pg_temp.q($$private.nl_set_settings('{"monthly_fb_send":"46 hours"}'::jsonb, 'test')$$), array['ok']), 'true',
  'AC-N2-03 monthly_fb_send 46 h (Fri 16:00–20:00) → ok');
select pg_temp.defaults(); select pg_temp.replan('2026-12-01 20:00:00+00');
-- proposed issue keeps its instants; planned ones are regenerated
update private.nl_issues set status = 'proposed' where code = 'W-2026-12-07';
create temp table t_s1 as select (select row_to_json(i)::text from private.nl_issues i where code = 'W-2026-12-07') w07,
  pg_temp.iid('W-2026-12-14') w14;
select is(pg_temp.jn(pg_temp.q($$private.nl_set_settings('{"weekly_send_time":"10:00"}'::jsonb, 'test')$$), array['ok']), 'true',
  'AC-N2-03 weekly_send_time 10:00 with a proposed weekly retained → ok (same-kind stage windows not compared)');
select is((select row_to_json(i)::text from private.nl_issues i where code = 'W-2026-12-07'), (select w07 from t_s1),
  'AC-N2-03 the proposed issue keeps its instants');
select is((select send_at from private.nl_issues where code = 'W-2026-12-14'), '2026-12-13 18:00:00+00', 'AC-N2-03 planned weekly regenerated at 10:00 PST');
select isnt(pg_temp.iid('W-2026-12-14'), (select w14 from t_s1), 'AC-N2-03 planned weekly row replaced');
-- transition (r4 recheck F4): a retained fallback window blocks a regenerated monthly
select pg_temp.defaults(); select pg_temp.replan('2026-12-01 20:00:00+00');
select is(pg_temp.jn(pg_temp.q($$private.nl_set_settings('{"weekly_fb_send":"48 hours","weekly_fb_cutoff":"12 hours","monthly_send_time":"10:00"}'::jsonb, 'test')$$), array['ok']),
  'true', 'AC-N2-03 weekly fallback Tue 18:00–Wed 06:00, monthly Wed 10:00 (gap exactly 4 h) → ok');
update private.nl_issues set stage = 'fallback', status = 'proposed' where code = 'W-2026-12-21';
select is((select fb_send_at || ' ' || fb_cutoff_at from private.nl_issues where code = 'W-2026-12-21'),
  '2026-12-23 02:00:00+00 2026-12-23 14:00:00+00', 'AC-N2-03 retained fallback window Tue 18:00 – Wed 06:00 PST');
create temp table t_s2 as select pg_temp.sched() s, pg_temp.issues_md5() i;
select is(pg_temp.jn(pg_temp.q($$private.nl_set_settings('{"weekly_fb_send":"13 hours","weekly_fb_cutoff":"4 hours","monthly_send_time":"06:00"}'::jsonb, 'test')$$), array['code']),
  'collision', 'AC-N2-03 default weekly fallback + monthly 06:00 → collision with the retained fallback window');
select is(pg_temp.sched() || pg_temp.issues_md5(), (select s || i from t_s2), 'AC-N2-03 refused transition changes nothing');
-- (b) the same change once that weekly is sent and its window ended exactly min_spacing earlier
update private.nl_issues set status = 'sent' where code = 'W-2026-12-21';
select pg_temp.clock('2026-12-23 18:00:00+00');
select is(pg_temp.jn(pg_temp.q($$private.nl_set_settings('{"weekly_fb_send":"13 hours","weekly_fb_cutoff":"4 hours","monthly_send_time":"06:00"}'::jsonb, 'test')$$), array['ok']),
  'true', 'AC-N2-03 same change after the weekly is sent and its window ended 4 h earlier → ok');
-- a skipped issue whose window never started does not block (thin skip before the send)
select pg_temp.defaults(); select pg_temp.replan('2026-12-01 20:00:00+00');
select pg_temp.x($$select private.nl_set_settings('{"weekly_fb_send":"48 hours","weekly_fb_cutoff":"12 hours","monthly_send_time":"10:00"}'::jsonb, 'test')$$);
update private.nl_issues set status = 'skipped', skip_reason = 'thin' where code = 'W-2026-12-21';
select is(pg_temp.jn(pg_temp.q($$private.nl_set_settings('{"weekly_fb_send":"13 hours","weekly_fb_cutoff":"4 hours","monthly_send_time":"06:00"}'::jsonb, 'test')$$), array['ok']),
  'true', 'AC-N2-03 a skip before its window does not block the change');
-- retained windows are compared with each other (astra P1-5)
select pg_temp.defaults(); select pg_temp.replan('2026-12-01 20:00:00+00');
select pg_temp.x($$select private.nl_set_settings('{"weekly_fb_send":"48 hours","weekly_fb_cutoff":"12 hours","monthly_send_time":"10:00"}'::jsonb, 'test')$$);
update private.nl_issues set stage = 'fallback', status = 'proposed' where code = 'W-2026-12-21';
update private.nl_issues set status = 'proposed' where code = 'M-2027-01';
create temp table t_s3 as select pg_temp.sched() s, pg_temp.issues_md5() i;
select is(pg_temp.jn(pg_temp.q($$private.nl_set_settings('{"weekly_fb_send":"13 hours","weekly_fb_cutoff":"4 hours","monthly_send_time":"18:00","min_spacing":"6 hours"}'::jsonb, 'test')$$), array['code']),
  'collision', 'AC-N2-03 two retained windows 4 h apart refuse min_spacing 6 h');
select is(pg_temp.sched() || pg_temp.issues_md5(), (select s || i from t_s3), 'AC-N2-03 refused retained/retained change changes nothing');
select pg_temp.defaults(); select pg_temp.replan('2026-12-01 20:00:00+00');
create function pg_temp.elapsed(p_sql text) returns interval language plpgsql as $$
declare t0 timestamptz := clock_timestamp();
begin
  execute p_sql;
  return clock_timestamp() - t0;
end $$;
select cmp_ok(pg_temp.elapsed($$select private.nl_schedule_ok('{}'::jsonb)$$), '<', interval '2 seconds',
  'AC-N2-03 nl_schedule_ok on the default schedule under 2 s (review: 945 ms)');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-04: nl_fresh grid (10 eligible sources: 6 h ×4, 24 h ×4, 168 h ×2; L = 2026-12-07 01:00Z)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.clock('2026-12-07 01:00:00+00');
alter table public.sources disable trigger user;
create temp table t_src as
  select s.id, row_number() over (order by s.slug) as n from public.sources s where s.id in (select private.nl_eligible_sources());
update public.sources s set cadence = case when t.n <= 4 then '6h' when t.n <= 8 then '24h' else '168h' end from t_src t where t.id = s.id and t.n <= 10;
update public.sources s set manual_only = true from t_src t where t.id = s.id and t.n > 10;
-- five ineligible kinds, each with good runs, never in the denominator
update public.sources s set manual_only = false, trust = 'link_only' from t_src t where t.id = s.id and t.n = 12;
update public.sources s set manual_only = false, enabled = false from t_src t where t.id = s.id and t.n = 13;
update public.sources s set manual_only = false, enabled = false, opt_out = true from t_src t where t.id = s.id and t.n = 14;
update public.sources s set manual_only = false, terms_recheck_at = '2020-01-01' from t_src t where t.id = s.id and t.n = 15;
alter table public.sources enable trigger user;
select is((select count(*)::int from private.nl_eligible_sources()), 10, 'AC-N2-04 ten eligible sources');
create function pg_temp.runs(p_spec text) returns void language plpgsql as $$
-- p_spec: default finish offset for every test source; overrides applied by the caller afterwards
begin
  delete from public.source_runs where source_id in (select id from t_src);
  insert into public.source_runs (id, source_id, status, started_at, finished_at)
  select gen_random_uuid(), t.id, 'ok', '2026-12-07 01:00:00+00'::timestamptz + p_spec::interval - interval '5 minutes',
         '2026-12-07 01:00:00+00'::timestamptz + p_spec::interval
    from t_src t where t.n <= 15;
end $$;
create function pg_temp.only_run(p_n int, p_at text, p_status text default 'ok') returns void language sql as $$
  delete from public.source_runs where source_id = (select id from t_src where n = p_n);
  insert into public.source_runs (id, source_id, status, started_at, finished_at)
  select gen_random_uuid(), id, p_status, p_at::timestamptz - interval '5 minutes', p_at::timestamptz from t_src where n = p_n $$;
create function pg_temp.add_run(p_n int, p_at text, p_status text default 'ok') returns void language sql as $$
  insert into public.source_runs (id, source_id, status, started_at, finished_at)
  select gen_random_uuid(), id, p_status, p_at::timestamptz - interval '5 minutes', p_at::timestamptz from t_src where n = p_n $$;
select pg_temp.runs('-30 minutes');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04 all within cadence + 1 h and swept → 1.000');
select pg_temp.only_run(5, '2026-12-05 23:59:59+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.900, 'AC-N2-04 one 24 h source at L − 25 h − 1 s → 0.900');
select ok(coalesce(private.nl_fresh('2026-12-07 01:00:00+00'), 0) >= 0.900, 'AC-N2-04 0.900 is fresh');
select pg_temp.only_run(6, '2026-12-05 23:59:59+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.800, 'AC-N2-04 two stale 24 h sources → 0.800');
select pg_temp.runs('-30 minutes');
select pg_temp.only_run(5, '2026-12-06 00:00:01+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04 24 h source at L − 25 h + 1 s counts');
select pg_temp.only_run(5, '2026-12-06 00:00:00+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.900, 'AC-N2-04 24 h source at exactly L − 25 h is stale (open bound)');
select pg_temp.runs('-5 hours');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.000, 'AC-N2-04 no run in (L − 4 h, L] → 0');
select pg_temp.runs('-4 hours');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.000, 'AC-N2-04 runs at exactly L − 4 h do not sweep');
select pg_temp.add_run(1, '2026-12-06 21:00:01+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04 one run at L − 4 h + 1 s sweeps');
select pg_temp.runs('-30 minutes');
select pg_temp.add_run(i, '2026-12-07 01:00:01+00') from generate_series(1, 10) i;
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04 runs at L + 1 s are ignored and never hide the earlier good run');
select pg_temp.only_run(7, '2026-12-05 23:00:00+00');
select pg_temp.add_run(7, '2026-12-07 01:00:01+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.900, 'AC-N2-04 a source whose only fresh run is at L + 1 s is stale');
select pg_temp.runs('-5 hours');
select pg_temp.add_run(1, '2026-12-07 00:30:00+00', 'http_error');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.000, 'AC-N2-04 a failed run does not sweep');
select pg_temp.runs('-30 minutes');
select pg_temp.only_run(5, '2026-12-05 12:00:00+00');
select pg_temp.add_run(5, '2026-12-07 00:50:00+00', st) from unnest(array['http_error','parse_error','anomaly','skipped','robots_blocked']) st;
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.900, 'AC-N2-04 http_error/parse_error/anomaly/skipped/robots_blocked do not count');
select pg_temp.runs('-30 minutes');
select pg_temp.only_run(9, '2026-11-30 00:30:00+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04 168 h source at L − 168 h 30 min counts');
select pg_temp.only_run(9, '2026-11-29 23:59:59+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.900, 'AC-N2-04 168 h source at L − 169 h − 1 s is stale');
-- AC-N2-04b (Amendment N2-F1): a 'partial' read that read something counts; dormant sources leave the denominator (floor 80 % live)
select pg_temp.runs('-30 minutes');
select pg_temp.only_run(5, '2026-12-05 12:00:00+00');
select pg_temp.add_run(5, '2026-12-07 00:50:00+00', 'partial');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.900, 'AC-N2-04b an empty partial run (no coverage, no valid item) does not count');
update public.source_runs set items_found = 3, items_invalid = 1, items_suppressed = 1
 where source_id = (select id from t_src where n = 5) and status = 'partial';
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04b a partial run with a valid item inside cadence + 1 h counts as fresh');
update public.source_runs set items_found = 2, calendar_coverage = 'empty'::daterange where source_id = (select id from t_src where n = 5) and status = 'partial';
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.900, 'AC-N2-04b a partial run whose items were all invalid or suppressed (coverage empty) does not count');
update public.source_runs set items_found = 0, calendar_coverage = daterange('2026-12-07', '2026-12-14')
 where source_id = (select id from t_src where n = 5) and status = 'partial';
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04b a partial run with non-empty coverage counts');
select pg_temp.runs('-5 hours');
select pg_temp.add_run(1, '2026-12-07 00:30:00+00', 'partial');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.000, 'AC-N2-04b an empty partial run does not sweep');
update public.source_runs set items_found = 1 where source_id = (select id from t_src where n = 1) and status = 'partial';
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04b a partial run with a valid item sweeps');
select pg_temp.runs('-30 minutes');
select pg_temp.only_run(5, '2026-11-30 01:00:01+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.900, 'AC-N2-04b 24 h source last ok at L − 7 d + 1 s: live and stale → 0.900');
select pg_temp.only_run(5, '2026-11-30 01:00:00+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04b 24 h source last ok at exactly L − 7 d is dormant → out of the denominator');
select pg_temp.add_run(5, '2026-12-07 00:40:00+00', st) from unnest(array['http_error','parse_error','anomaly','skipped','robots_blocked']) st;
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04b recent failed runs do not make a dormant source live');
delete from public.source_runs where source_id = (select id from t_src where n = 5);
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04b a source with no successful run at all is dormant');
select pg_temp.runs('-30 minutes');
select pg_temp.only_run(9, '2026-11-16 01:00:01+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.900, 'AC-N2-04b 168 h source at L − 21 d + 1 s: live (window 3 × cadence) and stale');
select pg_temp.only_run(9, '2026-11-16 01:00:00+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04b 168 h source at exactly L − 21 d is dormant');
select pg_temp.runs('-30 minutes');
select pg_temp.only_run(i, '2026-11-20 00:00:00+00') from generate_series(5, 6) i;
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 1.000, 'AC-N2-04b two dormant of ten (8 live = exactly 80 %) → 8/8');
select pg_temp.only_run(7, '2026-11-20 00:00:00+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.700, 'AC-N2-04b three dormant of ten (7 live < 80 %) → floor: nothing excluded, 7/10');
select pg_temp.runs('-30 minutes');
select pg_temp.only_run(i, '2026-11-20 00:00:00+00') from generate_series(5, 6) i;
select pg_temp.only_run(7, '2026-12-05 12:00:00+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.875, 'AC-N2-04b two dormant + one stale live → 7/8 = 0.875, not fresh');
select pg_temp.runs('-8 days');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.000, 'AC-N2-04b every success at L − 8 d (ingest down a week) → no sweep → 0');
select pg_temp.runs('-22 days');
select pg_temp.only_run(1, '2026-12-07 00:30:00+00');
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$)::numeric, 0.100, 'AC-N2-04b nine dormant + one source still sweeping → floor: 1/10');
alter table public.sources disable trigger user;
update public.sources s set manual_only = true from t_src t where t.id = s.id and t.n <= 10;
select is(pg_temp.q($$private.nl_fresh('2026-12-07 01:00:00+00')$$), '<null>', 'AC-N2-04 zero eligible sources → null');
update public.sources s set manual_only = false from t_src t where t.id = s.id and t.n <= 10;
alter table public.sources enable trigger user;
delete from public.source_runs where source_id in (select id from t_src);

-- ---------------------------------------------------------------------------------------------------------------------
-- Fixture pack; AC-N2-07 exclusions; AC-N2-08 scoring, reasons, ties; nl_line_ok vectors
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.replan('2026-12-01 20:00:00+00');
\ir fixtures/nl_events.data
select pg_temp.clock('2026-12-05 12:35:00+00');
insert into private.nl_pick_exclusions (issue_id, event_id, at) values (pg_temp.iid('W-2026-12-07'), pg_temp.ev(4), '2026-12-05 12:00:00+00');
insert into private.nl_owner_buzz (issue_id, event_id, note, at) values (pg_temp.iid('W-2026-12-07'), pg_temp.ev(9), 'Owner pick', '2026-12-05 12:00:00+00');
select is(pg_temp.q($$(select excluded from private.nl_candidates(pg_temp.iid('W-2026-12-07')) c where c.event_id = pg_temp.ev($$ || n || $$))$$), code,
  'AC-N2-07 ' || code)
  from (values (3, 'not_published'), (4, 'owner_dropped'), (5, 'out_of_area'), (6, 'notice'), (7, 'school_internal'), (8, 'no_school')) v(n, code);
select is(pg_temp.q($$(select jsonb_object_agg(c.event_id::text, jsonb_build_object('score', c.score, 'excluded', c.excluded, 'reason', c.reason))
                        from private.nl_candidates(pg_temp.iid('W-2026-12-07')) c)$$)::jsonb, pg_temp.exp('reasons'),
  'AC-N2-08 every W-2026-12-07 candidate: score, exclusion and reason equal expected.reasons');
select is((select reason from private.nl_candidates(pg_temp.iid('W-2026-12-07')) c where c.event_id = pg_temp.ev(1)),
  'base 100 (feat 50, corr 20, oneoff 15, named 10, time 5)', 'AC-N2-08 ev_wooten base 100');
select is((select score from private.nl_candidates(pg_temp.iid('W-2026-12-07')) c where c.event_id = pg_temp.ev(2)), 5, 'AC-N2-08 ev_storytime 5');
select is((select buzz || '|' || reason from private.nl_candidates(pg_temp.iid('W-2026-12-07')) c where c.event_id = pg_temp.ev(9)),
  '10|base 50 (corr 20, oneoff 15, named 10, time 5) + owner buzz 10', 'AC-N2-08 owner buzz for this issue → buzz 10 and reason suffix');
select pg_temp.insert_issue('W-2026-12-07-R1', 'weekly', '2026-12-07', '2026-12-14', 'planned');
update private.nl_issues set draft_at = '2026-12-05 00:00:00+00', lock_at = '2026-12-05 01:00:00+00' where code = 'W-2026-12-07-R1';
select is((select buzz || '|' || score || '|' || reason from private.nl_candidates(pg_temp.iid('W-2026-12-07-R1')) c where c.event_id = pg_temp.ev(9)),
  '0|50|base 50 (corr 20, oneoff 15, named 10, time 5)', 'AC-N2-08 the same event in another issue → buzz 0');
select is(pg_temp.select_ids('W-2026-12-14'), pg_temp.exp('W-2026-12-14', 'select'),
  'AC-N2-08/09 W-2026-12-14 selection equals expected (018 before 019: equal score and start, lower id first)');
select is((select s.rank from private.nl_select(pg_temp.iid('W-2026-12-14')) s where s.event_id = pg_temp.ev(18)) + 1,
  (select s.rank from private.nl_select(pg_temp.iid('W-2026-12-14')) s where s.event_id = pg_temp.ev(19)), 'AC-N2-08 tie broken by event_id');
select is((select count(*)::int from jsonb_array_elements_text(current_setting('nl.line_ok')::jsonb -> 'ok') x where private.nl_line_ok(x)),
  jsonb_array_length(current_setting('nl.line_ok')::jsonb -> 'ok'), 'nl_line_ok: every shared "ok" vector passes');
select is((select count(*)::int from jsonb_array_elements_text(current_setting('nl.line_ok')::jsonb -> 'bad') x where private.nl_line_ok(x)),
  0, 'nl_line_ok: every shared "bad" vector fails');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-06 (Saturday draft) + run_newsletter isolation: a failing issue raises a code-only alert, the others proceed
-- ---------------------------------------------------------------------------------------------------------------------
update private.nl_issues set draft_at = '2026-12-05 12:00:00+00' where code = 'W-2026-12-14';
create function pg_temp.boom() returns trigger language plpgsql as $$
begin
  if new.event_id = '00000000-0000-4000-8000-000000000018' then raise exception 'boom_fixture'; end if;
  return new;
end $$;
create trigger t_boom before insert on private.nl_picks for each row execute function pg_temp.boom();
select is(pg_temp.x('select private.run_newsletter()'), 'OK', 'run_newsletter does not raise when one issue fails');
drop trigger t_boom on private.nl_picks;
select is((select count(*)::int from private.nl_alerts where dedupe_key = 'issue_error:w-2026-12-14'), 1,
  'run_newsletter: the failing issue raises alert issue_error:w-2026-12-14');
select is((select status || '|' || revision from private.nl_issues where code = 'W-2026-12-14'), 'planned|0', 'run_newsletter: the failing issue is unchanged');
update private.nl_issues set draft_at = '2026-12-12 12:30:00+00' where code = 'W-2026-12-14';
select is((select status || '|' || revision from private.nl_issues where code = 'W-2026-12-07'), 'proposed|1', 'AC-N2-06 Saturday draft proposed at revision 1');
select is((select jsonb_agg(jsonb_build_object('event_id', p.event_id, 'letter', p.letter, 'rank', p.rank, 'score', p.score, 'line', p.line,
                                               'reason', p.reason) order by p.rank)
             from private.nl_picks p where p.issue_id = pg_temp.iid('W-2026-12-07')),
  pg_temp.exp('W-2026-12-07', 'draft'), 'AC-N2-06 draft equals expected.W-2026-12-07.draft (ids, ranks, letters, scores, lines, reasons)');
select is((select count(*)::int from private.nl_picks where issue_id = pg_temp.iid('W-2026-12-07') and (chosen_by, line_by, content_class, headline) = ('sql','sql','editorial',false)),
  7, 'AC-N2-06 draft rows: chosen and lined by sql, editorial, no headline (target 7 reached)');
select is((select string_agg(at::text, ',') from private.nl_pick_journal where issue_id = pg_temp.iid('W-2026-12-07') and op = 'propose'), '2026-12-05 12:35:00+00',
  'journal timestamps use nl_now()');
select is((select status || '|' || revision from private.nl_issues where code = 'W-2026-12-07-R1'), 'planned|0', 'AC-N2-16 rehearsal never drafted by run_newsletter');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-09 owner override, AC-N2-10 edit matrix, AC-N2-11 rebase, P0 swap → propose → lock (W-2026-12-14)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.clock('2026-12-05 13:00:00+00');
insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, score, reason)
select pg_temp.iid('W-2026-12-14'), pg_temp.ev(n), chr(64 + n - 69), n - 69, 'Owner line for jazz.', 'owner', 'editorial', 'owner', 20, 'base 20'
  from generate_series(70, 72) n;
select is(pg_temp.select_ids('W-2026-12-14'), pg_temp.exp('W-2026-12-14', 'owner_nightlife'),
  'AC-N2-09 three owner picks in one category stay; no automatic pick is added to that category');
select ok(not exists (select 1 from private.nl_select(pg_temp.iid('W-2026-12-14')) s where s.event_id = pg_temp.ev(73)),
  'AC-N2-09 owner picks count toward the category cap (score-70 nightlife event not added)');
delete from private.nl_picks where issue_id = pg_temp.iid('W-2026-12-14');
select is(pg_temp.jn(pg_temp.propose('W-2026-12-14', 'owner', 0), array['code']), 'bad_by', 'nl_propose validates p_by');
select is(pg_temp.jn(pg_temp.propose('W-2026-12-14', 'sql', 0), array['revision']), '1', 'W-2026-12-14 proposed at revision 1');
select is((select string_agg(p.letter || right(p.event_id::text, 2), ',' order by p.letter) from private.nl_picks p where p.issue_id = pg_temp.iid('W-2026-12-14')),
  'A18,B19,C70,D73,E74', 'letters by (start_day, starts_at, event_id)');
select is((select string_agg(right(p.event_id::text, 2), ',' order by p.rank) from private.nl_picks p where p.issue_id = pg_temp.iid('W-2026-12-14')),
  '73,18,19,70,74', 'rank = position in sort-key order (score desc, starts_at, event_id)');
create temp table t_m as select pg_temp.state('W-2026-12-14') h;
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14', '[{"op":"ok"}]', 0), array['code']), 'stale', 'AC-N2-10 stale revision → stale');
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14', '[{"op":"ok"}]', 0), array['revision']), '1', 'AC-N2-10 stale carries the current revision');
select is(jsonb_array_length(pg_temp.jb(pg_temp.edit('W-2026-12-14', '[{"op":"ok"}]', 0)) -> 'picks'), 5, 'AC-N2-10 stale carries the current list');
select is(pg_temp.edit('W-2026-12-14', '[{"op":"drop","letter":"C"},{"op":"line","letter":"B","text":"50% off tickets!!"}]')::jsonb,
  '{"ok":false,"code":"bad_line","op":2}'::jsonb, 'AC-N2-10 one bad op → refusal names the op');
select is(pg_temp.state('W-2026-12-14'), (select h from t_m), 'AC-N2-10 an ops array with one bad op applies nothing');
select is(pg_temp.edit('W-2026-12-14', '[{"op":"drop","letter":"A"},{"op":"lock"}]')::jsonb, '{"ok":false,"code":"not_fresh","op":2}'::jsonb,
  'AC-N2-10 lock when not fresh → not_fresh');
select is(pg_temp.state('W-2026-12-14'), (select h from t_m), 'AC-N2-10 not_fresh lock after a drop applies nothing');
update public.events set status = 'hidden' where id = pg_temp.ev(71);
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14', format('[{"op":"add","event_id":"%s"}]', e)), array['code']), 'bad_event', 'AC-N2-10 add ' || d || ' → bad_event')
  from (values (pg_temp.ev(71)::text, 'unpublished'), (pg_temp.ev(21)::text, 'out of window'), (pg_temp.ev(18)::text, 'already picked'),
               ('not-a-uuid', 'malformed id'), (pg_temp.ev(999)::text, 'unknown')) v(e, d);
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14', format('[{"op":"buzz","event_id":"%s","note":"Crowd fave"}]', e)), array['code']), 'bad_event',
  'AC-N2-10 buzz on an ' || d || ' event → bad_event')
  from (values (pg_temp.ev(71)::text, 'unpublished'), (pg_temp.ev(21)::text, 'out-of-window')) v(e, d);
update public.events set status = 'published' where id = pg_temp.ev(71);
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14', format('[{"op":"buzz","event_id":"%s","note":%s}]', pg_temp.ev(18), to_jsonb(n))), array['code']),
  'bad_line', 'AC-N2-10 buzz note refused: ' || n)
  from unnest(array['', 'Visit www.example.test now', 'Half price sale', 'WOW', 'Great!!', 'x < y',
                    repeat('a', 81)]) n;
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14', '[{"op":"drop","letter":"Z"}]'), array['code']), 'bad_letter', 'AC-N2-10 drop of a missing letter → bad_letter');
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14', '[{"op":"line","letter":"Z","text":"Bass legend live."}]'), array['code']), 'bad_letter', 'AC-N2-10 line on a missing letter → bad_letter');
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14', '[{"op":"frob"}]'), array['code']), 'bad_op', 'AC-N2-10 unknown op → bad_op');
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14', '[{"op":"line","letter":"D","text":"50% off tickets!!"}]'), array['code']), 'bad_line', 'AC-N2-10 line "50% off tickets!!" → bad_line');
select is(pg_temp.state('W-2026-12-14'), (select h from t_m), 'AC-N2-10 every refusal above changed nothing');
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14', '[{"op":"line","letter":"D","text":"Bass legend live."}]'), array['revision']), '2', 'AC-N2-10 line D → ok, revision 2');
select is((select string_agg(line || '|' || line_by, ',') from private.nl_picks where issue_id = pg_temp.iid('W-2026-12-14') and letter = 'D'),
  'Bass legend live.|owner', 'AC-N2-10 line D stored as an owner line');
select is((select string_agg(at::text, ',') from private.nl_pick_journal where issue_id = pg_temp.iid('W-2026-12-14') and op = 'line'), '2026-12-05 13:00:00+00', 'journal at = nl_now()');
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14', format('[{"op":"buzz","event_id":"%s","note":"Crowd fave"}]', pg_temp.ev(18))), array['revision']), '3',
  'AC-N2-10 buzz → ok, revision 3');
select is((select string_agg(note || '|' || at, ',') from private.nl_owner_buzz where issue_id = pg_temp.iid('W-2026-12-14')), 'Crowd fave|2026-12-05 13:00:00+00',
  'AC-N2-10 one nl_owner_buzz row for this issue (at = nl_now())');
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14', format('[{"op":"swap","letter":"B","event_id":"%s"}]', pg_temp.ev(71))), array['revision']), '4',
  'AC-N2-10 swap B (019 → 071) → ok, revision 4');
select is((select string_agg(p.letter || right(p.event_id::text, 2) || p.chosen_by, ',' order by p.letter) from private.nl_picks p where p.issue_id = pg_temp.iid('W-2026-12-14')),
  'A18sql,B70sql,C71owner,D73sql,E74sql', 'AC-N2-10 swap: owner pick in, letters re-packed A–E');
select is((select at::text from private.nl_pick_exclusions where issue_id = pg_temp.iid('W-2026-12-14') and event_id = pg_temp.ev(19)),
  '2026-12-05 13:00:00+00', 'AC-N2-10 swap excludes the dropped event (at = nl_now())');
-- AC-N2-11 / P0: autopilot proposal on base 3 after the owner edit to revision 4
select is(pg_temp.propose('W-2026-12-14', 'autopilot', 3, format('{"%s":"Autopilot skate line here.","%s":"Autopilot swap line here.","%s":"Autopilot comedy line here."}',
  pg_temp.ev(18), pg_temp.ev(19), pg_temp.ev(73)))::jsonb ->> 'rebased', 'true', 'AC-N2-11 autopilot proposal on an old base → rebased = true (no error after a swap)');
select is(pg_temp.rev('W-2026-12-14'), 5, 'AC-N2-11 rebase → revision 5');
select is((select string_agg(right(p.event_id::text, 2) || ':' || p.chosen_by || ':' || p.line_by || ':' || p.score, ',' order by p.event_id)
             from private.nl_picks p where p.issue_id = pg_temp.iid('W-2026-12-14')),
  '18:autopilot:autopilot:30,71:owner:sql:20,73:autopilot:owner:70,74:autopilot:sql:20',
  'AC-N2-11 owner add (071) and drop (019) survive; autopilot lines only on selected events; buzz scores 018 +10; owner line on 073 kept');
select is((select string_agg(line, ',') from private.nl_picks where issue_id = pg_temp.iid('W-2026-12-14') and event_id = pg_temp.ev(73)), 'Bass legend live.',
  'AC-N2-11 an owner-set line on an automatic pick survives an autopilot proposal with a competing line');
select is(pg_temp.edit('W-2026-12-14', '[{"op":"drop","letter":"D"},{"op":"ok"}]')::jsonb ->> 'revision', '6', 'AC-N2-10 drop D + ok → revision 6');
select is((select owner_ok_revision from private.nl_issues where code = 'W-2026-12-14'), 6, 'AC-N2-10 ok after a bumping op records the post-bump revision');
select is(pg_temp.edit('W-2026-12-14', '[{"op":"ok"}]')::jsonb ->> 'revision', '6', 'AC-N2-10 ok alone does not bump the revision');
select is(pg_temp.edit('W-2026-12-14', format('[{"op":"add","event_id":"%s"},{"op":"add","event_id":"%s"}]', pg_temp.ev(70), pg_temp.ev(72)))::jsonb ->> 'ok',
  'true', 'AC-N2-10 two adds in one call → ok');
select is((select string_agg(p.letter || right(p.event_id::text, 2) || p.chosen_by, ',' order by p.letter) from private.nl_picks p where p.issue_id = pg_temp.iid('W-2026-12-14')),
  'A18autopilot,B70owner,C71owner,D72owner,E73autopilot', 'AC-N2-10 adds get valid distinct letters');
select is(pg_temp.jn(pg_temp.propose('W-2026-12-14', 'sql', 7), array['ok']), 'true', 'P0 nl_propose after owner swap/adds does not raise');
select is((select string_agg(right(p.event_id::text, 2) || ':' || p.chosen_by, ',' order by p.event_id) from private.nl_picks p where p.issue_id = pg_temp.iid('W-2026-12-14')),
  '18:sql,70:owner,71:owner,72:owner', 'P0 owner picks keep chosen_by owner; capped category gets no automatic pick');
select pg_temp.insert_issue('W-2026-12-14-R1', 'weekly', '2026-12-14', '2026-12-21', 'planned');
select is(pg_temp.jn(pg_temp.edit('W-2026-12-14-R1', '[{"op":"ok"}]'), array['code']), 'rehearsal', 'AC-N2-10 on a rehearsal issue → rehearsal');
select is(pg_temp.jn(pg_temp.propose('W-2026-12-14-R1', 'sql', 0), array['code']), 'rehearsal', 'nl_propose on a rehearsal issue → rehearsal');
select is(pg_temp.jn(pg_temp.lock('W-2026-12-14-R1', true), array['code']), 'rehearsal', 'nl_lock_issue never locks a rehearsal issue');
-- skip (W-2027-01-04), then reverted for AC-N2-05
select is(pg_temp.edit('W-2027-01-04', '[{"op":"skip"}]')::jsonb ->> 'status', 'skipped', 'AC-N2-10 skip → skipped');
select is((select skip_reason from private.nl_issues where code = 'W-2027-01-04'), 'owner_skip', 'AC-N2-10 skip reason owner_skip');
select is(pg_temp.jn(pg_temp.edit('W-2027-01-04', '[{"op":"ok"}]'), array['code']), 'locked', 'AC-N2-10 after skip → locked');
update private.nl_issues set status = 'planned', skip_reason = null, revision = 0 where code = 'W-2027-01-04';

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-06 Sunday: new show published 15:00 PST, owner pick, snowplay cancelled 16:00, owner pick unpublished; cron lock
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.clock('2026-12-06 23:00:00+00');
update public.events set status = 'published', published_at = '2026-12-06 23:00:00+00' where id = pg_temp.ev(9);
select is(pg_temp.select_ids('W-2026-12-07'), pg_temp.exp('W-2026-12-07', 'after_new_show'),
  'AC-N2-06 ev_new_show (score 60) enters in place of the lowest-ranked non-owner pick');
select ok(not (pg_temp.select_ids('W-2026-12-07') ? pg_temp.ev(15)::text), 'AC-N2-06 lowest-ranked draft pick (015) leaves');
select pg_temp.clock('2026-12-06 23:30:00+00');
select is(pg_temp.edit('W-2026-12-07', format('[{"op":"add","event_id":"%s"}]', pg_temp.ev(17)))::jsonb ->> 'revision', '2', 'AC-N2-06 owner add before lock');
select pg_temp.clock('2026-12-06 23:45:00+00');
update public.events set status = 'hidden' where id = pg_temp.ev(17);
select pg_temp.clock('2026-12-07 00:00:00+00');
update public.events set status = 'cancelled' where id = pg_temp.ev(10);
select pg_temp.fresh('2026-12-07 00:55:00+00');
select pg_temp.clock('2026-12-07 01:02:00+00');
select is(pg_temp.x('select private.run_newsletter()'), 'OK', 'AC-N2-06 run_newsletter at the lock');
select is((select status || '|' || revision || '|' || stage from private.nl_issues where code = 'W-2026-12-07'), 'locked|3|primary',
  'AC-N2-05/06 fresh → rebase at lock → locked at revision 3');
select is((select picks from private.nl_lock_snapshots where issue_id = pg_temp.iid('W-2026-12-07')), pg_temp.exp('W-2026-12-07', 'locked'),
  'AC-N2-06 lock snapshot equals expected.W-2026-12-07.locked');
select is((select revision from private.nl_lock_snapshots where issue_id = pg_temp.iid('W-2026-12-07')), 3, 'AC-N2-05 lock snapshot at the new revision');
select is((select picks from private.nl_lock_snapshots where issue_id = pg_temp.iid('W-2026-12-07')),
  (select jsonb_agg(jsonb_build_object('event_id', p.event_id, 'letter', p.letter, 'rank', p.rank, 'line', p.line, 'headline', p.headline) order by p.letter)
     from private.nl_picks p where p.issue_id = pg_temp.iid('W-2026-12-07')), 'AC-N2-05 lock snapshot = the locked picks');
select ok(not exists (select 1 from private.nl_picks where issue_id = pg_temp.iid('W-2026-12-07') and event_id = pg_temp.ev(10)), 'AC-N2-06 ev_snowplay cancelled → absent');
select is((select count(*)::int from private.nl_pick_journal where issue_id = pg_temp.iid('W-2026-12-07') and op = 'drop_invisible'
             and event_id = pg_temp.ev(17) and by = 'sql'), 1, 'AC-N2-06 owner pick unpublished before lock → removed with journal drop_invisible');
select is((select status || '|' || revision from private.nl_issues where code = 'W-2026-12-07-R1'), 'planned|0', 'AC-N2-16 rehearsal never locked by run_newsletter');
select is(pg_temp.jn(pg_temp.edit('W-2026-12-07', '[{"op":"ok"}]'), array['code']), 'locked', 'AC-N2-10 after lock → locked');
select is(pg_temp.jn(pg_temp.propose('W-2026-12-07', 'autopilot', 3), array['code']), 'locked', 'nl_propose after lock → locked');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-16 close-out: send_off (send_on false); late (send_on true, never materialized); rehearsal locked → late
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.insert_issue('W-2026-12-07-R2', 'weekly', '2026-12-07', '2026-12-14', 'locked');
update private.nl_issues set cutoff_at = '2026-12-07 05:00:00+00' where code = 'W-2026-12-07-R2';
select pg_temp.clock('2026-12-07 06:01:00+00');
select pg_temp.x('select private.run_newsletter()');
select is((select status || '|' || skip_reason from private.nl_issues where code = 'W-2026-12-07'), 'skipped|send_off', 'AC-N2-16 locked past cutoff, send_on false → send_off');
select is((select status || '|' || skip_reason from private.nl_issues where code = 'W-2026-12-07-R2'), 'skipped|late', 'AC-N2-16 locked rehearsal past cutoff → late');
select is((select status || '|' || revision from private.nl_issues where code = 'W-2026-12-07-R1'), 'planned|0', 'AC-N2-16 rehearsal still untouched');
-- N2a-2 item 2: the bulk close-out runs in its own sub-transaction; a failure raises a code-only alert and changes nothing
create function pg_temp.boom_close() returns trigger language plpgsql as $$
begin
  if old.status = 'locked' and new.status = 'skipped' then raise exception 'boom_close'; end if;
  return new;
end $$;
select pg_temp.insert_issue('W-2026-12-07-R3', 'weekly', '2026-12-07', '2026-12-14', 'locked');
update private.nl_issues set cutoff_at = '2026-12-07 05:00:00+00' where code = 'W-2026-12-07-R3';
create trigger t_boom_close before update on private.nl_issues for each row execute function pg_temp.boom_close();
select is(pg_temp.x('select private.run_newsletter()'), 'OK', 'N2a-2 run_newsletter does not raise when the close-out fails');
drop trigger t_boom_close on private.nl_issues;
select is((select kind || '|' || detail::text from private.nl_alerts where dedupe_key = 'close_error:2026-12-07'), 'close_error|{"sqlstate": "P0001"}',
  'N2a-2 close-out failure → code-only alert close_error:<UTC date>');
select is((select status from private.nl_issues where code = 'W-2026-12-07-R3'), 'locked', 'N2a-2 failed close-out changes nothing');
select pg_temp.x('select private.run_newsletter()');
select is((select status || '|' || skip_reason from private.nl_issues where code = 'W-2026-12-07-R3'), 'skipped|late', 'N2a-2 the next run closes it out');
-- W-2026-12-14: lock after the owner swap/adds (P0 path through cron), then late close-out with send_on = true
select pg_temp.fresh('2026-12-14 00:55:00+00');
select pg_temp.clock('2026-12-14 01:02:00+00');
select is(pg_temp.x('select private.run_newsletter()'), 'OK', 'P0 run_newsletter locks an issue with owner swap/adds without error');
select is((select status from private.nl_issues where code = 'W-2026-12-14'), 'locked', 'P0 W-2026-12-14 locked');
select is((select jsonb_array_length(picks) from private.nl_lock_snapshots where issue_id = pg_temp.iid('W-2026-12-14')), 4, 'P0 lock snapshot holds the four picks');
update private.nl_settings set send_on = true where id = 1;
select pg_temp.clock('2026-12-14 06:01:00+00');
select pg_temp.x('select private.run_newsletter()');
select is((select status || '|' || skip_reason from private.nl_issues where code = 'W-2026-12-14'), 'skipped|late', 'AC-N2-16 send_on true, never materialized → late');
update private.nl_settings set send_on = false where id = 1;
select is((select count(*)::int from private.nl_issues where rehearsal and code !~ '^(W-2026-12-07-R[123]|W-2026-12-14-R1)$'), 0,
  'AC-N2-16 run_newsletter never creates rehearsal issues');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-09 thin pool (W-2026-12-21: four events, one category)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.clock('2026-12-19 13:00:00+00');
select is(pg_temp.select_ids('W-2026-12-21'), pg_temp.exp('W-2026-12-21', 'thin'), 'AC-N2-09 infeasible one-category pool → 2 picks');
select pg_temp.fresh('2026-12-19 12:55:00+00');
select is(pg_temp.lock('W-2026-12-21', true)::jsonb ->> 'reason', 'thin', 'AC-N2-09 lock → thin');
select is((select status || '|' || skip_reason from private.nl_issues where code = 'W-2026-12-21'), 'skipped|thin', 'AC-N2-09 skipped thin');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-09 monthly: golden spread, properties, sent-weekly exclusion (ordinary before lock only)
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.select_ids('M-2027-01'), pg_temp.exp('spread'), 'AC-N2-09 spread equals expected.spread (rank order)');
-- #192 (AC22): mains come from private.main_list over the event's own age; wrapped so a missing function fails one assertion, not the file
create function pg_temp.main_of(c text[], a text) returns text language plpgsql as $$
begin return private.main_list(c, a); exception when others then return '<ERR:' || sqlstate || '>'; end $$;
create function pg_temp.has_family(c text[], a text) returns boolean language plpgsql as $$
begin return 'family' = any(private.list_matches(c, a)); exception when others then return false; end $$;
create temp table t_sp as
  select s.event_id, s.rank, c.cats, c.town, c.venue_id, c.start_day, c.price_kind, e.age, pg_temp.main_of(c.cats, e.age) as main
    from private.nl_select(pg_temp.iid('M-2027-01')) s join private.nl_candidates(pg_temp.iid('M-2027-01')) c on c.event_id = s.event_id
    join public.events e on e.id = c.event_id;
select is((select count(*)::int from t_sp), 12, 'AC-N2-09 monthly target 12');
select is((select count(distinct event_id)::int from t_sp), 12, 'AC-N2-09 no event twice');
select ok((select coalesce(max(n), 0) <= 2 from (select count(*) n from t_sp where main <> 'other' group by main) x), 'AC22 ≤ 2 per non-other main');
select is((select count(*)::int from t_sp where main like '<ERR%'), 0, 'AC22 every picked row has a main (private.main_list answers)');
select ok((select coalesce(max(n), 0) <= 2 from (select count(*) n from t_sp, unnest(cats) cat where main = 'other' group by cat) x), 'AC22 ≤ 2 per tag among the other-main picks');
select ok((select coalesce(max(n), 0) <= 2 from (select count(*) n from t_sp where venue_id is not null group by venue_id) x), 'AC-N2-09 ≤ 2 per venue');
select ok((select coalesce(max(n), 0) <= 4 from (select count(*) n from t_sp group by to_char(start_day, 'IYYY-IW')) x), 'AC-N2-09 ≤ 4 per ISO week');
select ok((select count(distinct main) >= 3 from t_sp where main <> 'other'), 'AC22 ≥ 3 distinct non-other mains');
select ok((select count(distinct town) >= 2 from t_sp), 'AC-N2-09 ≥ 2 towns');
select ok(exists (select 1 from t_sp where pg_temp.has_family(cats, age)), 'AC22 ≥ 1 row whose list_matches contains family');
select ok(exists (select 1 from t_sp where price_kind = 'free'), 'AC-N2-09 ≥ 1 Free');
select pg_temp.insert_issue('W-2026-11-30', 'weekly', '2026-11-30', '2026-12-07', 'sent');
insert into private.nl_sent_snapshots (issue_id, view, materialized_at, finalized_at)
values (pg_temp.iid('W-2026-11-30'), jsonb_build_object('picks', jsonb_build_array(jsonb_build_object('event_id', pg_temp.ev(49)))), '2026-11-30 02:00:00+00', '2026-11-30 06:00:00+00');
select pg_temp.insert_issue('W-2026-11-30-R1', 'weekly', '2026-11-30', '2026-12-07', 'sent');
insert into private.nl_sent_snapshots (issue_id, view, materialized_at, finalized_at)
values (pg_temp.iid('W-2026-11-30-R1'), jsonb_build_object('picks', jsonb_build_array(jsonb_build_object('event_id', pg_temp.ev(50)))), '2026-11-30 02:00:00+00', '2026-11-30 06:00:00+00');
select pg_temp.insert_issue('W-2026-11-23', 'weekly', '2026-11-23', '2026-11-30', 'sent');
insert into private.nl_sent_snapshots (issue_id, view, materialized_at, finalized_at)
values (pg_temp.iid('W-2026-11-23'), jsonb_build_object('picks', jsonb_build_array(jsonb_build_object('event_id', pg_temp.ev(51)))), '2026-12-27 02:00:00+00', '2026-12-28 06:00:00+00');
select is(pg_temp.select_ids('M-2027-01'), pg_temp.exp('spread_after_weekly'),
  'AC-N2-09 an event in a weekly sent before the lock is excluded (rehearsal view and a weekly sent after the lock do not exclude)');
delete from private.nl_issues where code in ('W-2026-11-30', 'W-2026-11-30-R1', 'W-2026-11-23');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-12: require_owner_ok (M-2027-01): ok at 5, edit to 6 → owner_not_ok; ok at 6 → locked
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.clock('2026-12-21 13:00:00+00');
select is(pg_temp.jn(pg_temp.propose('M-2027-01', 'sql', 0), array['revision']), '1', 'AC-N2-12 monthly proposed at revision 1');
select is((select jsonb_object_agg(p.event_id::text, p.letter) from private.nl_picks p where p.issue_id = pg_temp.iid('M-2027-01')),
  pg_temp.exp('spread_letters'), 'AC-N2-09 monthly letters by start');
select pg_temp.edit('M-2027-01', '[{"op":"line","letter":"A","text":"Owner line number A here."}]');
select pg_temp.edit('M-2027-01', '[{"op":"line","letter":"B","text":"Owner line number B here."}]');
select pg_temp.edit('M-2027-01', '[{"op":"line","letter":"C","text":"Owner line number C here."}]');
select pg_temp.edit('M-2027-01', '[{"op":"line","letter":"D","text":"Owner line number D here."}]');
select is(pg_temp.rev('M-2027-01'), 5, 'AC-N2-12 revision 5');
select is(pg_temp.edit('M-2027-01', '[{"op":"ok"}]')::jsonb ->> 'revision', '5', 'AC-N2-12 ok at 5');
select is(pg_temp.edit('M-2027-01', '[{"op":"line","letter":"E","text":"Owner line number E here."}]')::jsonb ->> 'revision', '6', 'AC-N2-12 edit to 6');
update private.nl_settings set require_owner_ok = true where id = 1;
select pg_temp.fresh('2026-12-21 12:55:00+00');
select is(pg_temp.lock('M-2027-01', true)::jsonb ->> 'reason', 'owner_not_ok', 'AC-N2-12 lock → skipped owner_not_ok');
update private.nl_issues set status = 'proposed', skip_reason = null, revision = 6, owner_ok_revision = null where code = 'M-2027-01';
select is(pg_temp.edit('M-2027-01', '[{"op":"ok"}]')::jsonb ->> 'revision', '6', 'AC-N2-12 ok at 6');
select is(pg_temp.lock('M-2027-01', true)::jsonb ->> 'status', 'locked', 'AC-N2-12 lock → locked');
select is((select count(*)::int from private.nl_lock_snapshots s, jsonb_array_elements(s.picks) e
            where s.issue_id = pg_temp.iid('M-2027-01') and e ->> 'line' like 'Owner line number % here.'), 5,
  'AC-N2-12 owner lines survive the lock-time proposal');
update private.nl_settings set require_owner_ok = false where id = 1;

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-09 weekly headline: a sent ordinary monthly view → at most one monthly pick, headline, "From the January picks: "
-- ---------------------------------------------------------------------------------------------------------------------
update private.nl_issues set status = 'sent', materialized_at = '2026-12-24 02:00:00+00' where code = 'M-2027-01';
insert into private.nl_sent_snapshots (issue_id, view, materialized_at, finalized_at)
select issue_id, jsonb_build_object('picks', picks), '2026-12-24 02:00:00+00', '2026-12-24 07:00:00+00'
  from private.nl_lock_snapshots where issue_id = pg_temp.iid('M-2027-01');
select pg_temp.insert_issue('M-2027-01-R1', 'monthly', '2027-01-01', '2027-02-01', 'sent');
insert into private.nl_sent_snapshots (issue_id, view, materialized_at, finalized_at)
values (pg_temp.iid('M-2027-01-R1'), jsonb_build_object('picks', jsonb_build_array(jsonb_build_object('event_id', pg_temp.ev(22)))), '2026-12-20 02:00:00+00', '2026-12-20 06:00:00+00');
select pg_temp.clock('2026-12-26 13:00:00+00');
select is(pg_temp.jn(pg_temp.propose('W-2026-12-28', 'sql', 0), array['ok']), 'true', 'AC-N2-09 weekly after a sent monthly proposed');
select is((select jsonb_agg(jsonb_build_object('event_id', p.event_id, 'rank', p.rank, 'letter', p.letter, 'headline', p.headline, 'line', p.line) order by p.rank)
             from private.nl_picks p where p.issue_id = pg_temp.iid('W-2026-12-28')),
  pg_temp.exp('W-2026-12-28', 'headline'), 'AC-N2-09 headline: equals expected (one monthly pick, headline, prefixed line; rehearsal view ignored)');
select is((select count(*)::int from private.nl_picks where issue_id = pg_temp.iid('W-2026-12-28') and headline), 1, 'AC-N2-09 at most one monthly pick');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-05: not fresh on primary → fallback; not fresh on fallback → no_sweep + alert (lowercase key); late; manual not_fresh
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.clock('2026-12-28 01:02:00+00');
select is(pg_temp.x('select private.run_newsletter()'), 'OK', 'AC-N2-05 run at the primary lock without fresh runs');
select is((select status || '|' || stage || '|' || fresh_ratio from private.nl_issues where code = 'W-2026-12-28'), 'proposed|fallback|0.000',
  'AC-N2-05 not fresh on primary → stage fallback, fresh_ratio stored');
select pg_temp.clock('2026-12-28 14:32:00+00');
select is(pg_temp.x('select private.run_newsletter()'), 'OK', 'AC-N2-05 run at the fallback lock without fresh runs does not raise');
select is((select status || '|' || skip_reason from private.nl_issues where code = 'W-2026-12-28'), 'skipped|no_sweep', 'AC-N2-05 not fresh on fallback → no_sweep');
select is((select kind from private.nl_alerts where dedupe_key = 'no_sweep:w-2026-12-28'), 'no_sweep', 'AC-N2-05 alert no_sweep:w-2026-12-28');
select pg_temp.clock('2026-12-28 14:40:00+00');
create temp table t_n as select pg_temp.state('W-2027-01-04') h;
select is(pg_temp.jn(pg_temp.lock('W-2027-01-04', true), array['code']), 'not_fresh', 'AC-N2-05 manual lock when not fresh → not_fresh');
select is(pg_temp.state('W-2027-01-04'), (select h from t_n), 'AC-N2-05 manual not_fresh changes nothing');
select pg_temp.clock('2027-01-04 06:01:00+00');
select pg_temp.x('select private.run_newsletter()');
select is((select status || '|' || skip_reason || '|' || stage from private.nl_issues where code = 'W-2027-01-04'), 'skipped|late|primary',
  'AC-N2-05 first run after the primary cutoff → skipped late (never moved to fallback)');

-- ---------------------------------------------------------------------------------------------------------------------
-- N2a-2 item 1 (Recheck_Newsletter_N2a_astra P1): an owner pick that is temporarily not visible is kept through draft
-- proposals (row, letter, owner line) and only left out of the rendered draft; drop_invisible happens only at lock.
-- Sequence: owner swaps 019 → 071 and writes 071's line; 071 hidden; propose; 071 republished; propose; lock.
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.defaults(); select pg_temp.replan('2026-12-01 20:00:00+00');
select pg_temp.clock('2026-12-12 13:00:00+00');
select is(pg_temp.jn(pg_temp.propose('W-2026-12-14', 'sql', 0), array['revision']), '1', 'N2a-2 W-2026-12-14 proposed at revision 1');
select is(pg_temp.edit('W-2026-12-14', format('[{"op":"swap","letter":"B","event_id":"%s"}]', pg_temp.ev(71)))::jsonb ->> 'revision', '2',
  'N2a-2 owner swap B (019 → 071)');
select is(pg_temp.edit('W-2026-12-14', '[{"op":"line","letter":"C","text":"Owner line for the 071 show."}]')::jsonb ->> 'revision', '3',
  'N2a-2 owner line on 071 (letter C)');
select is(pg_temp.select_ids('W-2026-12-14'), jsonb_build_array(pg_temp.ev(73), pg_temp.ev(18), pg_temp.ev(71), pg_temp.ev(74)),
  'N2a-2 owner intent: 073,018,071,074');
update public.events set status = 'hidden' where id = pg_temp.ev(71);
create temp table t_hid as select pg_temp.jb(pg_temp.propose('W-2026-12-14', 'sql', 3)) j;
select is((select j ->> 'ok' from t_hid), 'true', 'N2a-2 proposal while 071 is hidden → ok');
select is((select jsonb_agg(p -> 'event_id' order by (p ->> 'letter')) from t_hid, jsonb_array_elements(j -> 'picks') p),
  jsonb_build_array(pg_temp.ev(18), pg_temp.ev(70), pg_temp.ev(73), pg_temp.ev(74)), 'N2a-2 the rendered draft leaves the hidden owner pick out');
select is((select chosen_by || '|' || line_by || '|' || line from private.nl_picks where issue_id = pg_temp.iid('W-2026-12-14') and event_id = pg_temp.ev(71)),
  'owner|owner|Owner line for the 071 show.', 'N2a-2 the hidden owner pick keeps its row and owner line');
select ok((select letter ~ '^[A-L]$' and letter not in (select x.p ->> 'letter' from t_hid, jsonb_array_elements(j -> 'picks') x(p))
             from private.nl_picks where issue_id = pg_temp.iid('W-2026-12-14') and event_id = pg_temp.ev(71)), 'N2a-2 the hidden owner pick keeps a distinct letter');
select is((select count(*)::int from private.nl_pick_journal where issue_id = pg_temp.iid('W-2026-12-14') and op = 'drop_invisible'), 0,
  'N2a-2 no drop_invisible before lock');
update public.events set status = 'published' where id = pg_temp.ev(71);
select is(pg_temp.jn(pg_temp.propose('W-2026-12-14', 'sql', 4), array['ok']), 'true', 'N2a-2 proposal after 071 is republished');
select is(pg_temp.picks_by_rank('W-2026-12-14'), jsonb_build_array(pg_temp.ev(73), pg_temp.ev(18), pg_temp.ev(71), pg_temp.ev(74)),
  'N2a-2 owner intent restored: 073,018,071,074 (not 070)');
select pg_temp.fresh('2026-12-12 12:55:00+00');
select is(pg_temp.lock('W-2026-12-14', true)::jsonb ->> 'status', 'locked', 'N2a-2 lock → locked');
select is((select e ->> 'line' from private.nl_lock_snapshots s, jsonb_array_elements(s.picks) e
            where s.issue_id = pg_temp.iid('W-2026-12-14') and e ->> 'event_id' = pg_temp.ev(71)::text), 'Owner line for the 071 show.',
  'N2a-2 the lock snapshot keeps the owner pick and its line');
select is((select count(*)::int from private.nl_pick_journal where issue_id = pg_temp.iid('W-2026-12-14') and op = 'drop_invisible'), 0,
  'N2a-2 nothing dropped as invisible');

-- ---------------------------------------------------------------------------------------------------------------------
-- §6.3 nl_budget_projection: per-issue max over stages, audience rules, reports_day, month sum; read-only; alerts from cron
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.defaults(); select pg_temp.replan('2026-12-01 20:00:00+00');
update private.nl_settings set limit_day = 10, confirm_cap_day = 2, other_senders_day = 1, limit_month = 180, other_senders_month = 10 where id = 1;
insert into private.nl_subscribers (email, email_hash, status, source, token_version, wording_version, paused_until)
select 'b' || n || '@example.test', extensions.digest('b' || n || '@example.test', 'sha256'),
       case when n = 7 then 'unsubscribed' else 'active' end, 'sheet', 1, 'privacy-2026-12', case when n = 6 then date '2026-12-08' end
  from generate_series(1, 7) n;
insert into private.nl_prefs (subscriber_id, weekly, monthly)
select s.id, true, (s.email in ('b1@example.test','b2@example.test','b3@example.test','b5@example.test','b7@example.test'))
  from private.nl_subscribers s where s.email like 'b_@example.test';
insert into private.nl_suppressions (email_hash, reason, at) values (extensions.digest('b5@example.test', 'sha256'), 'manual', '2026-11-01');
insert into private.nl_mail_budget (period_kind, period, class, used)
select 'day', d::date, 'report', case when d::date = '2026-11-30' then 2 else 1 end from generate_series('2026-11-17'::date, '2026-11-30'::date, interval '1 day') d;
create temp table t_alerts0 as select count(*)::int n from private.nl_alerts;
create temp table t_bp as select coalesce(pg_temp.jb(pg_temp.q('private.nl_budget_projection()')), '{}'::jsonb) j;
select is((select j -> 'reports_day' from t_bp), '2'::jsonb, '§6.3 reports_day = ceil(15 / 14)');
select is((select jsonb_agg(d -> 'demand' order by d ->> 'date') from t_bp, jsonb_array_elements(j -> 'days') d), '[5,5,5,5,5,5,9]'::jsonb,
  '§6.3 daily demand: W-2026-12-07 audience 4 counted once (max over stages) + 2 + 1 + 2');
select is((select jsonb_agg(d ->> 'date' order by d ->> 'date') from t_bp, jsonb_array_elements(j -> 'days') d) ->> 6, '2026-12-07', '§6.3 seven UTC days');
select is((select jsonb_object_agg(m ->> 'month', m -> 'demand') from t_bp, jsonb_array_elements(j -> 'months') m), '{"2026-12":156,"2027-01":139}'::jsonb,
  '§6.3 month demand (weekly audience 5 after the pause ends, monthly 3; suppressed and unsubscribed excluded)');
select is((select jsonb_agg(a ->> 'key' order by a ->> 'key' collate "C") from t_bp, jsonb_array_elements(j -> 'alerts') a), '["budget:2026-12-07","budget_month:2026-12"]'::jsonb,
  '§6.3 projected alerts at ≥ 80 %');
select is((select a ->> 'text' from t_bp, jsonb_array_elements(j -> 'alerts') a where a ->> 'key' = 'budget:2026-12-07'),
  'Upgrade Resend to Pro ($20/mo) before Sunday, December 6', '§6.3 alert text names the first affected send (Pacific)');
select is((select count(*)::int from private.nl_alerts), (select n from t_alerts0), '§6.3 nl_budget_projection() inserts no alert');
select pg_temp.x('select private.run_newsletter()');
select is((select count(*)::int from private.nl_alerts where dedupe_key in ('budget:2026-12-07','budget_month:2026-12')), 2,
  '§6.3 run_newsletter (minute < 5) records the projected alerts');
select is((select detail ->> 'text' from private.nl_alerts where dedupe_key = 'budget_month:2026-12'),
  'Upgrade Resend to Pro ($20/mo) before Sunday, December 6', '§6.3 month alert text');
-- N2a-2 item 3: an issue already sent leaves the forward demand (day and month)
update private.nl_issues set status = 'sent' where code = 'W-2026-12-07';
create temp table t_bp2 as select coalesce(pg_temp.jb(pg_temp.q('private.nl_budget_projection()')), '{}'::jsonb) j;
select is((select jsonb_agg(d -> 'demand' order by d ->> 'date') from t_bp2, jsonb_array_elements(j -> 'days') d), '[5,5,5,5,5,5,5]'::jsonb,
  'N2a-2 sent W-2026-12-07 omitted from the daily demand');
select is((select jsonb_object_agg(m ->> 'month', m -> 'demand') from t_bp2, jsonb_array_elements(j -> 'months') m), '{"2026-12":152,"2027-01":139}'::jsonb,
  'N2a-2 sent W-2026-12-07 omitted from the month demand (156 − 4)');

-- ---------------------------------------------------------------------------------------------------------------------
-- #192 AC22: nl_sel_fits caps a list-main event by its main only; an 'other' event keeps a per-tag cap among picked 'other' rows
-- (a hand-built pg_temp.nl_sel: the function only reads this working table)
-- ---------------------------------------------------------------------------------------------------------------------
drop table if exists pg_temp.nl_sel;
create temp table nl_sel (event_id uuid, cats text[], venue_id uuid, start_day date, picked boolean, hidden boolean, main text, age text);
create function pg_temp.fid(n int) returns uuid language sql as $$ select ('c1500000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
insert into nl_sel (event_id, cats, venue_id, start_day, picked, hidden, main, age) values
  (pg_temp.fid(901), '{food-drink,music,nightlife}', null, '2027-02-02', true,  false, 'music',      'unknown'),
  (pg_temp.fid(902), '{food-drink,music,nightlife}', null, '2027-02-02', true,  false, 'music',      'unknown'),
  (pg_temp.fid(903), '{food-drink,music,nightlife}', null, '2027-02-03', false, false, 'music',      'unknown'),
  (pg_temp.fid(904), '{food-drink,kids,family,outdoors}', null, '2027-02-03', false, false, 'kids',  'unknown'),
  (pg_temp.fid(905), '{food-drink}',                 null, '2027-02-03', false, false, 'food-drink', 'unknown'),
  (pg_temp.fid(906), '{food-drink,nightlife}',       null, '2027-02-03', false, false, 'food-drink', 'unknown'),
  (pg_temp.fid(907), '{food-drink}',                 null, '2027-02-04', false, false, 'food-drink', 'unknown'),
  (pg_temp.fid(908), '{community}',                  null, '2027-02-04', true,  false, 'other',      'unknown'),
  (pg_temp.fid(909), '{community}',                  null, '2027-02-04', true,  false, 'other',      'unknown'),
  (pg_temp.fid(910), '{community}',                  null, '2027-02-04', false, false, 'other',      'unknown'),
  (pg_temp.fid(911), '{learning}',                   null, '2027-02-04', false, false, 'other',      'unknown');
select pg_temp.eq(format($$private.nl_sel_fits(false, %L)$$, pg_temp.fid(903)), 'false', 'AC22 a third band (main music, two music picked) does not fit');
select pg_temp.eq(format($$private.nl_sel_fits(false, %L)$$, pg_temp.fid(904)), 'true',  'AC22 a pancake breakfast (main kids) still fits after two {food-drink,music,nightlife} bands');
select pg_temp.eq(format($$private.nl_sel_fits(false, %L)$$, pg_temp.fid(905)), 'true',  'AC22 a paint & sip (main food-drink) still fits after two bars bands');
select pg_temp.eq(format($$private.nl_sel_fits(false, %L)$$, pg_temp.fid(906)), 'true',  'AC22 a trivia night {food-drink,nightlife} (main food-drink) still fits: a nightlife tag on two bands does not block it');
update nl_sel set picked = true where event_id in (pg_temp.fid(905), pg_temp.fid(906));
select pg_temp.eq(format($$private.nl_sel_fits(false, %L)$$, pg_temp.fid(907)), 'false', 'AC22 a third food-drink main does not fit once two are picked');
select pg_temp.eq(format($$private.nl_sel_fits(false, %L)$$, pg_temp.fid(910)), 'false', 'AC22 three community-only events cap at 2 (per-tag cap among picked other rows)');
select pg_temp.eq(format($$private.nl_sel_fits(false, %L)$$, pg_temp.fid(911)), 'true',  'AC22 a class {learning} (other) still fits');
drop table pg_temp.nl_sel;

-- ---------------------------------------------------------------------------------------------------------------------
-- #192 AC23: nl_candidates keeps its merged 12-column signature; nl_select reads age from public.events
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_get_function_result('private.nl_candidates(uuid)'::regprocedure),
  'TABLE(event_id uuid, base integer, buzz integer, score integer, cats text[], town text, venue_id uuid, starts_at timestamp with time zone, start_day date, price_kind text, excluded text, reason text)',
  'AC23 private.nl_candidates keeps its 12-column result (no age)');
select pg_temp.insert_issue('W-2027-02-01', 'weekly', '2027-02-01', '2027-02-08', 'planned');
-- three featured 21+ rows (distinct tags, so only a main cap can stop the third), one age-only Family row, and four mains of filler
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, age)
select ('c1500000-0000-4000-8000-' || lpad(v.n::text, 12, '0'))::uuid, r.id, 'nl-ev-' || lpad(v.n::text, 6, '0'), v.title, private.normalize_title(v.title), 'Nl fixture ' || v.n || '.',
       v.starts::timestamptz, v.tk, (v.starts::timestamptz at time zone 'America/Los_Angeles')::date, null, 'truckee', 'published', '2027-01-20 12:00:00+00', v.feat, v.price, v.age
  from public.regions r, (values
    (921, 'Late Show Alpha',   '2027-02-02 04:00:00+00', true,  true,  'paid', '21_plus'),
    (922, 'Late Show Bravo',   '2027-02-02 05:00:00+00', true,  true,  'paid', '21_plus'),
    (923, 'Late Show Charlie', '2027-02-02 06:00:00+00', true,  true,  'paid', '21_plus'),
    (924, 'Open Play Hour',    '2027-02-03 20:00:00+00', false, false, 'paid', 'all_ages'),
    (925, 'Filler Music One',    '2027-02-04 20:00:00+00', true, false, 'paid', 'unknown'), (926, 'Filler Music Two',    '2027-02-04 21:00:00+00', true, false, 'paid', 'unknown'),
    (927, 'Filler Music Three',  '2027-02-04 22:00:00+00', true, false, 'paid', 'unknown'), (928, 'Filler Art One',      '2027-02-05 20:00:00+00', true, false, 'paid', 'unknown'),
    (929, 'Filler Art Two',      '2027-02-05 21:00:00+00', true, false, 'paid', 'unknown'), (930, 'Filler Art Three',    '2027-02-05 22:00:00+00', true, false, 'paid', 'unknown'),
    (931, 'Filler Trail One',    '2027-02-06 20:00:00+00', true, false, 'paid', 'unknown'), (932, 'Filler Trail Two',    '2027-02-06 21:00:00+00', true, false, 'paid', 'unknown'),
    (933, 'Filler Trail Three',  '2027-02-06 22:00:00+00', true, false, 'paid', 'unknown'), (934, 'Filler Supper One',   '2027-02-07 20:00:00+00', true, false, 'free', 'unknown'),
    (935, 'Filler Supper Two',   '2027-02-07 21:00:00+00', true, false, 'paid', 'unknown'), (936, 'Filler Supper Three', '2027-02-07 22:00:00+00', true, false, 'paid', 'unknown')
  ) v(n, title, starts, tk, feat, price, age)
 where r.slug = 'truckee';
insert into public.event_categories (event_id, category) values
  ('c1500000-0000-4000-8000-000000000921', 'nightlife'), ('c1500000-0000-4000-8000-000000000922', 'community'), ('c1500000-0000-4000-8000-000000000923', 'learning'),
  ('c1500000-0000-4000-8000-000000000925', 'music'), ('c1500000-0000-4000-8000-000000000926', 'music'), ('c1500000-0000-4000-8000-000000000927', 'music'),
  ('c1500000-0000-4000-8000-000000000928', 'arts'),  ('c1500000-0000-4000-8000-000000000929', 'arts'),  ('c1500000-0000-4000-8000-000000000930', 'arts'),
  ('c1500000-0000-4000-8000-000000000931', 'outdoors'), ('c1500000-0000-4000-8000-000000000932', 'outdoors'), ('c1500000-0000-4000-8000-000000000933', 'outdoors'),
  ('c1500000-0000-4000-8000-000000000934', 'food-drink'), ('c1500000-0000-4000-8000-000000000935', 'food-drink'), ('c1500000-0000-4000-8000-000000000936', 'food-drink');
select pg_temp.clock('2027-01-30 13:00:00+00');
create temp table t_a23 as
  select s.event_id, pg_temp.main_of(c.cats, e.age) as main, e.age, c.cats
    from private.nl_select(pg_temp.iid('W-2027-02-01')) s join private.nl_candidates(pg_temp.iid('W-2027-02-01')) c on c.event_id = s.event_id
    join public.events e on e.id = c.event_id;
select is((select count(*)::int from t_a23 where age = '21_plus'), 2, 'AC23 a pure 21+ row has main 21-plus and is capped as a list main (2 of 3 picked, though their tags differ)');
select is((select min(main) from t_a23 where age = '21_plus' and cats = '{nightlife}'), '21-plus', 'AC23 {nightlife}, 21_plus has main 21-plus');
select ok(exists (select 1 from t_a23 where event_id = 'c1500000-0000-4000-8000-000000000924'),
  'AC23 an age-only Family row ({}, all_ages) satisfies the Kids/Family need');
select ok((select count(*) <= 7 from t_a23), 'AC23 the weekly target of 7 still holds');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N2-16 cron row; AC-X-02 anon denied
-- ---------------------------------------------------------------------------------------------------------------------
select ok(exists (select 1 from cron.job j where j.jobname = 'tv-newsletter' and j.schedule = '*/5 * * * *'
                    and j.command like '%private.run_newsletter()%'), 'AC-N2-16 tv-newsletter cron every 5 minutes');
select ok(pg_temp.v('anon', 'public.svc_nl_wake_due()') like 'ERR:42501%', 'AC-X-02 anon svc_nl_wake_due denied');
select ok(pg_temp.v('anon', $$private.nl_edit_picks('W-2026-12-07', 1, '[]'::jsonb)$$) like 'ERR:42501%', 'AC-X-02 anon cannot reach private N2 functions');

select * from finish();
rollback;
