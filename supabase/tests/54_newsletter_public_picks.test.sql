-- Amendment UI-B2 (§16.22): public_nl_latest_picks — AC-UB2-01..05.
-- Fails until supabase/migrations/20261210000100_newsletter_public_picks.sql lands.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

\ir fixtures/nl_events.sql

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
create function pg_temp.jb(p_t text) returns jsonb language plpgsql as $$
begin return p_t::jsonb; exception when others then return null; end $$;
create function pg_temp.clock(p_t text) returns void language sql as $$ select set_config('nl.now', p_t, true) $$;
create function pg_temp.ev(n int) returns uuid language sql as $$
  select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.fn_grantees(p_oid oid) returns text language sql as $$
  select coalesce(string_agg(r.rolname, ',' order by r.rolname), '')
    from pg_proc p, lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    join pg_roles r on r.oid = a.grantee
   where p.oid = p_oid and a.privilege_type = 'EXECUTE' and r.rolname in ('anon', 'authenticated', 'service_role')
$$;

-- issue row + lock snapshot from event uuid list (letters A..)
create function pg_temp.seed_issue(
  p_code text, p_kind text, p_ps date, p_pe date, p_status text, p_skip text, p_locked boolean, p_rehearsal boolean, p_picks jsonb
) returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into private.nl_issues (kind, code, rehearsal, period_start, period_end, draft_at, lock_at, send_at, cutoff_at,
    fb_lock_at, fb_send_at, fb_cutoff_at, status, skip_reason, locked_at, revision)
  values (p_kind, p_code, p_rehearsal, p_ps, p_pe, p_ps - 3, p_ps - 2, p_ps - 2 + interval '1 hour', p_ps - 2 + interval '5 hours',
    p_ps - 1, p_ps - 1 + interval '1 hour', p_ps - 1 + interval '5 hours', p_status, p_skip,
    case when p_locked then '2026-12-01 12:00:00+00'::timestamptz else null end, 1)
  returning id into v_id;
  if p_locked and p_picks is not null then
    insert into private.nl_lock_snapshots (issue_id, revision, picks, locked_at)
    values (v_id, 1, p_picks, '2026-12-01 12:00:00+00');
  end if;
  return v_id;
end $$;

create function pg_temp.pick_row(p_n int, p_letter text) returns jsonb language sql as $$
  select jsonb_build_object('event_id', pg_temp.ev(p_n)::text, 'letter', p_letter, 'rank', 1, 'line', 'x', 'headline', false)
$$;

select pg_temp.clock('2026-12-10 20:00:00+00');
delete from private.nl_issues;

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-UB2-01: no qualifying issue → null; bad kinds/statuses → null
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 no locked weekly → null');

select pg_temp.seed_issue('W-prop', 'weekly', '2026-12-14', '2026-12-21', 'proposed', null, false, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(3,'C')));
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 proposed with picks → null');
delete from private.nl_issues;

select pg_temp.seed_issue('W-plan', 'weekly', '2026-12-14', '2026-12-21', 'planned', null, false, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(3,'C')));
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 planned → null');
delete from private.nl_issues;

select pg_temp.seed_issue('W-skip-bad', 'weekly', '2026-12-14', '2026-12-21', 'skipped', 'owner_skip', true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(3,'C')));
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 skipped owner_skip → null');
update private.nl_issues set skip_reason = 'content_gate' where code = 'W-skip-bad';
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 skipped content_gate → null');
update private.nl_issues set skip_reason = 'thin' where code = 'W-skip-bad';
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 skipped thin → null');
update private.nl_issues set skip_reason = 'owner_not_ok' where code = 'W-skip-bad';
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 skipped owner_not_ok → null');
update private.nl_issues set skip_reason = 'no_sweep' where code = 'W-skip-bad';
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 skipped no_sweep → null');
delete from private.nl_issues;

select pg_temp.seed_issue('W-R1', 'weekly', '2026-12-14', '2026-12-21', 'locked', null, true, true,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(3,'C')));
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 rehearsal → null');
delete from private.nl_issues;

select pg_temp.seed_issue('M-1', 'monthly', '2027-01-01', '2027-02-01', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(3,'C')));
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 monthly → null');
delete from private.nl_issues;

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-UB2-02: locked weekly snapshot, letter order, nl_picks edit, send_off skipped, later period_start wins, week ended
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.seed_issue('W-live', 'weekly', '2026-12-07', '2026-12-14', 'locked', null, true, false,
  jsonb_build_array(
    pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(9,'C'),
    pg_temp.pick_row(10,'D'), pg_temp.pick_row(11,'E')));
select is(jsonb_array_length(public.public_nl_latest_picks() -> 'picks'), 5, 'AC-UB2-02 locked weekly → 5 picks');
select is(
  (select jsonb_agg(k order by k) from jsonb_object_keys((public.public_nl_latest_picks() -> 'picks' -> 0)) k),
  '["all_day","ends_at","free","slug","starts_at","time_known","title","town","venue"]'::jsonb,
  'AC-UB2-02 each pick has exactly the 10 public keys');
select is(
  (select jsonb_agg(p ->> 'slug') from jsonb_array_elements(public.public_nl_latest_picks() -> 'picks') p),
  (select jsonb_agg(e.slug order by sp.p ->> 'letter')
     from private.nl_lock_snapshots s
     join private.nl_issues i on i.id = s.issue_id
     cross join lateral jsonb_array_elements(s.picks) sp(p)
     join public.events e on e.id = (sp.p ->> 'event_id')::uuid
    where i.code = 'W-live'),
  'AC-UB2-02 picks follow snapshot letter order');
