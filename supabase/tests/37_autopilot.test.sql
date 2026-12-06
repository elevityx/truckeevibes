-- Vibes Autopilot M1 (Spec_Vibes_Autopilot §M1, AC-M1-01..13). Failing-first: no autopilot object exists until
-- 20261201000100_autopilot.sql lands. Transaction time is constant in this file, so every decision lands on one Pacific "today":
-- the caps and the undo see every decision made above them, and a "later" change is written with an explicit later `at`.
-- Every statement that names a new object runs through pg_temp.v / pg_temp.x, so a missing object fails assertions, never the file.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------------------------------
-- Shared helpers (copied verbatim from 10_ingest_grants.test.sql:12-112; pgTAP files cannot include).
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
create function pg_temp.eq(p_expr text, p_expected text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), p_expected, p_desc) $$;
create function pg_temp.t(p_expr text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), 'true', p_desc) $$;
create function pg_temp.jb(p_t text) returns jsonb language plpgsql as $$
begin return p_t::jsonb; exception when others then return null; end $$;
create function pg_temp.mk_admin() returns void language plpgsql as $$
begin
  insert into auth.users (id, aud, role, email)
    select ('e1500000-0000-4000-a000-00000000000' || n)::uuid, 'authenticated', 'authenticated', 'm1fx' || n || '@example.test'
      from generate_series(1, 2) n on conflict do nothing;
  insert into public.admins (user_id, note) values ('e1500000-0000-4000-a000-000000000001', 'm1 test') on conflict do nothing;
end $$;
-- an enabled, permitted, evidenced source (the gate allows it); trust/class as asked
create function pg_temp.mk_source(p_slug text, p_class text default 'organizer', p_trust text default 'review',
                                  p_hosts text[] default array['example.test'], p_cadence text default '24h') returns uuid
language plpgsql as $$
declare v_id uuid;
begin
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, trust, enabled, cadence,
      ingest_disposition, allowed_methods, terms_url, terms_hash, terms_reviewed_by, terms_reviewed_at, terms_recheck_at)
    values (p_slug, 'Src ' || p_slug, 'https://example.test/' || p_slug, p_hosts, 'ics', p_class::public.source_class,
            p_trust::public.source_trust, true, p_cadence, 'permitted', array['feed'], 'https://example.test/terms',
            repeat('a', 64), 'test', now(), now() + interval '30 days')
    returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Autopilot helpers
-- ---------------------------------------------------------------------------------------------------------------------
-- an event `p_days` Pacific days from today at 19:00, one contributor from p_src (none when p_src is null) and an open event card
create function pg_temp.mk_event(p_title text, p_status text default 'pending', p_url text default 'https://example.test/e',
                                 p_days int default 5, p_src text default 'ap-src', p_card boolean default true,
                                 p_reason text default null) returns uuid
language plpgsql as $$
declare v_id uuid; v_src uuid := (select s.id from public.sources s where s.slug = p_src);
        v_day date := (now() at time zone 'America/Los_Angeles')::date + p_days;
begin
  insert into public.events (region_id, title, summary, starts_at, time_known, status, reject_reason, organizer_url, published_at)
    values (private.region_id(), p_title, 'Synthetic summary for ' || p_title, (v_day + time '19:00') at time zone 'America/Los_Angeles', true,
            p_status::public.event_status, p_reason, p_url, case when p_status = 'published' then now() - interval '1 day' end)
    returning id into v_id;
  if v_src is not null then
    insert into public.source_events (source_id, external_key, facts, content_hash, title, normalized_title, starts_at, all_day, time_known,
                                      start_day, cluster_id, needs_cluster, url)
      values (v_src, 'ap37-' || v_id::text, '{}', 'x', p_title, '', (v_day + time '19:00') at time zone 'America/Los_Angeles', false, true,
              v_day, v_id, false, p_url);
  end if;
  if p_card then
    insert into public.review_cards (kind, event_id, source_id) values ('event', v_id, v_src);
  end if;
  return v_id;
end $$;
create function pg_temp.eid(p_title text) returns uuid language sql as $$
  select e.id from public.events e where e.title = p_title $$;
-- an open possible_duplicate card between two events (by title)
create function pg_temp.mk_dup(p_a text, p_b text) returns uuid language sql as $$
  insert into public.review_cards (kind, event_id, other_event_id, source_id)
    values ('possible_duplicate', pg_temp.eid(p_a), pg_temp.eid(p_b), (select s.id from public.sources s where s.slug = 'ap-src'))
  returning id $$;
