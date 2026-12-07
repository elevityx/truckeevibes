-- Takedown gone pages (#216, Spec Amendment 8.1). Written FIRST (TDD): fails until 20261207000600_takedown_gone.sql lands.
-- Census: 01_acl (anon/authenticated allowlists), 28_geocode_expiry (EXECUTE grant count), 50/51/52 re-run grant blocks.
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

-- helpers from 51 (minimal fixture path)
create function pg_temp.d(p_n int) returns date language sql as $$ select (now() at time zone 'America/Los_Angeles')::date + p_n $$;
create function pg_temp.at(p_n int, p_hhmm text) returns timestamptz language sql as $$
  select (pg_temp.d(p_n) + p_hhmm::time) at time zone 'America/Los_Angeles' $$;
create function pg_temp.iso(p_n int, p_hhmm text, p_plus int default 0) returns text language sql as $$
  select to_char((pg_temp.at(p_n, p_hhmm) + make_interval(mins => p_plus)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') $$;
create temp table ids (k text primary key, id uuid);
create function pg_temp.id(p text) returns uuid language sql as $$ select id from pg_temp.ids where k = p $$;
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
  update public.source_events set missing_runs = 0 where source_id = src.id and source_status = 'live';
  perform private.cluster_and_publish(500);
end $$;
create function pg_temp.ev(p_slug text, p_key text) returns uuid language sql as $$
  select se.cluster_id from public.source_events se join public.sources s on s.id = se.source_id where s.slug = p_slug and se.external_key = p_key
$$;
create function pg_temp.vi(p_i int) returns jsonb language sql as $$
  select jsonb_build_object('name', 'Td53 Venue', 'addr', '10069 Bridge St, Truckee, CA 96161', 'lat', 39.3291704, 'lng', -120.1843897) $$;
create function pg_temp.mksrc(p_slug text) returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, trust, enabled, cadence,
      ingest_disposition, allowed_methods, terms_url, terms_hash, terms_reviewed_by, terms_reviewed_at, terms_recheck_at)
    values (p_slug, 'Td53 Source', 'https://www.td53.example.test/', array['td53.example.test'], 'ics', 'organizer', 'auto', true, '24h',
            'permitted', array['feed'], 'https://example.test/terms', repeat('a', 64), 'test', now(), now() + interval '30 days')
    returning id into v_id;
  insert into pg_temp.ids values ('src:' || p_slug, v_id);
  return v_id;
end $$;
create function pg_temp.putx(p_name text, p_title text, p_day int) returns uuid language plpgsql as $$
declare v jsonb := pg_temp.vi(1); it jsonb; v_id uuid;
begin
  it := pg_temp.item(p_name || '#', p_title, pg_temp.iso(p_day, '19:00'), pg_temp.iso(p_day, '19:00', 120), v ->> 'name', v ->> 'addr',
                     (v ->> 'lat')::double precision, (v ->> 'lng')::double precision);
  perform pg_temp.apply('td-53-gone', it);
  v_id := pg_temp.ev('td-53-gone', p_name || '#');
  insert into pg_temp.ids values (p_name, v_id) on conflict (k) do update set id = excluded.id;
  return v_id;
end $$;
create function pg_temp.mk(p_n int) returns text language sql as $$
  select 'm-20261207T' || lpad(p_n::text, 9, '0') || 'Z-' || lpad(to_hex((p_n % 256)::int), 16, '0') $$;
create function pg_temp.pl(p_n int) returns jsonb language sql as $$
  select jsonb_build_object('msg_key', pg_temp.mk(p_n), 'received_at', to_char((now() - interval '1 hour') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'envelope_from', 's' || p_n || '@example.org', 'header_from', 's' || p_n || '@example.org', 'from_domain', 'example.org',
    'message_id', '<gone' || p_n || '@example.org>', 'subject', 'remove', 'body_text', 'remove', 'has_attachments', false, 'truncated', false,
    'legal', false, 'links', '[]'::jsonb) $$;
create function pg_temp.rid(p_n int) returns bigint language plpgsql as $$
declare r bigint;
begin select id into r from private.takedown_requests where msg_key = pg_temp.mk(p_n); return r;
exception when others then return null; end $$;
create function pg_temp.ing(p_n int) returns void language sql as $$
  select pg_temp.v('postgres', format('private.takedown_ingest(%L::jsonb)', pg_temp.pl(p_n)::text)) $$;
create function pg_temp.slug(p_name text) returns text language sql as $$ select e.slug from public.events e where e.id = pg_temp.id(p_name) $$;
create function pg_temp.gone_slugs() returns text language sql as $$
  select coalesce(string_agg(g.slug, ',' order by g.slug), '') from public.list_gone_pages() g $$;
create function pg_temp.has_gone(p_slug text) returns boolean language sql as $$
  select exists (select 1 from public.list_gone_pages() g where g.slug = p_slug) $$;
create function pg_temp.domerge() returns void language plpgsql as $$
declare v uuid;
begin
  v := private.merge_events(pg_temp.id('surv'), pg_temp.id('loser'), 'rule:dedupe_guard', 't53 merge');
  insert into pg_temp.ids values ('root', v) on conflict (k) do update set id = excluded.id;
end $$;
create function pg_temp.merged_loser_slug() returns text language sql as $$
  select e.slug from public.events e where e.id in (pg_temp.id('surv'), pg_temp.id('loser')) and e.merged_into is not null limit 1 $$;

select ok(to_regprocedure('public.list_gone_pages()') is not null, '#216 list_gone_pages exists');
select pg_temp.eq($$has_function_privilege('anon', 'public.list_gone_pages()', 'EXECUTE')$$, 'true', '#216 anon can execute list_gone_pages()');
select pg_temp.eq($$has_function_privilege('authenticated', 'public.list_gone_pages()', 'EXECUTE')$$, 'true', '#216 authenticated can execute list_gone_pages()');
select pg_temp.eq($$has_function_privilege('service_role', 'public.list_gone_pages()', 'EXECUTE')$$, 'false', '#216 service_role cannot execute list_gone_pages()');

select pg_temp.mksrc('td-53-gone');

-- merged loser excluded (run before other hides so fixture state stays local)
select pg_temp.putx('surv', 'Merge Survivor Show', 45);
select pg_temp.putx('loser', 'Merge Loser Show', 45);
-- merge_events picks survivor by export/created_at; takedown_hide follows merged_into, so hide the returned root id.
select is(pg_temp.x('postgres', 'select pg_temp.domerge()'), 'OK', 'fixture: loser merged into survivor');
select pg_temp.ing(9004);
select is(pg_temp.v('postgres', format('private.takedown_hide(%s, array[%L::uuid], ''owner'')', pg_temp.rid(9004), pg_temp.id('root'))) like '%"result": "ok"%', true, 'fixture: hide merge root');
select is(pg_temp.has_gone(pg_temp.slug('root')), true, '#216 survivor slug is listed');
select is(pg_temp.has_gone(pg_temp.merged_loser_slug()), false, '#216 merged loser slug is excluded');

select pg_temp.putx('gone_ok', 'Gone Listed Marmot', 40);
select pg_temp.ing(1);
select is(pg_temp.v('postgres', format('private.takedown_hide(%s, array[%L::uuid], ''owner'')', pg_temp.rid(1), pg_temp.id('gone_ok'))) like '%"result": "ok"%', true,
  '#216 takedown_hide -> slug listed');
select is(pg_temp.has_gone(pg_temp.slug('gone_ok')), true, '#216 the hidden slug is in list_gone_pages()');

select pg_temp.putx('gone_undo', 'Gone Undo Parade', 41);
select pg_temp.ing(2);
select is(pg_temp.v('postgres', format('private.takedown_hide(%s, array[%L::uuid], ''owner'')', pg_temp.rid(2), pg_temp.id('gone_undo'))) like '%"result": "ok"%', true, 'fixture: second hide');
select is(pg_temp.has_gone(pg_temp.slug('gone_undo')), true, 'fixture: listed before undo');
select is(pg_temp.v('postgres', format('private.takedown_undo(%s, ''owner'')', pg_temp.rid(2))) like '%"reverted": 1%', true, '#216 undo removes from gone');
select is(pg_temp.has_gone(pg_temp.slug('gone_undo')), false, '#216 after takedown_undo the slug is not listed');

select pg_temp.putx('admin_h', 'Admin Hidden Fox', 42);
update public.events set status = 'hidden', status_by_admin = true, reject_reason = 'admin' where id = pg_temp.id('admin_h');
insert into public.event_changes (event_id, field, old_value, new_value, decided_by) values (pg_temp.id('admin_h'), 'status', '"published"', '"hidden"', 'admin:e1500000-0000-4000-a000-000000000001');
select is(pg_temp.has_gone(pg_temp.slug('admin_h')), false, '#216 admin-hidden event is not listed');

select pg_temp.putx('auto_h', 'Autopilot Dup Jazz', 43);
update public.events set status = 'hidden', status_by_admin = true, reject_reason = 'autopilot_dup' where id = pg_temp.id('auto_h');
insert into public.event_changes (event_id, field, old_value, new_value, decided_by) values (pg_temp.id('auto_h'), 'status', '"published"', '"hidden"', 'rule:autopilot_dup');
select is(pg_temp.has_gone(pg_temp.slug('auto_h')), false, '#216 autopilot_dup-hidden event is not listed');

insert into pg_temp.ids values ('never_pub', 'a1000000-0000-4000-8000-000000000099'::uuid);
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, ends_at, all_day, time_known, start_day, status,
    published_at, status_by_admin, price_kind, age, origin)
  select pg_temp.id('never_pub'), (select id from public.regions limit 1), 'never-pub-gala-aa0998', 'Never Published Gala', 'never published gala',
    'Details on the organizer''s site.', pg_temp.at(44, '19:00'), pg_temp.at(44, '19:00') + interval '2 hours', false, true, pg_temp.d(44), 'hidden', null, true, 'unknown', 'unknown', 'ingest';
insert into public.event_changes (event_id, field, old_value, new_value, decided_by) values (pg_temp.id('never_pub'), 'status', '"pending"', '"hidden"', 'rule:takedown_hide');
select is(pg_temp.has_gone('never-pub-gala-aa0998'), false, '#216 never-published hidden event is not listed');

select is(pg_temp.v('anon', $$coalesce((select count(*)::text from public.list_gone_pages()), '0')$$), '2', '#216 anon can call list_gone_pages() (gone_ok and surv)');

-- re-run: whole migration body (Learnings: paste entire migration)
create temp table _tg_mig as select $mig$
-- Takedown #216: public.list_gone_pages() for build-time /removed/ redirects (Amendment 8.1).
-- Idempotent: create or replace function + canonical grant block from 20261207000500_grants_after_categories_main.sql.

create or replace function public.list_gone_pages()
returns table(slug text)
language sql stable security definer set search_path = '' as $$
  select e.slug
    from public.events e
   where e.merged_into is null
     and e.status = 'hidden'
     and e.published_at is not null
     and e.slug ~ '^[a-z0-9-]{3,60}-[a-z0-9]{6}$'
     and (
       select c.decided_by
         from public.event_changes c
        where c.event_id = e.id and c.field = 'status'
        order by c.at desc, c.id desc
        limit 1
     ) in ('rule:takedown_hide', 'rule:takedown_stop')
   order by e.slug
$$;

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
grant execute on function public.list_gone_pages() to anon, authenticated;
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
$mig$::text as body;
select ok(position('RERUN-BODY' in (select body from _tg_mig)) = 0, '#216 whole migration body pasted (placeholder gone)');
create temp table _tg_snap as select
  pg_temp.gone_slugs() as slugs,
  (select md5(string_agg(pg_get_functiondef(p.oid), '|' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'list_gone_pages') as def;
select is(case when position('RERUN-BODY' in (select body from _tg_mig)) = 0 then pg_temp.x('postgres', (select body from _tg_mig)) else 'placeholder not replaced' end,
  'OK', '#216 migration re-runs without error');
select is((select slugs from _tg_snap), pg_temp.gone_slugs(), '#216 re-run leaves gone slugs unchanged');
select is((select def from _tg_snap) = (select md5(pg_get_functiondef('public.list_gone_pages()'::regprocedure))), true, '#216 re-run leaves list_gone_pages() definition byte-identical');

select * from finish();
rollback;