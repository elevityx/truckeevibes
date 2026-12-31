-- AC-M0-09 / AC-M1-05. Exact ACL posture, updated for M1 (spec: "updated each milestone").
-- M1 PR 1: the table set, the anon/authenticated allowlists and the service_role svc_* list now include the ingest objects.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.dml(p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_detail text;
begin
  execute p_sql;
  return 'OK';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  v_state := sqlstate;
  return v_state || '|' || coalesce(v_msg, '') || '|' || coalesce(v_detail, '');
end $$;

create function pg_temp.q(p_expr text) returns text language plpgsql as $$
declare r text;
begin
  execute 'select (' || p_expr || ')::text' into r;
  return coalesce(r, '<null>');
exception when others then
  return 'ERR:' || sqlstate;
end $$;

create function pg_temp.dml_as(p_role text, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_detail text;
begin
  perform set_config('role', p_role, true);
  execute p_sql;
  perform set_config('role', 'postgres', true);
  return 'OK';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  v_state := sqlstate;
  perform set_config('role', 'postgres', true);
  return v_state || '|' || coalesce(v_msg, '') || '|' || coalesce(v_detail, '');
end $$;

-- (0) the M0 + M1 table set is exactly this (so the checks below are not vacuous)
select is(
  array(select format('%s.%s', n.nspname, c.relname)
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') order by 1),
  (select array_agg(x order by x) from unnest(array[
     'private.autopilot_control', 'private.autopilot_log', 'private.autopilot_reports',
     'private.blocked_terms', 'private.dedupe_control', 'private.ingest_grants', 'private.ingest_nonces', 'private.lights_mirror', 'private.lights_mirror_holds',
     'private.lights_mirror_runs', 'private.nl_abuse_counters', 'private.nl_alerts', 'private.nl_challenges', 'private.nl_consent_log',
     'private.nl_issues', 'private.nl_lock_snapshots', 'private.nl_mail_budget', 'private.nl_mail_reservations', 'private.nl_outbox',
     'private.nl_owner_buzz', 'private.nl_pick_exclusions', 'private.nl_pick_journal', 'private.nl_picks', 'private.nl_prefs',
     'private.nl_provider_events', 'private.nl_sends', 'private.nl_sent_snapshots', 'private.nl_settings', 'private.nl_subscribers', 'private.nl_suppressions',
     'private.nl_worker', 'private.not_duplicates', 'private.notify_log', 'private.organizer_submissions', 'private.regular_nights',
     'private.submission_abuse', 'private.submission_media', 'private.submission_notify_outbox', 'private.submission_settings', 'private.submission_storage_jobs',
     'private.takedown_actions', 'private.takedown_requests', 'private.takedown_state',
     'public.admins', 'public.areas', 'public.categories', 'public.event_categories', 'public.event_changes', 'public.event_media', 'public.events',
     'public.geocode_usage', 'public.held_runs', 'public.owner_activity', 'public.regions', 'public.review_cards', 'public.series',
     'public.source_event_versions', 'public.source_events', 'public.source_runs', 'public.sources', 'public.suppressions',
     'public.venues']) x),
  'M0 + M1 + W1 + Autopilot M1 + Newsletter N1 + N2 issue tables + N3 nl_sends + Duplicate Guard (#170: dedupe_control, not_duplicates) + Takedown T1 (#193: takedown_requests, takedown_state) + Takedown T2 (#193: takedown_actions) + Regular nights (#192: regular_nights) + Organizer submissions (#organizer-intake) in public + private are exactly the expected set (62)');
select has_extension('pg_trgm', 'pg_trgm extension is installed');
select has_extension('pg_cron', 'pg_cron extension is installed');
select has_extension('pg_net', 'pg_net extension is installed');

-- (1) RLS enabled and forced on every table
select is(
  array(select format('%s.%s', n.nspname, c.relname)
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') and not c.relrowsecurity order by 1),
  '{}'::text[], 'every table has RLS enabled');
select is(
  array(select format('%s.%s', n.nspname, c.relname)
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') and not c.relforcerowsecurity order by 1),
  '{}'::text[], 'every table has RLS forced');

-- (2) anon/authenticated: no table privilege of any kind, no column privilege, no sequence privilege
select is(
  array(select format('%s:%s.%s:%s', r.role, n.nspname, c.relname, p.priv)
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     cross join (values ('anon'), ('authenticated')) r(role)
     cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
    where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') and has_table_privilege(r.role, c.oid, p.priv) order by 1),
  '{}'::text[], 'anon/authenticated have no table privilege');
select is(
  array(select format('%s:%s.%s.%s:%s', r.role, n.nspname, c.relname, a.attname, p.priv)
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
     cross join (values ('anon'), ('authenticated')) r(role)
     cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(priv)
    where n.nspname in ('public', 'private') and c.relkind in ('r', 'p')
      and has_column_privilege(r.role, c.oid, a.attnum, p.priv) order by 1),
  '{}'::text[], 'anon/authenticated have no column privilege');
select is(
  array(select format('%s:%s.%s:%s', r.role, n.nspname, c.relname, p.priv)
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     cross join (values ('anon'), ('authenticated'), ('service_role')) r(role)
     cross join (values ('USAGE'), ('SELECT'), ('UPDATE')) p(priv)
    where n.nspname in ('public', 'private') and c.relkind = 'S' and has_sequence_privilege(r.role, c.oid, p.priv) order by 1),
  '{}'::text[], 'anon/authenticated/service_role have no sequence privilege');

-- (3) service_role: no privilege on any table in public/private
select is(
  array(select format('%s.%s:%s', n.nspname, c.relname, p.priv)
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
    where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') and has_table_privilege('service_role', c.oid, p.priv) order by 1),
  '{}'::text[], 'service_role has no table privilege');
select is(split_part(pg_temp.dml_as('service_role', $$insert into public.source_events (source_id, external_key, facts, content_hash, title, normalized_title, starts_at, all_day, time_known)
  values (gen_random_uuid(), 'acl-probe', '{}', 'x', 'ACL Probe', 'acl probe', now(), false, true)$$), '|', 1),
  '42501', 'AC-M1-05 direct insert into public.source_events as service_role -> 42501');
select is(split_part(pg_temp.dml_as('service_role', $$insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class)
  values ('acl-probe', 'ACL Probe', 'https://example.test/', array['example.test'], 'ics', 'organizer')$$), '|', 1),
  '42501', 'direct insert into public.sources as service_role -> 42501');

-- (4) schema USAGE
select is(pg_temp.q($$has_schema_privilege('anon', 'private', 'USAGE')$$), 'false', 'anon has no USAGE on private (schema exists)');
select is(pg_temp.q($$has_schema_privilege('authenticated', 'private', 'USAGE')$$), 'false', 'authenticated has no USAGE on private (schema exists)');

-- (5) exact EXECUTE allowlists (public schema; extension-owned functions excluded)
create function pg_temp.fn_list(p_role text, p_schema text) returns text[] language sql as $$
  select array(select format('%s(%s)', p.proname, oidvectortypes(p.proargtypes))
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = p_schema and has_function_privilege(p_role, p.oid, 'EXECUTE')
     and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') order by 1)
$$;
select is(pg_temp.fn_list('anon', 'public'),
  array['api_events_v1(text, text, integer, date, date, text[], text[], integer, text)', 'list_event_pages()', 'list_events(integer)', 'list_regular_nights()', 'list_sources_public()',
        'public_event_media(uuid)', 'public_nl_enroll_open()', 'public_nl_latest_picks()', 'public_nl_next_sends()'],
  'anon EXECUTE is exactly the four W1 reads + list_regular_nights() + public_event_media + public_nl_* reads (Newsletter N1 + UI-B2 + Regular nights + Organizer media read: 9)');
select is(pg_temp.fn_list('authenticated', 'public'),
  (select array_agg(x order by x collate "C") from unnest(array[
     'admin_add_suppression(text, text, text)', 'admin_card_open(uuid)', 'admin_forget_not_duplicate(uuid, uuid)', 'admin_decide_card(uuid, text, text, integer)', 'admin_jobs(integer)', 'admin_list_sources()',
     'admin_log_activity(text, integer)', 'admin_merge_events(uuid, uuid)', 'admin_owner_minutes_7d()', 'admin_queue(text, integer)', 'admin_set_event_status(uuid, text, text)',
     'admin_set_force_due(text, boolean)', 'admin_set_read_request(text, boolean)', 'admin_set_source_enabled(text, boolean)', 'admin_set_source_trust(text, text)', 'admin_source_health()', 'admin_unlock_field(uuid, text)', 'admin_unmerge_event(uuid)',
     'admin_nl_health()', 'admin_nl_issue(text)', 'admin_nl_issues(boolean, text, integer)', 'admin_nl_overview(boolean)', 'admin_nl_remove(uuid)', 'admin_nl_stats()', 'admin_nl_subscribers(text, text, boolean, text, integer)',
     'admin_retry_submission_notify(uuid)', 'admin_submission_detail(uuid)', 'admin_submissions_list()',
     'admin_update_event(uuid, jsonb)', 'admin_whoami()', 'api_events_v1(text, text, integer, date, date, text[], text[], integer, text)',
     'list_event_pages()', 'list_events(integer)', 'list_regular_nights()', 'list_sources_public()',
     'public_event_media(uuid)', 'public_nl_enroll_open()', 'public_nl_latest_picks()', 'public_nl_next_sends()']) x),
  'authenticated EXECUTE is the nine public reads + the M0 and M1 admin RPCs (exact, Newsletter N1 + UI-B2 + Duplicate Guard + Regular nights + Newsletter admin tab + Organizer submissions + Organizer media read: 39)');
select is(cardinality(pg_temp.fn_list('authenticated', 'public')), 39, 'AC-W1-17 / Sources V2 / Newsletter N1 / UI-B2 / Duplicate Guard / Regular nights / Newsletter admin tab / Organizer submissions / Organizer media read: authenticated EXECUTE count is 39');
select is(pg_temp.fn_list('service_role', 'public'),
  -- collate "C": the have side sorts format(proname, ...) text, which inherits proname's C collation
  (select array_agg(x order by x collate "C") from unnest(array[
     'svc_autopilot_claim(bigint)', 'svc_autopilot_mark(bigint, text, text)', 'svc_autopilot_state()',
     'svc_cluster_and_publish(integer)', 'svc_ingest_batch(text, jsonb, jsonb)', 'svc_ingest_nonce(text)', 'svc_issue_run_grants()',
     'svc_manual_grant(text)',      'svc_manual_grant_requested(text)', 'svc_nl_budget_reserve(text, text)', 'svc_nl_challenge_peek(bytea)', 'svc_nl_confirm(bytea)',
     'svc_nl_delete(uuid, integer, timestamp with time zone)', 'svc_nl_fresh_link(uuid, integer, bytea)', 'svc_nl_get_prefs(uuid, integer, timestamp with time zone)',
     'svc_nl_issue_claim(uuid, uuid, integer)', 'svc_nl_issue_due()', 'svc_nl_issue_finalize(uuid)', 'svc_nl_issue_skip(uuid, text)',
     'svc_nl_mark(text, uuid, text, text, text, integer)', 'svc_nl_materialize(uuid, text)', 'svc_nl_outbox_claim(uuid, integer)', 'svc_nl_outbox_fill(uuid, text)',
     'svc_nl_pause(uuid, integer, timestamp with time zone, integer)', 'svc_nl_peek_unsub(uuid, integer)', 'svc_nl_prepare(text, uuid)',
     'svc_nl_provider_event(text, text, text, bytea[], text, text)', 'svc_nl_release(uuid)', 'svc_nl_set_prefs(uuid, integer, timestamp with time zone, jsonb)',
     'svc_nl_store_payload(text, uuid, text, bytea)', 'svc_nl_subscribe(text, jsonb, text, bytea, bytea)', 'svc_nl_suppress(bytea, text)', 'svc_nl_undo(uuid, integer, uuid)',
     'svc_nl_unsubscribe(uuid, integer, timestamp with time zone, boolean)', 'svc_nl_wake_due()', 'svc_nl_worker_begin(uuid)',
     'svc_set_venue_geocode(uuid, double precision, double precision, text)',
     'svc_submission_approve(uuid, jsonb)', 'svc_submission_create(jsonb)', 'svc_submission_decline(uuid, text)',
     'svc_submission_finalize(uuid, text)', 'svc_submission_map_calendar(uuid, text, text)', 'svc_submission_media_verify(uuid, smallint, jsonb)',
     'svc_submission_notify_claim(uuid, integer)', 'svc_submission_notify_mark(uuid, uuid, text, text, integer)',
     'svc_submission_notify_payload(uuid)', 'svc_submission_notify_prepare(uuid, uuid)', 'svc_submission_upload_slots(uuid, text)', 'svc_submission_stop_series(uuid, boolean)', 'svc_submission_storage_claim(integer)',
     'svc_submission_storage_mark(uuid, text)', 'svc_submission_sweep()',
     'svc_takedown_ack_claim(bigint)', 'svc_takedown_ack_event(text, text, uuid, text)', 'svc_takedown_ack_mark(bigint, text, text)', 'svc_weekly_report()']) x),
  'AC-M1-05 / Autopilot AC-M1-02 / Newsletter N1 + N3 + Takedown T3 (3) + Organizer submissions service_role EXECUTE is exactly the fifty-four svc_* routines');
select is(pg_temp.fn_list('service_role', 'private'), '{}'::text[], 'service_role executes nothing in private');
select is(pg_temp.fn_list('anon', 'private'), '{}'::text[], 'anon executes nothing in private');
select is(pg_temp.fn_list('authenticated', 'private'), '{}'::text[], 'authenticated executes nothing in private');

-- (5b) AC-W1-17 role statement timeouts, set by the W1 migration (not the platform default)
select ok((select 'statement_timeout=3s' = any (rolconfig) from pg_roles where rolname = 'anon'), 'AC-W1-17 anon has statement_timeout=3s');
select ok((select 'statement_timeout=8s' = any (rolconfig) from pg_roles where rolname = 'authenticated'), 'AC-W1-17 authenticated has statement_timeout=8s');

-- (6) every SECURITY DEFINER function is owned by postgres
select is(
  array(select format('%s.%s', n.nspname, p.proname)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prosecdef and pg_get_userbyid(p.proowner) <> 'postgres' order by 1),
  '{}'::text[], 'every SECURITY DEFINER function is owned by postgres');
select ok(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prosecdef) >= 20,
  'M0 + M1 define their security definer functions (non-vacuous owner check)');
select is(
  array(select format('%s.%s', n.nspname, p.proname)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prosecdef and p.proconfig is distinct from array['search_path=""'] order by 1),
  '{}'::text[], 'every SECURITY DEFINER function pins search_path = ''''');

select * from finish();
rollback;