insert into private.nl_picks (issue_id, event_id, letter, rank, line, headline)
select i.id, pg_temp.ev(99), 'Z', 99, 'changed', true from private.nl_issues i where i.code = 'W-live';
select is(jsonb_array_length(public.public_nl_latest_picks() -> 'picks'), 5, 'AC-UB2-02 editing nl_picks after lock does not change count');

delete from private.nl_issues;
select pg_temp.seed_issue('W-off', 'weekly', '2026-12-07', '2026-12-14', 'skipped', 'send_off', true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(3,'C')));
select is((public.public_nl_latest_picks() ->> 'period_start'), '2026-12-07', 'AC-UB2-02 skipped send_off returns picks');

delete from private.nl_issues;
select pg_temp.seed_issue('W-old', 'weekly', '2026-12-07', '2026-12-14', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(3,'C')));
select pg_temp.seed_issue('W-new', 'weekly', '2026-12-14', '2026-12-21', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(4,'A'), pg_temp.pick_row(5,'B'), pg_temp.pick_row(6,'C')));
select is((public.public_nl_latest_picks() -> 'picks' -> 0 ->> 'slug'), (select slug from public.events where id = pg_temp.ev(4)),
  'AC-UB2-02 later period_start wins');

delete from private.nl_issues;
select pg_temp.seed_issue('W-ended', 'weekly', '2026-11-30', '2026-12-07', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(3,'C')));
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-02 after week end (period_end not after today Pacific) → null');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-UB2-03: hidden/cancelled/merged drop out; < 3 → null; no forbidden keys in JSON text
-- ---------------------------------------------------------------------------------------------------------------------
delete from private.nl_issues;
select pg_temp.seed_issue('W-filter', 'weekly', '2026-12-14', '2026-12-21', 'locked', null, true, false,
  jsonb_build_array(
    pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(3,'C'),
    pg_temp.pick_row(4,'D'), pg_temp.pick_row(5,'E')));
update public.events set status = 'hidden' where id = pg_temp.ev(4);
update public.events set status = 'cancelled' where id = pg_temp.ev(5);
select is(jsonb_array_length(public.public_nl_latest_picks() -> 'picks'), 3, 'AC-UB2-03 hidden and cancelled drop out; three remain');
update public.events set status = 'hidden' where id = pg_temp.ev(3);
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-03 fewer than 3 published picks → null');

delete from private.nl_issues;
select pg_temp.seed_issue('W-merge', 'weekly', '2026-12-14', '2026-12-21', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(3,'C')));
update public.events set merged_into = pg_temp.ev(1) where id = pg_temp.ev(2);
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-03 merged contributor dropped → null');

delete from private.nl_issues;
select pg_temp.seed_issue('W-clean', 'weekly', '2026-12-14', '2026-12-21', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(3,'C')));
select ok(
  not (public.public_nl_latest_picks()::text ~* '(line|headline|score|reason|email|hash)'),
  'AC-UB2-03 JSON text contains none of line, headline, score, reason, email, hash');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-UB2-04: anon/authenticated EXECUTE; anon still no private tables/functions
-- ---------------------------------------------------------------------------------------------------------------------
select is((select pg_temp.fn_grantees('public.public_nl_latest_picks()'::regprocedure)), 'anon,authenticated',
  'AC-UB2-04 public_nl_latest_picks grantees anon, authenticated');
select ok(pg_temp.v('anon', 'public.public_nl_latest_picks()') not like 'ERR:%', 'AC-UB2-04 anon can call');
select ok(pg_temp.v('authenticated', 'public.public_nl_latest_picks()') not like 'ERR:%', 'AC-UB2-04 authenticated can call');
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relname like 'nl\_%' escape '\'
              and has_table_privilege('anon', c.oid, 'SELECT')), 0, 'AC-UB2-04 anon has no private nl_* table privilege');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and (p.proname like 'nl\_%' escape '\' or p.proname in ('run_newsletter', 'run_newsletter_send'))
              and has_function_privilege('anon', p.oid, 'EXECUTE')), 0, 'AC-UB2-04 anon cannot execute private newsletter functions');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-UB2-05 (re-run): migration twice is a no-op (function body + grants identical)
-- RERUN-BODY: paste supabase/migrations/20261210000100_newsletter_public_picks.sql between $mig$ tags.
-- ---------------------------------------------------------------------------------------------------------------------
create temp table _ub2_mig as select $mig$
-- RERUN-BODY: implementer pastes 20261210000100_newsletter_public_picks.sql here
$mig$::text as body;
select ok(position('RERUN-BODY' in (select body from _ub2_mig)) = 0, 'AC-UB2-05 migration body pasted (placeholder gone)');
create temp table _ub2_snap as select
  md5(pg_get_functiondef('public.public_nl_latest_picks()'::regprocedure)) as def,
  (select pg_temp.fn_grantees('public.public_nl_latest_picks()'::regprocedure)) as grants;
select is(case when position('RERUN-BODY' in (select body from _ub2_mig)) = 0 then pg_temp.x((select body from _ub2_mig)) else 'placeholder' end,
  'OK', 'AC-UB2-05 first re-apply runs');
select is((select def from _ub2_snap) = md5(pg_get_functiondef('public.public_nl_latest_picks()'::regprocedure)), true,
  'AC-UB2-05 first re-apply leaves function definition identical');
select is((select grants from _ub2_snap) = pg_temp.fn_grantees('public.public_nl_latest_picks()'::regprocedure), true,
  'AC-UB2-05 first re-apply leaves grants identical');
select is(pg_temp.x((select body from _ub2_mig)), 'OK', 'AC-UB2-05 second re-apply runs');
select is((select def from _ub2_snap) = md5(pg_get_functiondef('public.public_nl_latest_picks()'::regprocedure)), true,
  'AC-UB2-05 second re-apply leaves function definition identical');

select * from finish();
rollback;