-- Amendment UI-B2 (§16.22): public_nl_latest_picks — AC-UB2-01..05.
-- Fails until supabase/migrations/20261210000100_newsletter_public_picks.sql lands.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

\ir fixtures/nl_events.sql

create function pg_temp.ctx(p_ctx text) returns void language plpgsql as $$
begin
  if p_ctx = 'authenticated' then
    perform set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'is_anonymous', false)::text, true);
    perform set_config('role', 'authenticated', true);
  elsif p_ctx in ('anon', 'service_role') then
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
  elsif not p_locked and p_picks is not null then
    insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, headline, score, reason)
    select v_id, (sp.p ->> 'event_id')::uuid, sp.p ->> 'letter', 1, 'draft only', 'owner', 'editorial', 'owner', false, 1, 'test'
      from jsonb_array_elements(p_picks) sp(p);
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

select pg_temp.seed_issue('W-2026-12-21', 'weekly', '2026-12-21', '2026-12-28', 'proposed', null, false, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C')));
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 proposed with picks → null');
delete from private.nl_issues;

select pg_temp.seed_issue('W-2026-12-28', 'weekly', '2026-12-28', '2027-01-04', 'planned', null, false, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C')));
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 planned → null');
delete from private.nl_issues;

select pg_temp.seed_issue('W-2026-12-14', 'weekly', '2026-12-14', '2026-12-21', 'skipped', 'owner_skip', true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C')));
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 skipped owner_skip → null');
update private.nl_issues set skip_reason = 'content_gate' where code = 'W-2026-12-14';
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 skipped content_gate → null');
update private.nl_issues set skip_reason = 'thin' where code = 'W-2026-12-14';
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 skipped thin → null');
update private.nl_issues set skip_reason = 'owner_not_ok' where code = 'W-2026-12-14';
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 skipped owner_not_ok → null');
update private.nl_issues set skip_reason = 'no_sweep' where code = 'W-2026-12-14';
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 skipped no_sweep → null');
delete from private.nl_issues;

select pg_temp.seed_issue('W-2026-12-14-R1', 'weekly', '2026-12-14', '2026-12-21', 'locked', null, true, true,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C')));
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 rehearsal → null');
delete from private.nl_issues;

select pg_temp.seed_issue('M-2027-01', 'monthly', '2027-01-01', '2027-02-01', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C')));
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-01 monthly → null');
delete from private.nl_issues;

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-UB2-02: locked weekly snapshot, letter order, nl_picks edit, send_off skipped, later period_start wins, week ended
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.seed_issue('W-2026-12-07', 'weekly', '2026-12-07', '2026-12-14', 'locked', null, true, false,
  jsonb_build_array(
    pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C'),
    pg_temp.pick_row(11,'D'), pg_temp.pick_row(12,'E')));
select is(jsonb_array_length(public.public_nl_latest_picks() -> 'picks'), 5, 'AC-UB2-02 locked weekly → 5 picks');
select is(
  (select jsonb_agg(k order by k) from jsonb_object_keys((public.public_nl_latest_picks() -> 'picks' -> 0)) k),
  '["all_day","ends_at","free","slug","starts_at","time_known","title","town","venue"]'::jsonb,
  'AC-UB2-02 each pick has exactly the 9 public keys');
select ok(
  (select bool_and(cardinality(array(SELECT jsonb_object_keys(p))) = 9)
     from jsonb_array_elements(public.public_nl_latest_picks() -> 'picks') p),
  'AC-UB2-02 every pick object has exactly 9 keys');
select is(
  (select jsonb_agg(k order by k) from jsonb_object_keys(public.public_nl_latest_picks()) k),
  '["period_end","period_start","picks"]'::jsonb,
  'AC-UB2-02 response envelope has exactly period_start, period_end, picks');
select is(
  (select jsonb_agg(p ->> 'slug') from jsonb_array_elements(public.public_nl_latest_picks() -> 'picks') p),
  (select jsonb_agg(e.slug order by sp.p ->> 'letter')
     from private.nl_lock_snapshots s
     join private.nl_issues i on i.id = s.issue_id
     cross join lateral jsonb_array_elements(s.picks) sp(p)
     join public.events e on e.id = (sp.p ->> 'event_id')::uuid
    where i.code = 'W-2026-12-07'),
  'AC-UB2-02 picks follow snapshot letter order');
create temp table _ub2_before as select public.public_nl_latest_picks() as body;
insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, headline, score, reason)
select i.id, pg_temp.ev(8), 'L', 8, 'Changed line text.', 'owner', 'editorial', 'owner', false, 1, 'test'
  from private.nl_issues i where i.code = 'W-2026-12-07';
select is(public.public_nl_latest_picks(), (select body from _ub2_before),
  'AC-UB2-02 editing nl_picks after lock does not change the response');

delete from private.nl_issues;
select pg_temp.seed_issue('W-2026-12-21', 'weekly', '2026-12-21', '2026-12-28', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(1,'C'), pg_temp.pick_row(2,'A'), pg_temp.pick_row(10,'B')));
select is(
  (select jsonb_agg(p ->> 'slug') from jsonb_array_elements(public.public_nl_latest_picks() -> 'picks') p),
  (select jsonb_agg(slug order by letter) from (
     select e.slug, sp.p ->> 'letter' as letter
       from private.nl_lock_snapshots s
       join private.nl_issues i on i.id = s.issue_id
       cross join lateral jsonb_array_elements(s.picks) sp(p)
       join public.events e on e.id = (sp.p ->> 'event_id')::uuid
      where i.code = 'W-2026-12-21') x),
  'AC-UB2-02 snapshot letters returned in letter order');
delete from private.nl_issues;
select pg_temp.seed_issue('W-2026-12-07', 'weekly', '2026-12-07', '2026-12-14', 'skipped', 'send_off', true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C')));
select is((public.public_nl_latest_picks() ->> 'period_start'), '2026-12-07', 'AC-UB2-02 skipped send_off returns picks');

delete from private.nl_issues;
select pg_temp.seed_issue('W-2026-12-07', 'weekly', '2026-12-07', '2026-12-14', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C')));
select pg_temp.seed_issue('W-2026-12-14', 'weekly', '2026-12-14', '2026-12-21', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(4,'A'), pg_temp.pick_row(5,'B'), pg_temp.pick_row(6,'C')));
select is((public.public_nl_latest_picks() -> 'picks' -> 0 ->> 'slug'), (select slug from public.events where id = pg_temp.ev(4)),
  'AC-UB2-02 later period_start wins');

delete from private.nl_issues;
select pg_temp.seed_issue('W-2026-11-30', 'weekly', '2026-11-30', '2026-12-07', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C')));
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-02 after week end (period_end not after today Pacific) → null');

delete from private.nl_issues;
select pg_temp.seed_issue('W-2026-12-07', 'weekly', '2026-12-07', '2026-12-14', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C')));
select pg_temp.clock('2026-12-14 07:59:00+00');
select ok(public.public_nl_latest_picks() is not null, 'AC-UB2-02 Pacific day before period_end still returns picks');
select pg_temp.clock('2026-12-14 08:00:00+00');
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-02 period_end equals today Pacific → null');
select pg_temp.clock('2026-12-10 20:00:00+00');

delete from private.nl_issues;
select pg_temp.seed_issue('W-2026-12-14', 'weekly', '2026-12-14', '2026-12-21', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C')));
select ok(public.public_nl_latest_picks() is not null, 'AC-UB2-02 locked_at set baseline');
update private.nl_issues set locked_at = null where code = 'W-2026-12-14';
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-02 locked_at null → null');

insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, venue_id, area,
  status, published_at, featured, price_kind, series_id)
select pg_temp.ev(20), r.id, 'nl-ev-000020', 'Unstamped show',
  private.normalize_title('Unstamped show'),
  'Nl fixture.', '2026-12-12 18:00:00+00', true, '2026-12-12',
  'a1500000-0000-4000-8000-000000000010', 'truckee', 'published', null, false, 'paid', null
  from public.regions r where r.slug = 'truckee'
on conflict (id) do nothing;
delete from private.nl_issues;
select pg_temp.seed_issue('W-2026-12-14', 'weekly', '2026-12-14', '2026-12-21', 'locked', null, true, false,
  jsonb_build_array(
    pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C'), pg_temp.pick_row(20,'D')));
select is(jsonb_array_length(public.public_nl_latest_picks() -> 'picks'), 3, 'AC-UB2-02 published_at null in snapshot is excluded');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-UB2-03: hidden/cancelled/merged drop out; < 3 → null; no forbidden keys in JSON text
-- ---------------------------------------------------------------------------------------------------------------------
delete from private.nl_issues;
select pg_temp.seed_issue('W-2026-12-14', 'weekly', '2026-12-14', '2026-12-21', 'locked', null, true, false,
  jsonb_build_array(
    pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C'),
    pg_temp.pick_row(11,'D'), pg_temp.pick_row(12,'E')));
select is(jsonb_array_length(public.public_nl_latest_picks() -> 'picks'), 5, 'AC-UB2-03 baseline five picks');
update public.events set status = 'hidden' where id = pg_temp.ev(11);
update public.events set status = 'cancelled' where id = pg_temp.ev(12);
select is(jsonb_array_length(public.public_nl_latest_picks() -> 'picks'), 3, 'AC-UB2-03 hidden and cancelled drop out; three remain');
update public.events set status = 'hidden' where id = pg_temp.ev(10);
select pg_temp.eq('public.public_nl_latest_picks()', '<null>', 'AC-UB2-03 fewer than 3 published picks → null');

delete from private.nl_issues;
update public.events set status = 'published', merged_into = null
 where id in (pg_temp.ev(2), pg_temp.ev(10), pg_temp.ev(11), pg_temp.ev(12));
select pg_temp.seed_issue('W-2026-12-21', 'weekly', '2026-12-21', '2026-12-28', 'locked', null, true, false,
  jsonb_build_array(
    pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(10,'C'),
    pg_temp.pick_row(11,'D'), pg_temp.pick_row(12,'E')));
select is(jsonb_array_length(public.public_nl_latest_picks() -> 'picks'), 5, 'AC-UB2-03 baseline five picks before merge');
update public.events set merged_into = pg_temp.ev(1) where id = pg_temp.ev(2);
select is(jsonb_array_length(public.public_nl_latest_picks() -> 'picks'), 4, 'AC-UB2-03 merged contributor dropped');

delete from private.nl_issues;
update public.events set merged_into = null, status = 'published', published_at = '2026-12-01 12:00:00+00'
 where id in (pg_temp.ev(2), pg_temp.ev(10), pg_temp.ev(11), pg_temp.ev(12));
select pg_temp.seed_issue('W-2026-12-21', 'weekly', '2026-12-21', '2026-12-28', 'locked', null, true, false,
  jsonb_build_array(pg_temp.pick_row(1,'A'), pg_temp.pick_row(2,'B'), pg_temp.pick_row(11,'C')));
select ok(
  coalesce((select bool_and(not (p ?| array['line', 'headline', 'score', 'reason', 'email', 'hash']))
     from jsonb_array_elements(public.public_nl_latest_picks() -> 'picks') p), false),
  'AC-UB2-03 pick objects have none of line, headline, score, reason, email, hash');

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
create temp table _ub2_mig as select $mig$
-- Amendment UI-B2 (§16.22): public read of the latest locked weekly picks for the signup card.
-- Idempotent: create or replace + cumulative grant block from 20261209000300_takedown_gone.sql.

create or replace function public.public_nl_latest_picks() returns jsonb
language sql stable security definer set search_path = '' as $$
  with issue as (
    select i.*
      from private.nl_issues i
     where i.kind = 'weekly'
       and not i.rehearsal
       and i.locked_at is not null
       and (
         i.status in ('locked', 'sending', 'sent')
         or (i.status = 'skipped' and i.skip_reason in ('send_off', 'late', 'no_audience', 'none_delivered'))
       )
       and i.period_end > (private.nl_now() at time zone 'America/Los_Angeles')::date
     order by i.period_start desc
     limit 1
  ),
  expanded as (
    select i.period_start, i.period_end, e.slug, e.title, e.starts_at, e.ends_at, e.all_day, e.time_known, v.name as venue,
           v.town, (e.price_kind = 'free') as free, sp.p ->> 'letter' as letter,
           row_number() over (order by sp.p ->> 'letter') as rn
      from issue i
      join private.nl_lock_snapshots s on s.issue_id = i.id
      cross join lateral jsonb_array_elements(s.picks) sp(p)
      join public.events e on e.id = (sp.p ->> 'event_id')::uuid
      left join public.venues v on v.id = e.venue_id
     where e.status = 'published'
       and e.merged_into is null
       and e.published_at is not null
  ),
  picked as (
    select period_start, period_end,
      jsonb_agg(jsonb_build_object(
        'slug', slug,
        'title', title,
        'starts_at', starts_at,
        'ends_at', ends_at,
        'all_day', all_day,
        'time_known', time_known,
        'venue', venue,
        'town', town,
        'free', free
      ) order by letter) as picks
      from expanded
     where rn <= 12
     group by period_start, period_end
    having count(*) >= 3
  )
  select (select jsonb_build_object('period_start', period_start, 'period_end', period_end, 'picks', picks) from picked limit 1)
$$;

revoke all on function public.public_nl_latest_picks() from public, anon, authenticated, service_role;

revoke all on all tables    in schema public, private from service_role;
revoke all on all sequences in schema public, private from service_role;
revoke execute on all functions in schema public  from public, anon, authenticated, service_role;
revoke execute on all functions in schema private from public, anon, authenticated, service_role;

grant execute on function public.list_sources_public() to anon, authenticated;
grant execute on function public.list_events(integer) to anon, authenticated;
grant execute on function public.admin_whoami() to authenticated;
grant execute on function public.admin_set_source_enabled(text, boolean) to authenticated;
grant execute on function public.admin_list_sources() to authenticated;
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
grant execute on function public.public_nl_latest_picks() to anon, authenticated;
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
grant execute on function public.list_regular_nights() to anon, authenticated;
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