-- one decision as postgres (the runner's role); returns the code or the ERR text
create function pg_temp.d(p_target text, p_id uuid, p_action text, p_rule text) returns text language sql as $$
  select pg_temp.v('postgres', format('private.autopilot_decide(%L, %L::uuid, %L, %L)', p_target, p_id, p_action, p_rule)) $$;
create function pg_temp.de(p_title text, p_action text, p_rule text) returns text language sql as $$
  select pg_temp.d('event', pg_temp.eid(p_title), p_action, p_rule) $$;
-- status | status_by_admin | reject_reason | published_at set
create function pg_temp.st(p_title text) returns text language sql as $$
  select coalesce((select e.status::text || '|' || e.status_by_admin::text || '|' || coalesce(e.reject_reason, '-') || '|'
                          || (e.published_at is not null)::text
                     from public.events e where e.title = p_title), '<none>') $$;
-- the event's card: status | decision
create function pg_temp.ecard(p_title text) returns text language sql as $$
  select coalesce((select c.status || '|' || coalesce(c.decision, '-') from public.review_cards c
                    where c.event_id = pg_temp.eid(p_title) and c.kind = 'event' order by c.created_at desc, c.id limit 1), '<none>') $$;
create function pg_temp.card(p_id uuid) returns text language sql as $$
  select coalesce((select c.status || '|' || coalesce(c.decision, '-') from public.review_cards c where c.id = p_id), '<none>') $$;
-- the newest status journal row: decided_by:old>new
create function pg_temp.jlast(p_title text) returns text language sql as $$
  select coalesce((select ec.decided_by || ':' || (ec.old_value #>> '{}') || '>' || (ec.new_value #>> '{}') from public.event_changes ec
                    where ec.event_id = pg_temp.eid(p_title) and ec.field = 'status' order by ec.at desc, ec.id desc limit 1), '<none>') $$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'America/Los_Angeles')::date $$;
-- the newest pg_net request body (jsonb text) and the queue size
create function pg_temp.last_body() returns text language sql as $$
  select coalesce((select convert_from(r.body, 'UTF8')::jsonb::text from net.http_request_queue r order by r.id desc limit 1), '<none>') $$;

-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.mk_admin();
select pg_temp.mk_source('ap-src', 'organizer', 'review');
select pg_temp.mk_source('ap-cap', 'venue', 'review');
select pg_temp.mk_source('ap-held', 'organizer', 'auto');
delete from vault.secrets where name in ('project_url', 'notify_function_url', 'notify_cron_secret');

-- AC-M1-01: the switch row and the three tables ----------------------------------------------------------------------
select pg_temp.eq($$(select string_agg(id::text || '|' || enabled::text || '|' || mode || '|' || changed_by, ',') from private.autopilot_control)$$,
  'true|false|dry_run|migration', 'AC-M1-01 fresh reset: exactly one control row, enabled=false, mode=dry_run, changed_by migration');
select ok(pg_temp.x('postgres', $$insert into private.autopilot_control (id) values (false)$$) like 'ERR:23514%', 'AC-M1-01 the control row id must be true (one-row table)');
select ok(pg_temp.x('postgres', $$insert into private.autopilot_control (id) values (true)$$) like 'ERR:23505%', 'AC-M1-01 ... so a second row is a duplicate key');
select pg_temp.eq($$(select string_agg(c.relname || ':' || c.relrowsecurity::text || ':' || c.relforcerowsecurity::text, ',' order by c.relname)
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'private' and c.relname in ('autopilot_control', 'autopilot_reports', 'autopilot_log') and c.relkind = 'r')$$,
  'autopilot_control:true:true,autopilot_log:true:true,autopilot_reports:true:true', 'AC-M1-01 the 3 tables exist with RLS enabled and forced');
select pg_temp.eq($$(select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
     cross join (values ('anon'), ('authenticated'), ('service_role')) r(role)
     cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
    where n.nspname = 'private' and c.relname in ('autopilot_control', 'autopilot_reports', 'autopilot_log') and has_table_privilege(r.role, c.oid, p.priv))$$,
  '0', 'AC-M1-01 ... and no table privilege for anon, authenticated or service_role');
select pg_temp.eq($$(select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
     cross join (values ('anon'), ('authenticated'), ('service_role')) r(role) cross join (values ('USAGE'), ('SELECT'), ('UPDATE')) p(priv)
    where n.nspname = 'private' and c.relkind = 'S' and c.relname like 'autopilot%' and has_sequence_privilege(r.role, c.oid, p.priv))$$,
  '0', 'AC-M1-01 ... and no privilege on their identity sequences');
select ok(pg_temp.x('service_role', $$select * from private.autopilot_control$$) like 'ERR:42501%', 'AC-M1-01 service_role cannot read the switch row directly');

-- step 2: set_autopilot ---------------------------------------------------------------------------------------------------
select pg_temp.eq($$(select (j ->> 'enabled') || '|' || (j ->> 'mode') || '|' || coalesce(j ->> 'reason', '-') || '|' || (j ->> 'changed_by')
     from (select private.set_autopilot(true, null, 'pgTAP on', 'conductor') as j) q)$$,
  'true|dry_run|pgTAP on|conductor', 'set_autopilot: a null mode keeps the mode and the call returns the row');
select ok(pg_temp.v('postgres', $$private.set_autopilot(true, 'turbo', null, 'conductor')$$) like 'ERR:22023%', 'set_autopilot: a bad mode -> 22023');
select ok(pg_temp.v('postgres', $$private.set_autopilot(true, 'live', null, 'stranger')$$) like 'ERR:22023%', 'set_autopilot: a bad changed_by -> 22023');
select ok(pg_temp.v('postgres', $$private.set_autopilot(null, 'live', null, 'conductor')$$) like 'ERR:22023%', 'set_autopilot: a null enabled -> 22023');
select ok(pg_temp.v('postgres', $$private.set_autopilot(false, null, repeat('r', 201), 'cc')$$) like 'ERR:22023%', 'set_autopilot: a 201-char reason -> 22023');
select pg_temp.eq($$(select enabled::text || '|' || mode || '|' || changed_by from private.autopilot_control)$$, 'true|dry_run|conductor', '... refused calls change nothing');
select pg_temp.eq($$(select private.set_autopilot(false, null, null, 'migration') ->> 'enabled')$$, 'false', 'set_autopilot: back off (fresh-reset state for AC-M1-03)');

-- AC-M1-02: routines and grants -----------------------------------------------------------------------------------------
select pg_temp.eq($$(select string_agg(format('%s(%s)', p.proname, oidvectortypes(p.proargtypes)), ',' order by p.proname)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname ~ 'autopilot')$$,
  'autopilot_decide(text, uuid, text, text),autopilot_submit(date, text, text, boolean),autopilot_undo(date),check_autopilot(timestamp with time zone),set_autopilot(boolean, text, text, text)',
  'AC-M1-02 the five private autopilot routines exist with these signatures');
select pg_temp.eq($$(select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     cross join (values ('anon'), ('authenticated'), ('service_role'), ('public')) r(role)
    where n.nspname = 'private' and (p.proname ~ 'autopilot' or p.proname = 'run_notify') and has_function_privilege(r.role, p.oid, 'EXECUTE'))$$,
  '0', 'AC-M1-02 no private autopilot routine (nor run_notify) is executable by anon, authenticated, service_role or PUBLIC');
select pg_temp.eq($$(select string_agg(format('%s:%s:%s', p.proname, r.role, has_function_privilege(r.role, p.oid, 'EXECUTE')::text), ',' order by p.proname, r.role)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join (values ('anon'), ('authenticated'), ('service_role')) r(role)
    where n.nspname = 'public' and p.proname like 'svc\_autopilot\_%')$$,
  'svc_autopilot_claim:anon:false,svc_autopilot_claim:authenticated:false,svc_autopilot_claim:service_role:true,'
  || 'svc_autopilot_mark:anon:false,svc_autopilot_mark:authenticated:false,svc_autopilot_mark:service_role:true,'
  || 'svc_autopilot_state:anon:false,svc_autopilot_state:authenticated:false,svc_autopilot_state:service_role:true',
  'AC-M1-02 the three svc_autopilot_* routines are executable by service_role only');
select pg_temp.eq($$(select string_agg(format('%s(%s):%s:%s', p.proname, oidvectortypes(p.proargtypes), p.prosecdef::text, (p.proconfig = array['search_path=""'])::text), ',' order by p.proname)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'svc\_autopilot\_%')$$,
  'svc_autopilot_claim(bigint):true:true,svc_autopilot_mark(bigint, text, text):true:true,svc_autopilot_state():true:true',
  'AC-M1-02 ... with these signatures, security definer, search_path pinned');

-- AC-M1-03: off and dry_run refuse --------------------------------------------------------------------------------------
select pg_temp.mk_event('AP Linked Show');
create temp table e03 as select pg_temp.snap($$(select * from public.events where title = 'AP Linked Show')$$) as ev,
  pg_temp.snap($$(select * from public.review_cards where event_id = pg_temp.eid('AP Linked Show'))$$) as cards,
  pg_temp.n('private.autopilot_log') as logs;
select is(pg_temp.de('AP Linked Show', 'publish', 'linked'), 'off', 'AC-M1-03 switch off -> decide returns off');
select is(pg_temp.snap($$(select * from public.events where title = 'AP Linked Show')$$), (select ev from e03), 'AC-M1-03 ... the event is unchanged');
select is(pg_temp.snap($$(select * from public.review_cards where event_id = pg_temp.eid('AP Linked Show'))$$), (select cards from e03), 'AC-M1-03 ... its card is unchanged');
select is(pg_temp.n('private.autopilot_log'), (select logs + 1 from e03), 'AC-M1-03 ... and exactly one log row is written');
select pg_temp.eq($$(select result || '|' || target || '|' || action || '|' || rule || '|' || (target_id = pg_temp.eid('AP Linked Show'))::text || '|' || (day = pg_temp.today())::text
     from private.autopilot_log order by id desc limit 1)$$, 'off|event|publish|linked|true|true', 'AC-M1-03 ... the row says off for this event, today (Pacific)');
select pg_temp.x('postgres', $$select private.set_autopilot(true, 'dry_run', null, 'conductor')$$);
select is(pg_temp.de('AP Linked Show', 'publish', 'linked'), 'off', 'AC-M1-03 switch on in dry_run -> decide still returns off');
select is(pg_temp.snap($$(select * from public.events where title = 'AP Linked Show')$$), (select ev from e03), 'AC-M1-03 ... the event is unchanged');
select is(pg_temp.n('private.autopilot_log'), (select logs + 2 from e03), 'AC-M1-03 ... and one more log row');
select pg_temp.eq($$(select result from private.autopilot_log order by id desc limit 1)$$, 'off', 'AC-M1-03 ... which says off');
select pg_temp.x('postgres', $$select private.set_autopilot(true, 'live', null, 'conductor')$$);

-- AC-M1-04: linked publish -------------------------------------------------------------------------------------------------
select is(pg_temp.de('AP Linked Show', 'publish', 'linked'), 'ok', 'AC-M1-04 live + pending event with organizer_url + linked -> ok');
select is(pg_temp.st('AP Linked Show'), 'published|true|-|true', 'AC-M1-04 ... published, status_by_admin, no reject_reason, published_at set');
select pg_temp.eq($$(select (moderated_by is null)::text || '|' || (moderated_at = now())::text from public.events where title = 'AP Linked Show')$$, 'true|true',
  'AC-M1-04 ... moderated_by NULL (no person), moderated_at now');
select is(pg_temp.jlast('AP Linked Show'), 'rule:autopilot_linked:pending>published', 'AC-M1-04 ... journal rule:autopilot_linked');
select is(pg_temp.ecard('AP Linked Show'), 'closed|autopilot_linked', 'AC-M1-04 ... the open event card is closed autopilot_linked');
select pg_temp.eq($$(select result || '|' || prev_status || '|' || coalesce(prev_reason, '-') || '|' || (source_id = (select id from public.sources where slug = 'ap-src'))::text
     from private.autopilot_log order by id desc limit 1)$$, 'ok|pending|-|true', 'AC-M1-04 ... the log row is ok with prev_status pending and the winning source');
select pg_temp.eq($$private.recompute_event(pg_temp.eid('AP Linked Show')) is not null$$, 'true', 'AC-M1-04 recompute_event runs on it');
select is(pg_temp.st('AP Linked Show'), 'published|true|-|true', 'AC-M1-04 ... and keeps it published');

-- AC-M1-05: refusal codes ----------------------------------------------------------------------------------------------------
select pg_temp.mk_event('AP No Link', p_url => null);
select is(pg_temp.de('AP No Link', 'publish', 'linked'), 'no_link', 'AC-M1-05 no organizer_url and no ticket_url -> no_link');
select is(pg_temp.st('AP No Link'), 'pending|false|-|false', 'AC-M1-05 ... unchanged');
select pg_temp.mk_event('AP Ticket Only', p_url => null);
update public.events set ticket_url = 'https://example.test/tickets' where title = 'AP Ticket Only';
select is(pg_temp.de('AP Ticket Only', 'publish', 'opening'), 'ok', 'AC-M1-05 a ticket_url alone is a link -> ok');
select pg_temp.mk_event('AP Past Show', p_days => -2);
select is(pg_temp.de('AP Past Show', 'publish', 'linked'), 'past', 'AC-M1-05 coalesce(ends_at, starts_at) <= now() -> past');
select is(pg_temp.st('AP Past Show'), 'pending|false|-|false', 'AC-M1-05 ... unchanged');
select is(pg_temp.de('AP Linked Show', 'publish', 'linked'), 'bad_state', 'AC-M1-05 already published -> bad_state');
select is(pg_temp.de('AP Linked Show', 'reject', 'promo'), 'bad_state', 'AC-M1-05 a reject of a published event -> bad_state');
select is(pg_temp.de('AP No Link', 'publish', 'nolink'), 'bad_rule', 'AC-M1-05 event/publish/nolink -> bad_rule');
select is(pg_temp.de('AP No Link', 'reject', 'linked'), 'bad_rule', 'AC-M1-05 event/reject/linked -> bad_rule');
select is(pg_temp.d('card', gen_random_uuid(), 'dismiss', 'linked'), 'bad_rule', 'AC-M1-05 card/dismiss/linked -> bad_rule');
select is(pg_temp.d('source', pg_temp.eid('AP No Link'), 'publish', 'linked'), 'bad_rule', 'AC-M1-05 an unknown target -> bad_rule');
select is(pg_temp.d('event', pg_temp.eid('AP No Link'), 'publish', 'Linked; drop'), 'bad_rule', 'AC-M1-05 a rule outside the slug grammar -> bad_rule');
select pg_temp.eq($$(select result || '|' || coalesce(target, '-') || '|' || coalesce(rule, '-') from private.autopilot_log order by id desc limit 1)$$,
  'bad_rule|event|-', 'AC-M1-05 ... and is still logged (unrepresentable rule stored as NULL)');
select is(pg_temp.d('event', gen_random_uuid(), 'publish', 'linked'), 'not_found', 'AC-M1-05 an unknown event id -> not_found');
select pg_temp.mk_event('AP Merged Loser');
update public.events set merged_into = pg_temp.eid('AP Linked Show') where title = 'AP Merged Loser';
select is(pg_temp.de('AP Merged Loser', 'publish', 'linked'), 'merged', 'AC-M1-05 a merged loser -> merged');
-- owner rows: the newest status change is an admin's
select pg_temp.mk_event('AP Owner Approved');
select pg_temp.mk_event('AP Owner Rejected');
-- (the admin runs as authenticated, which cannot call pg_temp helpers: ids are inlined)
select is(pg_temp.x('admin', format('select public.admin_set_event_status(%L::uuid, %L, null)', pg_temp.eid('AP Owner Approved'), 'published')), 'OK', 'fixture: an admin publishes AP Owner Approved');
select is(pg_temp.x('admin', format('select public.admin_set_event_status(%L::uuid, %L, %L)', pg_temp.eid('AP Owner Rejected'), 'rejected', 'owner says no')), 'OK', 'fixture: an admin rejects AP Owner Rejected');
select pg_temp.mk_dup('AP Owner Approved', 'AP Linked Show');
create temp table e05 as select pg_temp.snap($$(select * from public.events where title like 'AP Owner %')$$) as ev;
select is(pg_temp.de('AP Owner Rejected', 'publish', 'linked'), 'owner_row', 'AC-M1-05 last status change by admin:<uuid> -> owner_row for publish');
select is(pg_temp.de('AP Owner Approved', 'reject', 'promo'), 'owner_row', 'AC-M1-05 ... for reject');
select is(pg_temp.de('AP Owner Approved', 'hide', 'dup'), 'owner_row', 'AC-M1-05 ... and for hide (even with an open duplicate card)');
select is(pg_temp.snap($$(select * from public.events where title like 'AP Owner %')$$), (select ev from e05), 'AC-M1-05 ... owner rows are unchanged');
select pg_temp.eq($$(select count(*) from public.review_cards where kind = 'possible_duplicate' and status = 'open' and event_id = pg_temp.eid('AP Owner Approved'))$$, '1',
  'AC-M1-05 ... and the duplicate card stays open');

-- AC-M1-07: regional, tv, dup on never-published rows, one mixed statement ------------------------------------------------
select pg_temp.mk_event('AP Regional Fair', 'rejected', p_card => false, p_reason => 'out_of_region');
insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
  values (pg_temp.eid('AP Regional Fair'), 'status', '"pending"', '"rejected"', 'rule:region');
select pg_temp.mk_event('AP Pending Regional');
select is(pg_temp.de('AP Pending Regional', 'publish', 'regional'), 'bad_state', 'AC-M1-07 regional needs a region reject (pending -> bad_state)');
select is(pg_temp.de('AP Regional Fair', 'publish', 'linked'), 'bad_state', 'AC-M1-07 linked needs pending (a region reject -> bad_state)');
select is(pg_temp.de('AP Regional Fair', 'publish', 'regional'), 'ok', 'AC-M1-07 regional publishes a rule:region reject -> ok');
select is(pg_temp.st('AP Regional Fair'), 'published|true|-|true', 'AC-M1-07 ... published, status_by_admin, reason cleared, published_at set');
select is(pg_temp.jlast('AP Regional Fair'), 'rule:autopilot_regional:rejected>published', 'AC-M1-07 ... journal rule:autopilot_regional');
select pg_temp.mk_event('AP NFL Sunday');
select is(pg_temp.de('AP NFL Sunday', 'reject', 'tv'), 'ok', 'AC-M1-07 tv rejects a never-published pending row -> ok');
select is(pg_temp.st('AP NFL Sunday'), 'rejected|true|autopilot_tv|false', 'AC-M1-07 ... rejected, reject_reason autopilot_tv, published_at stays NULL');
select is(pg_temp.ecard('AP NFL Sunday'), 'closed|autopilot_tv', 'AC-M1-07 ... its card closed autopilot_tv');
select is(pg_temp.jlast('AP NFL Sunday'), 'rule:autopilot_tv:pending>rejected', 'AC-M1-07 ... journal rule:autopilot_tv');
select pg_temp.q($$private.recompute_event(pg_temp.eid('AP NFL Sunday'))$$);
select is(pg_temp.st('AP NFL Sunday'), 'rejected|true|autopilot_tv|false', 'AC-M1-07 ... and recompute_event keeps it rejected');
select pg_temp.mk_event('AP Dup Original', 'published', p_card => false);
select pg_temp.mk_event('AP Dup Copy');
create temp table dupc as select pg_temp.mk_dup('AP Dup Copy', 'AP Dup Original') as id;
select is(pg_temp.de('AP Dup Copy', 'hide', 'dup'), 'ok', 'AC-M1-07 dup hides a never-published row -> ok');
select is(pg_temp.st('AP Dup Copy'), 'hidden|true|autopilot_dup|false', 'AC-M1-07 ... hidden, reject_reason autopilot_dup, published_at stays NULL');
select is(pg_temp.card((select id from dupc)), 'closed|autopilot_dup', 'AC-M1-07 ... the duplicate card is closed autopilot_dup');
select is(pg_temp.ecard('AP Dup Copy'), 'closed|autopilot_dup', 'AC-M1-07 ... and its event card too');
select pg_temp.mk_event('AP Mix Pub');
select pg_temp.mk_event('AP Mix Rej');
select pg_temp.mk_event('AP Mix Hide');
select pg_temp.mk_event('AP Mix Peer', 'published', p_card => false);
select pg_temp.mk_dup('AP Mix Peer', 'AP Mix Hide');
select is(pg_temp.q(format($f$(select string_agg(r, ',' order by i) from (
    select t.i, private.autopilot_decide(t.tg, t.id::uuid, t.ac, t.ru) as r
      from (values (1, 'event', %L, 'publish', 'linked'), (2, 'event', %L, 'reject', 'closed'), (3, 'event', %L, 'hide', 'dup')) t(i, tg, id, ac, ru)
     order by t.i) q)$f$, pg_temp.eid('AP Mix Pub'), pg_temp.eid('AP Mix Rej'), pg_temp.eid('AP Mix Hide'))),
  'ok,ok,ok', 'AC-M1-07 one statement mixing publish, reject and hide returns ok for all three');
select is(pg_temp.st('AP Mix Pub') || ',' || pg_temp.st('AP Mix Rej') || ',' || pg_temp.st('AP Mix Hide'),
  'published|true|-|true,rejected|true|autopilot_closed|false,hidden|true|autopilot_dup|false', 'AC-M1-07 ... and all three changes persist');

-- AC-M1-06: per-source reject cap ---------------------------------------------------------------------------------------------
select pg_temp.mk_event('AP Cap ' || lpad(n::text, 2, '0'), p_src => 'ap-cap') from generate_series(1, 11) n;
select pg_temp.eq($$(select string_agg(r, ',' order by i) from (
    select q.i, private.autopilot_decide('event', q.id, 'reject', 'promo') as r
      from (select row_number() over (order by e.title) as i, e.id from public.events e where e.title like 'AP Cap __' order by e.title) q
     order by q.i) z)$$,
  'ok,ok,ok,ok,ok,ok,ok,ok,ok,ok,cap_source', 'AC-M1-06 10 rejects for one source are ok, the 11th -> cap_source');
select is(pg_temp.st('AP Cap 11'), 'pending|false|-|false', 'AC-M1-06 ... the 11th event is unchanged');
select pg_temp.eq($$(select count(*) from private.autopilot_log where day = pg_temp.today() and result = 'ok' and action = 'reject'
     and source_id = (select id from public.sources where slug = 'ap-cap'))$$, '10', 'AC-M1-06 ... 10 ok rejects are logged for that source');
select pg_temp.mk_event('AP Cap Other');
select is(pg_temp.de('AP Cap Other', 'reject', 'promo'), 'ok', 'AC-M1-06 the cap is per source: a reject for another source is still ok');

-- AC-M1-08: held runs and per-call errors ----------------------------------------------------------------------------------------
create function pg_temp.mk_held(p_hours int, p_summary jsonb) returns uuid language plpgsql as $$
declare v_run uuid := gen_random_uuid(); v_src uuid := (select id from public.sources where slug = 'ap-held');
begin
  insert into public.source_runs (id, source_id, started_at, finished_at, status, items_found)
    values (v_run, v_src, now() - make_interval(hours => p_hours), now() - make_interval(hours => p_hours), 'anomaly', 1);
  insert into public.held_runs (run_id, source_id, items, summary) values (v_run, v_src,
    jsonb_build_array(jsonb_build_object('externalKey', 'held-' || v_run::text, 'title', 'AP Held Item')), p_summary);
  insert into public.review_cards (kind, held_run_id, source_id) values ('held_run', v_run, v_src);
  return v_run;
end $$;
-- h1 is older than h0, so h0 is the source's newest run; has_effects is checked before stale, so h1 still reports has_effects
create temp table h as select
  pg_temp.mk_held(30, '{"new":0,"changed":0,"gone_candidates":0,"reasons":["found_drop"]}') as h0,
  pg_temp.mk_held(31, '{"new":1,"changed":0,"gone_candidates":0,"reasons":["new_surge"]}') as h1;
create temp table s08 as select pg_temp.snap('public.events') as ev, pg_temp.snap('public.source_events') as se, pg_temp.snap('public.source_event_versions') as sv;
select is(pg_temp.d('held_run', (select h0 from h), 'accept', 'noop'), 'ok', 'AC-M1-08 a zero-summary held run -> ok');
select pg_temp.eq(format($$(select status || '|' || coalesce(decided_by::text, 'NULL') || '|' || (decided_at = now())::text from public.held_runs where run_id = %L)$$, (select h0 from h)),
  'accepted|NULL|true', 'AC-M1-08 ... the run is accepted with decided_by NULL');
select pg_temp.eq(format($$(select status || '|' || decision from public.review_cards where held_run_id = %L)$$, (select h0 from h)),
  'closed|autopilot_noop', 'AC-M1-08 ... its card is closed autopilot_noop');
select is(pg_temp.snap('public.source_events'), (select se from s08), 'AC-M1-08 ... source_events unchanged (no apply_items)');
select is(pg_temp.snap('public.source_event_versions'), (select sv from s08), 'AC-M1-08 ... no source_event_versions row');
select is(pg_temp.snap('public.events'), (select ev from s08), 'AC-M1-08 ... and every event unchanged (no cluster drain)');
select is(pg_temp.d('held_run', (select h1 from h), 'accept', 'noop'), 'has_effects', 'AC-M1-08 summary new=1 -> has_effects');
select pg_temp.eq(format($$(select status from public.held_runs where run_id = %L)$$, (select h1 from h)), 'pending', 'AC-M1-08 ... the run stays pending');
create temp table h2 as select pg_temp.mk_held(20, '{"new":0,"changed":0,"gone_candidates":0,"reasons":["found_drop"]}') as id;
insert into public.source_runs (id, source_id, started_at, finished_at, status, items_found)
  values (gen_random_uuid(), (select id from public.sources where slug = 'ap-held'), now() - interval '2 hours', now() - interval '2 hours', 'ok', 5);
select is(pg_temp.d('held_run', (select id from h2), 'accept', 'noop'), 'stale', 'AC-M1-08 a newer ok run of the source -> stale');
select pg_temp.eq(format($$(select status from public.held_runs where run_id = %L)$$, (select id from h2)), 'pending', 'AC-M1-08 ... the run stays pending');
select is(pg_temp.d('held_run', (select h0 from h), 'accept', 'noop'), 'bad_state', 'AC-M1-08 an accepted run -> bad_state');
select is(pg_temp.d('held_run', gen_random_uuid(), 'accept', 'noop'), 'not_found', 'AC-M1-08 an unknown run -> not_found');
-- a decision whose update raises (fixture trigger) -> error; the other rows of the same statement persist
create function public.ap37_boom() returns trigger language plpgsql as $$
begin
  if new.title = 'AP Boom' and new.status is distinct from old.status then raise exception 'ap37_boom'; end if;
  return new;
end $$;
create trigger ap37_boom before update on public.events for each row execute function public.ap37_boom();
select pg_temp.mk_event('AP Err First');
select pg_temp.mk_event('AP Boom');
select pg_temp.mk_event('AP Err Last');
create temp table l08 as select pg_temp.n('private.autopilot_log') as n;
select is(pg_temp.q(format($f$(select string_agg(r, ',' order by i) from (
    select t.i, private.autopilot_decide(t.tg, t.id::uuid, t.ac, t.ru) as r
      from (values (1, 'event', %L, 'publish', 'linked'), (2, 'event', %L, 'publish', 'linked'), (3, 'event', %L, 'reject', 'promo')) t(i, tg, id, ac, ru)
     order by t.i) q)$f$, pg_temp.eid('AP Err First'), pg_temp.eid('AP Boom'), pg_temp.eid('AP Err Last'))),
  'ok,error,ok', 'AC-M1-08 a decision whose update raises returns error inside one statement of three');
select is(pg_temp.st('AP Err First') || ',' || pg_temp.st('AP Boom') || ',' || pg_temp.st('AP Err Last'),
  'published|true|-|true,pending|false|-|false,rejected|true|autopilot_promo|false', 'AC-M1-08 ... the other rows persist and the failed one is unchanged');
select is(pg_temp.ecard('AP Boom'), 'open|-', 'AC-M1-08 ... its card stays open');
select is(pg_temp.n('private.autopilot_log'), (select n + 3 from l08), 'AC-M1-08 ... one log row per call');
select pg_temp.eq($$(select string_agg(result, ',' order by id) from private.autopilot_log where target_id = pg_temp.eid('AP Boom'))$$, 'error', 'AC-M1-08 ... the error is logged');
drop trigger ap37_boom on public.events;

-- AC-M1-09: duplicates ----------------------------------------------------------------------------------------------------------
select pg_temp.mk_event('AP Dup Pub', 'published', p_card => false);
select pg_temp.mk_event('AP Dup Peer');
create temp table dup9 as select pg_temp.mk_dup('AP Dup Peer', 'AP Dup Pub') as hide_card;
select is(pg_temp.de('AP Dup Pub', 'hide', 'dup'), 'ok', 'AC-M1-09 hide with an open duplicate card (event on the other side) -> ok');
select is(pg_temp.st('AP Dup Pub'), 'hidden|true|autopilot_dup|true', 'AC-M1-09 ... hidden (published_at unchanged)');
select is(pg_temp.card((select hide_card from dup9)), 'closed|autopilot_dup', 'AC-M1-09 ... the card is closed autopilot_dup');
select is(pg_temp.st('AP Dup Peer'), 'pending|false|-|false', 'AC-M1-09 ... the other event is unchanged');
select pg_temp.mk_event('AP Dismiss A');
select pg_temp.mk_event('AP Dismiss B');
alter table dup9 add column dismiss_card uuid;
update dup9 set dismiss_card = pg_temp.mk_dup('AP Dismiss A', 'AP Dismiss B');
create temp table s09 as select pg_temp.snap($$(select * from public.events where title like 'AP Dismiss %')$$) as ev;
select is(pg_temp.d('card', (select dismiss_card from dup9), 'dismiss', 'dup'), 'ok', 'AC-M1-09 dismiss an open duplicate card -> ok');
select is(pg_temp.card((select dismiss_card from dup9)), 'closed|autopilot_dup', 'AC-M1-09 ... the card is closed autopilot_dup');
select is(pg_temp.snap($$(select * from public.events where title like 'AP Dismiss %')$$), (select ev from s09), 'AC-M1-09 ... both events unchanged');
select is(pg_temp.d('card', (select dismiss_card from dup9), 'dismiss', 'dup'), 'bad_state', 'AC-M1-09 dismissing a closed card -> bad_state');
select is(pg_temp.d('card', (select id from public.review_cards where event_id = pg_temp.eid('AP Dismiss A') and kind = 'event'), 'dismiss', 'dup'), 'bad_state',
  'AC-M1-09 dismissing an event card -> bad_state');
select is(pg_temp.d('card', gen_random_uuid(), 'dismiss', 'dup'), 'not_found', 'AC-M1-09 an unknown card -> not_found');
select pg_temp.mk_event('AP Lonely');
select is(pg_temp.de('AP Lonely', 'hide', 'dup'), 'no_dup_card', 'AC-M1-09 hide without an open duplicate card -> no_dup_card');
select is(pg_temp.st('AP Lonely'), 'pending|false|-|false', 'AC-M1-09 ... unchanged');

-- AC-M1-10: undo ---------------------------------------------------------------------------------------------------------------
-- two later changes: an admin hides AP Linked Show (another status), and a later journal row on AP Mix Pub (same status)
select is(pg_temp.x('admin', format('select public.admin_set_event_status(%L::uuid, %L, %L)', pg_temp.eid('AP Linked Show'), 'hidden', 'owner hid it')), 'OK', 'fixture: an admin hides AP Linked Show later');
insert into public.event_changes (event_id, at, field, old_value, new_value, decided_by)
  values (pg_temp.eid('AP Mix Pub'), now() + interval '1 minute', 'status', '"published"', '"published"', 'rule:lifecycle');
create temp table u0 as select
  pg_temp.n($$private.autopilot_log where day = pg_temp.today() and result = 'ok' and target <> 'held_run'$$) as moves,
  pg_temp.n($$private.autopilot_log where day = pg_temp.today() and result = 'ok' and target = 'held_run'$$) as held,
  pg_temp.snap($$(select * from public.events where title in ('AP Linked Show', 'AP Mix Pub'))$$) as conf_ev;
select ok((select moves >= 20 and held = 1 from u0), 'AC-M1-10 fixture: the day holds the decisions above (>= 20 event/card moves, 1 held run)');
create temp table u1 as select pg_temp.jb(pg_temp.q($$private.autopilot_undo(pg_temp.today())$$)) as j;
select is((select (j ->> 'reverted')::int from u1), (select (moves - 2)::int from u0), 'AC-M1-10 undo reverts every unchanged move of the day');
select is((select (j ->> 'kept')::int from u1), 1, 'AC-M1-10 ... keeps the held run (accepted without applying anything)');
select is((select string_agg(x, ',' order by x) from u1, jsonb_array_elements_text(j -> 'conflicts') x),
  (select string_agg(id::text, ',' order by id::text) from public.events where title in ('AP Linked Show', 'AP Mix Pub')),
  'AC-M1-10 ... and lists the two events changed later under conflicts');
select is(pg_temp.snap($$(select * from public.events where title in ('AP Linked Show', 'AP Mix Pub'))$$), (select conf_ev from u0), 'AC-M1-10 ... conflicts are untouched');
select is(pg_temp.st('AP Linked Show'), 'hidden|true|owner hid it|true', 'AC-M1-10 ... the admin hide stands');
select is(pg_temp.st('AP NFL Sunday'), 'pending|false|-|false', 'AC-M1-10 reverted reject: status pending, reason cleared, status_by_admin false');
select is(pg_temp.jlast('AP NFL Sunday'), 'rule:autopilot_undo:rejected>pending', 'AC-M1-10 ... journal rule:autopilot_undo');
select is(pg_temp.ecard('AP NFL Sunday'), 'open|-', 'AC-M1-10 ... and its card reopened');
select is(pg_temp.st('AP Regional Fair'), 'rejected|false|out_of_region|true', 'AC-M1-10 reverted regional publish: back to the region reject (published_at is write-once)');
select is(pg_temp.st('AP Dup Copy'), 'pending|false|-|false', 'AC-M1-10 reverted hide: pending again');
select is(pg_temp.card((select id from dupc)), 'open|-', 'AC-M1-10 ... its duplicate card reopened');
select is(pg_temp.ecard('AP Dup Copy'), 'open|-', 'AC-M1-10 ... and its event card reopened');
select is(pg_temp.st('AP Dup Pub'), 'published|false|-|true', 'AC-M1-10 reverted hide of a published row: published again');
select is(pg_temp.card((select dismiss_card from dup9)), 'open|-', 'AC-M1-10 reverted dismiss: the card reopened');
select is(pg_temp.st('AP Cap 01'), 'pending|false|-|false', 'AC-M1-10 reverted capped-source reject');
select pg_temp.eq(format($$(select status from public.held_runs where run_id = %L)$$, (select h0 from h)), 'accepted', 'AC-M1-10 the kept held run stays accepted');
select pg_temp.eq($$(select count(*) from private.autopilot_log where day = pg_temp.today() and result = 'ok' and undone_at is null)$$, '0', 'AC-M1-10 every ok row of the day is marked undone');
select pg_temp.eq($$private.autopilot_undo(pg_temp.today())::text$$, '{"kept": 0, "reverted": 0, "conflicts": []}', 'AC-M1-10 a second undo reverts nothing');
select pg_temp.eq($$private.autopilot_undo(pg_temp.today() - 1)::text$$, '{"kept": 0, "reverted": 0, "conflicts": []}', 'AC-M1-10 an undo of a day without decisions reverts nothing');
select ok(pg_temp.v('postgres', $$private.autopilot_undo(null)$$) like 'ERR:22023%', 'AC-M1-10 undo(NULL) -> 22023');

-- AC-M1-12: run_notify (Vault configured as in 14_queue_jobs, so a NULL means the call was refused) ------------------------------
select pg_temp.eq($$(select string_agg(format('%s(%s)', p.proname, oidvectortypes(p.proargtypes)), ',') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname = 'run_notify')$$, 'run_notify(text, bigint, text)', 'AC-M1-12 only run_notify(text, bigint, text) exists');
select pg_temp.eq($$to_regprocedure('private.run_notify(text)') is null$$, 'true', 'AC-M1-12 ... the one-argument version is gone');
select vault.create_secret('https://abcdefghijklmnop.supabase.test', 'project_url');
select pg_temp.x('postgres', $$select private.set_notify_secret('notify_cron_secret', 'local-test-bearer')$$);
select pg_temp.x('postgres', $$select private.set_notify_secret('notify_function_url', 'https://abcdefghijklmnop.supabase.test/functions/v1/weekly-email')$$);
create temp table q12 as select count(*) as n from net.http_request_queue;
select pg_temp.t($$private.run_notify('weekly') is not null$$, 'AC-M1-12 run_notify(''weekly'') resolves (defaults) and queues');
select is(pg_temp.last_body(), '{"kind": "weekly"}', 'AC-M1-12 ... body {kind: weekly}');
select pg_temp.t($$private.run_notify('heartbeat') is not null$$, 'AC-M1-12 run_notify(''heartbeat'') queues');
select pg_temp.t($$private.run_notify('daily', 7) is not null$$, 'AC-M1-12 run_notify(''daily'', 7) queues');
select is(pg_temp.last_body(), '{"kind": "daily", "report": 7}', 'AC-M1-12 ... body {kind: daily, report: 7}');
select pg_temp.t($$private.run_notify('autopilot_down', null, 'stuck') is not null$$, 'AC-M1-12 run_notify(''autopilot_down'', null, ''stuck'') queues');
select is(pg_temp.last_body(), '{"kind": "autopilot_down", "reason": "stuck"}', 'AC-M1-12 ... body {kind: autopilot_down, reason: stuck}');
select pg_temp.t($$private.run_notify('autopilot_down', null, 'takedown_stale') is not null$$, 'AC-T1-07 run_notify(''autopilot_down'', null, ''takedown_stale'') queues (the guards pass)');
select is(pg_temp.last_body(), '{"kind": "autopilot_down", "reason": "takedown_stale"}', 'AC-T1-07 ... body {kind: autopilot_down, reason: takedown_stale}');
select pg_temp.eq($$(select url || '|' || (headers ->> 'Authorization') from net.http_request_queue order by id desc limit 1)$$,
  'https://abcdefghijklmnop.supabase.test/functions/v1/weekly-email|Bearer local-test-bearer', 'AC-M1-12 ... to the pinned URL with the Vault bearer');
create temp table q12b as select count(*) as n from net.http_request_queue;
select pg_temp.eq($$private.run_notify('daily')$$, '<null>', 'AC-M1-12 daily without a report -> null');
select pg_temp.eq($$private.run_notify('daily', 0)$$, '<null>', 'AC-M1-12 daily with report 0 -> null');
select pg_temp.eq($$private.run_notify('monthly')$$, '<null>', 'AC-M1-12 a bad kind -> null');
select pg_temp.eq($$private.run_notify(null)$$, '<null>', 'AC-M1-12 a null kind -> null');
select pg_temp.eq($$private.run_notify('autopilot_down', null, 'bored')$$, '<null>', 'AC-M1-12 a bad reason -> null');
select pg_temp.eq($$private.run_notify('autopilot_down', null, 'bogus')$$, '<null>', 'AC-T1-07 reason bogus -> null (takedown_stale did not widen the list to everything)');
select pg_temp.eq($$private.run_notify('autopilot_down', null, 'takedown_stale ')$$, '<null>', 'AC-T1-07 ''takedown_stale '' with a trailing space -> null');
select pg_temp.eq($$private.run_notify('autopilot_down')$$, '<null>', 'AC-M1-12 autopilot_down without a reason -> null');
select is((select count(*) from net.http_request_queue), (select n from q12b), 'AC-M1-12 ... and refused calls queue nothing');
select is((select count(*) from net.http_request_queue) - (select n from q12), 5::bigint, 'AC-M1-12 exactly the 5 accepted calls queued a request (weekly, heartbeat, daily, stuck, takedown_stale)');

-- AC-M1-11: submit, claim, mark -----------------------------------------------------------------------------------------------
select pg_temp.x('postgres', $$select private.set_autopilot(false, null, 'pgTAP submit', 'conductor')$$);
create temp table r0 as select pg_temp.n('private.autopilot_reports') as n;
select pg_temp.eq($$private.autopilot_submit(current_date, 'Truckee Vibes daily: 3 new events, 0 need you', '# Truckee Vibes daily', false)::text$$,
  '{"skipped": "off"}', 'AC-M1-11 switch off and not a test -> {"skipped":"off"}');
select is(pg_temp.n('private.autopilot_reports'), (select n from r0), 'AC-M1-11 ... and no row');
create temp table s1 as select pg_temp.jb(pg_temp.q($$private.autopilot_submit(current_date, '[test] Vibes daily', '# test', true)$$)) as j;
select ok((select coalesce(j ->> 'id', '') ~ '^[1-9][0-9]*$' from s1), 'AC-M1-11 p_test with a "[test] " subject while off -> a row');
select is(pg_temp.q(format($$(select status || '|' || subject || '|' || body_md || '|' || (day = current_date)::text from private.autopilot_reports where id = %s)$$,
  (select coalesce(j ->> 'id', '0') from s1))), 'queued|[test] Vibes daily|# test|true', 'AC-M1-11 ... queued with its subject, body and day');
select ok((select j ->> 'request_id' is not null from s1), 'AC-M1-11 ... and run_notify(''daily'', id) queued a request');
select is(pg_temp.last_body(), (select jsonb_build_object('kind', 'daily', 'report', (j ->> 'id')::bigint)::text from s1), 'AC-M1-11 ... whose body names the report');
select ok(pg_temp.v('postgres', $$private.autopilot_submit(current_date, 'Vibes daily', '# test', true)$$) like 'ERR:22023%', 'AC-M1-11 a test without the "[test] " prefix -> 22023');
select ok(pg_temp.v('postgres', $$private.autopilot_submit(current_date, '[test] big', repeat('a', 102401), true)$$) like 'ERR:22023%', 'AC-M1-11 a 102 401-byte body -> 22023');
select ok(pg_temp.v('postgres', $$private.autopilot_submit(current_date, '[test] big', repeat('é', 51201), true)$$) like 'ERR:22023%', 'AC-M1-11 ... counted in bytes (51 201 two-byte chars)');
select ok(pg_temp.v('postgres', $$private.autopilot_submit(current_date, '', '# x', true)$$) like 'ERR:22023%', 'AC-M1-11 an empty subject -> 22023');
create temp table s2 as select pg_temp.jb(pg_temp.q($$private.autopilot_submit(current_date, '[test] max', repeat('a', 102400), true)$$)) as j;
select ok((select coalesce(j ->> 'id', '') ~ '^[1-9][0-9]*$' from s2), 'AC-M1-11 a 102 400-byte body is accepted');
select is(pg_temp.v('anon', format('public.svc_autopilot_claim(%s)', (select coalesce(j ->> 'id', '0') from s1))) like 'ERR:42501%', true, 'AC-M1-11 anon cannot claim');
select is(pg_temp.v('user', format('public.svc_autopilot_claim(%s)', (select coalesce(j ->> 'id', '0') from s1))) like 'ERR:42501%', true, 'AC-M1-11 authenticated cannot claim');
select is(pg_temp.v('service_role', format('public.svc_autopilot_claim(%s)', (select coalesce(j ->> 'id', '0') from s1))),
  jsonb_build_object('day', current_date, 'subject', '[test] Vibes daily', 'body_md', '# test')::text, 'AC-M1-11 claim (service_role) -> {subject, body_md, day}');
select is(pg_temp.q(format($$(select status from private.autopilot_reports where id = %s)$$, (select coalesce(j ->> 'id', '0') from s1))), 'sending', 'AC-M1-11 ... the row is sending');
select is(pg_temp.v('service_role', format('public.svc_autopilot_claim(%s)', (select coalesce(j ->> 'id', '0') from s1))), '<null>', 'AC-M1-11 a second claim -> null');
select is(pg_temp.v('service_role', 'public.svc_autopilot_claim(999999999)'), '<null>', 'AC-M1-11 claiming an unknown id -> null');
select is(pg_temp.v('service_role', format('public.svc_autopilot_mark(%s, %L, %L)', (select coalesce(j ->> 'id', '0') from s2), 'sent', 'ok')), 'false',
  'AC-M1-11 mark from queued -> false');
select is(pg_temp.q(format($$(select status || '|' || (sent_at is null)::text from private.autopilot_reports where id = %s)$$, (select coalesce(j ->> 'id', '0') from s2))),
  'queued|true', 'AC-M1-11 ... the row stays queued');
select ok(pg_temp.v('service_role', format('public.svc_autopilot_mark(%s, %L, %L)', (select coalesce(j ->> 'id', '0') from s1), 'queued', 'ok')) like 'ERR:22023%',
  'AC-M1-11 mark to a status outside sent|failed|unconfirmed -> 22023');
select ok(pg_temp.v('service_role', format('public.svc_autopilot_mark(%s, %L, %L)', (select coalesce(j ->> 'id', '0') from s1), 'failed', 'Bad Code')) like 'ERR:22023%',
  'AC-M1-11 mark with a code outside [a-z0-9_]{1,40} -> 22023');
select is(pg_temp.v('service_role', format('public.svc_autopilot_mark(%s, %L, %L)', (select coalesce(j ->> 'id', '0') from s1), 'sent', 'ok')), 'true', 'AC-M1-11 mark sending -> sent -> true');
select is(pg_temp.q(format($$(select status || '|' || send_code || '|' || (sent_at = now())::text from private.autopilot_reports where id = %s)$$, (select coalesce(j ->> 'id', '0') from s1))),
  'sent|ok|true', 'AC-M1-11 ... sent sets sent_at and the code');
select is(pg_temp.v('service_role', format('public.svc_autopilot_mark(%s, %L, %L)', (select coalesce(j ->> 'id', '0') from s1), 'failed', 'late')), 'false', 'AC-M1-11 marking a sent row again -> false');
select is(pg_temp.v('service_role', format('public.svc_autopilot_claim(%s) is not null', (select coalesce(j ->> 'id', '0') from s2))), 'true', 'fixture: claim the 102 400-byte row');
select is(pg_temp.v('service_role', format('public.svc_autopilot_mark(%s, %L, %L)', (select coalesce(j ->> 'id', '0') from s2), 'unconfirmed', 'resend_timeout')), 'true',
  'AC-M1-11 mark sending -> unconfirmed -> true');
select is(pg_temp.q(format($$(select status || '|' || send_code || '|' || (sent_at is null)::text from private.autopilot_reports where id = %s)$$, (select coalesce(j ->> 'id', '0') from s2))),
  'unconfirmed|resend_timeout|true', 'AC-M1-11 ... without sent_at');
select is(pg_temp.v('service_role', $$public.svc_autopilot_state() - 'changed_at'$$), '{"mode": "live", "reason": "pgTAP submit", "enabled": false}',
  'svc_autopilot_state -> {enabled, mode, reason, changed_at}');
select is(pg_temp.v('service_role', $$(public.svc_autopilot_state() ->> 'changed_at')::timestamptz = now()$$), 'true', '... changed_at is the last switch time');
select pg_temp.x('postgres', $$select private.set_autopilot(true, 'dry_run', null, 'conductor')$$);
select ok(coalesce(pg_temp.jb(pg_temp.q($$private.autopilot_submit(current_date, '[dry run] Truckee Vibes daily', '# dry', false)$$)) ->> 'id', '') ~ '^[1-9][0-9]*$',
  'AC-M1-11 switch on in dry_run -> the report is queued (dry runs still send the email)');

-- AC-M1-13: watchdog, cron, retention -----------------------------------------------------------------------------------------
select pg_temp.x('postgres', $$select private.set_autopilot(false, null, 'pgTAP watchdog', 'conductor')$$);
select pg_temp.eq($$private.check_autopilot('2026-01-15 15:30:00+00')$$, 'not_due', 'AC-M1-13 2026-01-15 15:30Z (07:30 PST) -> not_due');
select pg_temp.eq($$private.check_autopilot('2026-07-15 16:30:00+00')$$, 'not_due', 'AC-M1-13 2026-07-15 16:30Z (09:30 PDT) -> not_due');
select pg_temp.eq($$private.check_autopilot('2026-01-15 16:30:00+00')$$, 'off', 'AC-M1-13 2026-01-15 16:30Z (08:30 PST) is due: switch off -> off');
select pg_temp.eq($$private.check_autopilot('2026-07-15 15:30:00+00')$$, 'off', 'AC-M1-13 2026-07-15 15:30Z (08:30 PDT) is due: switch off -> off');
select pg_temp.x('postgres', $$select private.set_autopilot(true, 'live', null, 'conductor')$$);
create temp table q13 as select count(*) as n from net.http_request_queue;
select pg_temp.eq($$private.check_autopilot('2026-01-15 16:30:00+00')$$, 'no_report', 'AC-M1-13 on, no report for the Pacific day -> no_report');
select pg_temp.eq($$(select count(*)::text || '|' || max(sent_at)::text from private.notify_log where kind = 'autopilot_down')$$, '1|2026-01-15 16:30:00+00',
  'AC-M1-13 ... one notify_log autopilot_down row at that time');
select is(pg_temp.last_body(), '{"kind": "autopilot_down", "reason": "no_report"}', 'AC-M1-13 ... and one alarm request with the reason');
select pg_temp.eq($$private.check_autopilot('2026-01-15 16:40:00+00')$$, 'suppressed', 'AC-M1-13 a repeat within 20 h -> suppressed');
select pg_temp.eq($$(select count(*) from private.notify_log where kind = 'autopilot_down')$$, '1', 'AC-M1-13 ... no second notify_log row');
select is((select count(*) from net.http_request_queue) - (select n from q13), 1::bigint, 'AC-M1-13 ... and no second request');
select pg_temp.x('postgres', $$insert into private.autopilot_reports (day, subject, body_md, status, send_code, created_at)
  values ('2026-01-17', 'ap37 failed', '# f', 'failed', 'http_4xx', '2026-01-17 12:31:00+00')$$);
select pg_temp.eq($$private.check_autopilot('2026-01-17 16:30:00+00')$$, 'failed', 'AC-M1-13 the day''s report failed -> failed');
select pg_temp.x('postgres', $$insert into private.autopilot_reports (day, subject, body_md, status, created_at)
  values ('2026-07-20', 'ap37 stuck', '# s', 'queued', '2026-07-20 14:59:00+00')$$);
select pg_temp.eq($$private.check_autopilot('2026-07-20 15:30:00+00')$$, 'stuck', 'AC-M1-13 queued 31 min -> stuck');
select pg_temp.x('postgres', $$insert into private.autopilot_reports (day, subject, body_md, status, created_at)
  values ('2026-07-22', 'ap37 young', '# y', 'sending', '2026-07-22 15:01:00+00')$$);
select pg_temp.eq($$private.check_autopilot('2026-07-22 15:30:00+00')$$, 'ok', 'AC-M1-13 sending 29 min -> ok (not stuck yet)');
select pg_temp.x('postgres', $$insert into private.autopilot_reports (day, subject, body_md, status, send_code, created_at, sent_at)
  values ('2026-07-24', 'ap37 sent', '# s', 'sent', 'ok', '2026-07-24 12:31:00+00', '2026-07-24 12:32:00+00')$$);
select pg_temp.eq($$private.check_autopilot('2026-07-24 15:30:00+00')$$, 'ok', 'AC-M1-13 sent -> ok');
select pg_temp.x('postgres', $$insert into private.autopilot_reports (day, subject, body_md, status, send_code, created_at)
  values ('2026-07-24', 'ap37 later failure', '# f', 'failed', 'http_5xx', '2026-07-24 13:00:00+00')$$);
select pg_temp.eq($$private.check_autopilot('2026-07-24 15:31:00+00')$$, 'failed', 'AC-M1-13 the latest report of the day decides (a later failed run) -> failed');
select pg_temp.eq($$(select count(*) from private.notify_log where kind = 'autopilot_down')$$, '4', 'AC-M1-13 each alarm more than 20 h apart wrote one notify_log row');
select pg_temp.eq($$(select schedule || '|' || command from cron.job where jobname = 'tv-autopilot-watch')$$, '30 15,16 * * *|select private.check_autopilot()',
  'AC-M1-13 cron tv-autopilot-watch = 30 15,16 * * * calling private.check_autopilot()');
delete from vault.secrets where name in ('project_url', 'notify_function_url', 'notify_cron_secret');
select pg_temp.x('postgres', $$insert into private.autopilot_reports (day, subject, body_md, status, created_at)
  values (current_date - 401, 'ap37 old', '# old', 'sent', now() - interval '401 days'), (current_date - 399, 'ap37 recent', '# recent', 'sent', now() - interval '399 days')$$);
select pg_temp.x('postgres', $$insert into private.autopilot_log (day, at, target, action, rule, result)
  values (current_date - 401, now() - interval '401 days', 'card', 'dismiss', 'dup', 'ok'), (current_date - 399, now() - interval '399 days', 'card', 'dismiss', 'dup', 'ok')$$);
select is(pg_temp.x('postgres', $$select private.retention_sweep()$$), 'OK', 'AC-M1-13 retention_sweep runs');
select pg_temp.eq($$(select string_agg(subject, ',' order by subject) from private.autopilot_reports where subject in ('ap37 old', 'ap37 recent'))$$, 'ap37 recent',
  'AC-M1-13 retention removes a 401-day-old report and keeps a 399-day-old one');
select pg_temp.eq($$(select string_agg((now() - at)::text, ',' order by at) from private.autopilot_log where at < now() - interval '300 days')$$, '399 days',
  'AC-M1-13 ... and the same for log rows');

-- AC-M1-06: the day cap (last: it fills the day) ---------------------------------------------------------------------------------
create temp table k0 as select pg_temp.n($$private.autopilot_log where day = pg_temp.today() and result = 'ok'$$) as k;
insert into public.review_cards (kind, reason) select 'possible_duplicate', 'ap37-cap' from generate_series(1, (select greatest(51 - k, 1)::int from k0));
select is(pg_temp.q($$(select string_agg(r, ',' order by i) from (
    select q.i, private.autopilot_decide('card', q.id, 'dismiss', 'dup') as r
      from (select row_number() over (order by c.id) as i, c.id from public.review_cards c where c.reason = 'ap37-cap' order by c.id) q
     order by q.i) z)$$), (select repeat('ok,', (50 - k)::int) || 'cap_day' from k0), 'AC-M1-06 the 51st ok of a Pacific day -> cap_day');
select pg_temp.eq($$(select count(*) from private.autopilot_log where day = pg_temp.today() and result = 'ok')$$, '50', 'AC-M1-06 ... exactly 50 ok rows today');
select pg_temp.mk_event('AP After Cap');
select is(pg_temp.de('AP After Cap', 'publish', 'linked'), 'cap_day', 'AC-M1-06 ... and every later decision that day -> cap_day');
select is(pg_temp.st('AP After Cap'), 'pending|false|-|false', 'AC-M1-06 ... unchanged');

select * from finish();
rollback;
