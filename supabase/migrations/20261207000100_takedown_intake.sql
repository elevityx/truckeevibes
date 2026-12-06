-- Takedown autopilot T1 (#193, Spec_Takedown_Autopilot §I2/§I3/§P-7): staff-only mail log, intake state, 3 h alarm.
-- Idempotent: tables `if not exists`, functions `create or replace`, the cron job unscheduled then scheduled, the canonical grant block last.
-- No table or function here is reachable by anon, authenticated or service_role; the runner reads and writes as postgres.

-- 1 Tables (staff-only: RLS enabled + forced, no policy, no grant)
create table if not exists private.takedown_requests (
  id bigint generated always as identity primary key,                 -- the owner's N
  origin text not null default 'mail' check (origin in ('mail', 'owner')),
  msg_key text not null unique check (msg_key ~ '^(m-[0-9]{8}T[0-9]{9}Z-[0-9a-f]{16}|owner-[0-9a-f]{32})$'),
  message_id text check (message_id ~ '^<[^<>[:space:][:cntrl:]]{1,200}>$'),
  received_at timestamptz not null,
  stored_at timestamptz not null default now(),
  envelope_from text check (char_length(envelope_from) <= 320 and envelope_from !~ '[[:space:][:cntrl:]<>]'),
  header_from text check (char_length(header_from) <= 320 and header_from !~ '[[:space:][:cntrl:]<>]'),
  from_domain text check (char_length(from_domain) <= 253 and from_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
  subject text check (char_length(subject) <= 200),
  body_text text check (octet_length(body_text) <= 8192),
  has_attachments boolean not null default false,
  truncated boolean not null default false,
  auth text not null default 'unknown' check (auth in ('unknown', 'pass', 'fail', 'none')),
  auto_kind text check (auto_kind in ('auto_reply', 'bounce', 'list', 'own_domain')),
  legal boolean not null default false,
  links text[] not null default '{}' check (cardinality(links) <= 10
         and array_position(links, null) is null
         and array_to_string(links, ',') ~ '^([a-z0-9-]{3,60}-[a-z0-9]{6}(,[a-z0-9-]{3,60}-[a-z0-9]{6})*)?$'),
  dup_of bigint references private.takedown_requests(id),
  kind text not null default 'unclassified'
       check (kind in ('remove_events', 'stop_source', 'correction', 'add_calendar', 'spam', 'other', 'unclassified')),
  parsed jsonb, resolved jsonb,
  state text not null default 'new' check (state in ('new', 'acted', 'needs_owner', 'done', 'declined', 'restored', 'ignored')),
  ask text check (ask in ('keep_or_restore', 'approve', 'apply_fix', 'owner_set', 'decide')),
  classify_attempts smallint not null default 0, retry_after timestamptz,
  site_state text check (site_state in ('pending', 'cleared', 'failed', 'unclear')),
  site_drop integer not null default 0 check (site_drop >= 0),
  deploy_attempts smallint not null default 0,
  site_cleared_at timestamptz,
  owner_answer text check (owner_answer in ('ok', 'restore', 'no', 'set', 'stop')),
  owner_answered_at timestamptz,
  updated_at timestamptz not null default now());
create index if not exists takedown_requests_open_idx on private.takedown_requests (state, received_at);
create index if not exists takedown_requests_msgid_idx on private.takedown_requests (message_id) where message_id is not null;

create table if not exists private.takedown_state (
  id boolean primary key default true check (id),
  armed_at timestamptz, last_ok_at timestamptz,
  last_error_code text check (last_error_code ~ '^[a-z_]{1,40}$'), last_error_at timestamptz,
  alarm_request_id bigint, alarm_at timestamptz, alarm_ok boolean,
  updated_at timestamptz not null default now());
insert into private.takedown_state (id) values (true) on conflict do nothing;
alter table private.takedown_requests enable row level security; alter table private.takedown_requests force row level security;
alter table private.takedown_state    enable row level security; alter table private.takedown_state    force row level security;

-- 2 Functions. Takedown lock: pg_advisory_xact_lock(7311046301) (unused elsewhere; the repo uses 7311046001/101/202/203).
-- 2.1 takedown_ingest: keys are an allowlist; table CHECKs validate the values. A message_id seen in the 14 days before this
--     request's received_at makes it a duplicate (dup_of = the first such request, state ignored).
create or replace function private.takedown_ingest(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id bigint; v_dup bigint; v_mid text; v_recv timestamptz; v_state text; v_key text;
  v_allowed constant text[] := array['msg_key', 'received_at', 'envelope_from', 'header_from', 'from_domain', 'message_id',
                                     'subject', 'body_text', 'has_attachments', 'truncated', 'auto_kind', 'legal', 'links'];
  v_links text[]; v_el jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'payload must be an object' using errcode = '22023'; end if;
  for v_key in select jsonb_object_keys(p) loop
    if v_key <> all (v_allowed) then raise exception 'unknown key' using errcode = '22023'; end if;
  end loop;
  perform pg_advisory_xact_lock(7311046301);
  v_recv := (p ->> 'received_at')::timestamptz;
  v_mid := p ->> 'message_id';
  v_links := '{}';
  if p ? 'links' and jsonb_typeof(p -> 'links') <> 'null' then
    if jsonb_typeof(p -> 'links') <> 'array' then raise exception 'links must be an array' using errcode = '22023'; end if;
    for v_el in select e from jsonb_array_elements(p -> 'links') e loop
      if jsonb_typeof(v_el) <> 'string' or (v_el #>> '{}') !~ '^[a-z0-9-]{3,60}-[a-z0-9]{6}$' then
        raise exception 'bad link' using errcode = '22023';
      end if;
      v_links := v_links || (v_el #>> '{}');
    end loop;
  end if;
  if v_mid is not null and v_recv is not null then
    select r.id into v_dup from private.takedown_requests r
     where r.message_id = v_mid and r.msg_key <> coalesce(p ->> 'msg_key', '')
       and r.received_at > v_recv - interval '14 days'
     order by r.id limit 1;
  end if;
  v_state := case when v_dup is not null then 'ignored' else 'new' end;
  insert into private.takedown_requests (msg_key, received_at, envelope_from, header_from, from_domain, message_id, subject, body_text,
                                         has_attachments, truncated, auto_kind, legal, links, dup_of, state)
    values (p ->> 'msg_key', v_recv, p ->> 'envelope_from', p ->> 'header_from', p ->> 'from_domain', v_mid, p ->> 'subject',
            p ->> 'body_text', coalesce((p ->> 'has_attachments')::boolean, false), coalesce((p ->> 'truncated')::boolean, false),
            p ->> 'auto_kind', coalesce((p ->> 'legal')::boolean, false), v_links, v_dup, v_state)
    on conflict (msg_key) do nothing
    returning id into v_id;
  if v_id is null then
    select r.id into v_id from private.takedown_requests r where r.msg_key = p ->> 'msg_key';
    return jsonb_build_object('id', v_id, 'new', false);
  end if;
  return jsonb_build_object('id', v_id, 'new', true, 'dup_of', v_dup);
end $$;

-- 2.2 takedown_update: only the runner-owned columns; table CHECKs validate the values.
create or replace function private.takedown_update(p_id bigint, p jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_key text;
  v_allowed constant text[] := array['kind', 'parsed', 'resolved', 'state', 'ask', 'classify_attempts', 'retry_after', 'site_state',
                                     'deploy_attempts', 'site_cleared_at', 'owner_answer', 'owner_answered_at'];
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'patch must be an object' using errcode = '22023'; end if;
  for v_key in select jsonb_object_keys(p) loop
    if v_key <> all (v_allowed) then raise exception 'unknown key' using errcode = '22023'; end if;
  end loop;
  perform pg_advisory_xact_lock(7311046301);
  update private.takedown_requests r set
    kind = case when p ? 'kind' then p ->> 'kind' else r.kind end,
    parsed = case when p ? 'parsed' then nullif(p -> 'parsed', 'null'::jsonb) else r.parsed end,
    resolved = case when p ? 'resolved' then nullif(p -> 'resolved', 'null'::jsonb) else r.resolved end,
    state = case when p ? 'state' then p ->> 'state' else r.state end,
    ask = case when p ? 'ask' then p ->> 'ask' else r.ask end,
    classify_attempts = case when p ? 'classify_attempts' then (p ->> 'classify_attempts')::smallint else r.classify_attempts end,
    retry_after = case when p ? 'retry_after' then (p ->> 'retry_after')::timestamptz else r.retry_after end,
    site_state = case when p ? 'site_state' then p ->> 'site_state' else r.site_state end,
    deploy_attempts = case when p ? 'deploy_attempts' then (p ->> 'deploy_attempts')::smallint else r.deploy_attempts end,
    site_cleared_at = case when p ? 'site_cleared_at' then (p ->> 'site_cleared_at')::timestamptz else r.site_cleared_at end,
    owner_answer = case when p ? 'owner_answer' then p ->> 'owner_answer' else r.owner_answer end,
    owner_answered_at = case when p ? 'owner_answered_at' then (p ->> 'owner_answered_at')::timestamptz else r.owner_answered_at end,
    updated_at = now()
   where r.id = p_id;
  return found;
end $$;

-- 2.3 takedown_mark / takedown_arm
create or replace function private.takedown_mark(p_ok boolean, p_code text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(p_ok, false) then
    update private.takedown_state set last_ok_at = now(), updated_at = now() where id;
  else
    if p_code is null or p_code !~ '^[a-z_]{1,40}$' then raise exception 'bad error code' using errcode = '22023'; end if;
    update private.takedown_state set last_error_code = p_code, last_error_at = now(), updated_at = now() where id;
  end if;
end $$;

create or replace function private.takedown_arm(p_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v private.takedown_state;
begin
  update private.takedown_state set armed_at = case when coalesce(p_on, false) then now() end, updated_at = now()
   where id returning * into v;
  return jsonb_build_object('armed_at', v.armed_at, 'last_ok_at', v.last_ok_at, 'last_error_code', v.last_error_code,
                            'last_error_at', v.last_error_at, 'alarm_at', v.alarm_at, 'alarm_ok', v.alarm_ok);
end $$;

-- 2.4 takedown_open_work: clean new requests that are due, plus requests whose site change is pending (invoker).
create or replace function private.takedown_open_work(p_now timestamptz default now()) returns integer
language sql stable set search_path = '' as $$
  select count(*)::integer from private.takedown_requests r
   where (r.state = 'new' and r.dup_of is null and r.auto_kind is null and coalesce(r.retry_after, '-infinity'::timestamptz) <= p_now)
      or r.site_state = 'pending'
$$;

-- 2.5 takedown_report: typed fields only (never subject, body, address or message id).
create or replace function private.takedown_report(p_since timestamptz, p_until timestamptz) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_state jsonb; v_rows jsonb;
begin
  select jsonb_build_object('armed_at', s.armed_at, 'last_ok_at', s.last_ok_at, 'last_error_code', s.last_error_code,
                            'last_error_at', s.last_error_at) into v_state
    from private.takedown_state s where s.id;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'origin', r.origin, 'kind', r.kind, 'state', r.state, 'ask', r.ask, 'legal', r.legal, 'auto_kind', r.auto_kind,
      'dup_of', r.dup_of, 'from_domain', r.from_domain, 'received_at', r.received_at, 'site_state', r.site_state,
      'site_cleared_at', r.site_cleared_at, 'owner_answer', r.owner_answer, 'owner_answered_at', r.owner_answered_at,
      'slugs', coalesce((select jsonb_agg(distinct s2) from (select e ->> 'event_slug' as s2
                           from jsonb_array_elements(case when jsonb_typeof(r.resolved #> '{events,linked}') = 'array'
                                                          then r.resolved #> '{events,linked}' else '[]'::jsonb end) e) z
                          where s2 ~ '^[a-z0-9-]{3,60}-[a-z0-9]{6}$'), '[]'::jsonb),
      'source_slug', case when r.resolved #>> '{source,slug}' ~ '^[a-z0-9][a-z0-9-]{0,79}$' then r.resolved #>> '{source,slug}' end,
      'fix_field', case when r.parsed #>> '{fix,field}' in ('title', 'date', 'start_time', 'end_time', 'all_day', 'organizer_url',
                                                             'ticket_url', 'price', 'venue') then r.parsed #>> '{fix,field}' end)
      order by r.received_at, r.id), '[]'::jsonb) into v_rows
    from private.takedown_requests r
   where (r.received_at >= p_since and r.received_at < p_until)
      or r.state in ('needs_owner', 'acted')
      or (r.owner_answered_at >= p_since and r.owner_answered_at < p_until);
  return jsonb_build_object('state', v_state, 'rows', v_rows);
end $$;

-- 2.6 takedown_http_outcome: what happened to a pg_net alarm request. Never raises (pg_net keeps responses about 6 h).
create or replace function private.takedown_http_outcome(p_id bigint) returns text
language plpgsql security definer set search_path = '' as $$
declare v_code integer; v_body text; v_sent boolean;
begin
  select r.status_code, r.content into v_code, v_body from net._http_response r where r.id = p_id;
  if not found then return 'unknown'; end if;
  begin v_sent := (v_body::jsonb ->> 'sent') = 'true'; exception when others then v_sent := false; end;
  return case when v_code between 200 and 299 and coalesce(v_sent, false) then 'sent' else 'not_sent' end;
exception when others then
  return 'unknown';
end $$;

-- 2.7 check_takedown (cron :45): alarm when the mailbox has not been read for 3 h. Own notify_log kind (takedown_stale), so it never
--     takes check_autopilot's autopilot_down slot, and the other way round.
create or replace function private.check_takedown(p_now timestamptz default now()) returns text
language plpgsql security definer set search_path = '' as $$
declare c private.autopilot_control; s private.takedown_state; v text; v_rid bigint;
begin
  select * into c from private.autopilot_control x where x.id;
  if not coalesce(c.enabled, false) then return 'off'; end if;
  select * into s from private.takedown_state x where x.id for update;
  if s.armed_at is null then return 'not_armed'; end if;
  if greatest(s.last_ok_at, s.armed_at, c.changed_at) > p_now - interval '3 hours' then return 'ok'; end if;
  if s.alarm_at > p_now - interval '20 hours' then
    if s.alarm_ok is null and s.alarm_request_id is not null then
      v := private.takedown_http_outcome(s.alarm_request_id);
      if v <> 'unknown' then
        s.alarm_ok := (v = 'sent');
        update private.takedown_state set alarm_ok = s.alarm_ok, updated_at = now() where id;
      end if;
    end if;
    if s.alarm_ok then return 'quiet'; end if;
    if s.alarm_ok is null and (select count(*) from private.notify_log n
                                where n.kind = 'takedown_stale' and n.sent_at > p_now - interval '20 hours') >= 3 then
      return 'quiet_fallback';
    end if;
  end if;
  v_rid := private.run_notify('autopilot_down', null, 'takedown_stale');
  if v_rid is null then return 'notify_unconfigured'; end if;
  insert into private.notify_log (kind, sent_at) values ('takedown_stale', p_now);
  update private.takedown_state set alarm_request_id = v_rid, alarm_at = p_now, alarm_ok = null, updated_at = now() where id;
  return 'alarm';
end $$;

select cron.unschedule(j.jobid) from cron.job j where j.jobname = 'tv-takedown-watch';
select cron.schedule('tv-takedown-watch', '45 * * * *', $$select private.check_takedown()$$);

-- 2.8 run_notify: 20261201000100_autopilot.sql:305-328 with takedown_stale added to the autopilot_down reasons.
create or replace function private.run_notify(p_kind text, p_report bigint default null, p_reason text default null) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_url text; v_key text; v_body jsonb;
begin
  if p_kind is null or p_kind not in ('weekly', 'heartbeat', 'daily', 'autopilot_down') then return null; end if;
  if p_kind in ('weekly', 'heartbeat') and (p_report is not null or p_reason is not null) then return null; end if;
  if p_kind = 'daily' and (p_report is null or p_report < 1 or p_reason is not null) then return null; end if;
  if p_kind = 'autopilot_down' and (p_reason is null or p_reason not in ('no_report', 'failed', 'stuck', 'takedown_stale')
                                    or (p_report is not null and p_report < 1)) then
    return null;
  end if;
  v_body := jsonb_build_object('kind', p_kind);
  if p_report is not null then v_body := v_body || jsonb_build_object('report', p_report); end if;
  if p_reason is not null then v_body := v_body || jsonb_build_object('reason', p_reason); end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'notify_function_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'notify_cron_secret';
  if coalesce(v_url, '') = '' or coalesce(v_key, '') = '' then return null; end if;   -- not configured: no-op
  if not private.notify_url_ok(v_url) then return null; end if;                        -- only ever this project's function
  return net.http_post(
    url := v_url,
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_key, 'Content-Type', 'application/json'),
    body := v_body,
    timeout_milliseconds := 30000);
end $$;

-- 2.9 retention_sweep: 20261201000100_autopilot.sql:357-375 plus: requests received more than 400 days ago lose their identifying text.
create or replace function private.retention_sweep() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform set_config('tv.retention', 'on', true);
  delete from public.review_cards c
   where (c.status = 'closed' and c.created_at < now() - interval '400 days')
      or c.held_run_id in (select h.run_id from public.held_runs h where h.created_at < now() - interval '400 days');
  delete from public.held_runs h where h.created_at < now() - interval '400 days';
  delete from public.source_runs r
   where r.finished_at < now() - interval '90 days'
     and not exists (select 1 from public.held_runs h where h.run_id = r.id);
  delete from private.ingest_grants g where g.issued_at < now() - interval '30 days';
  delete from private.ingest_nonces n where n.seen_at < now() - interval '1 day';
  delete from public.source_event_versions v where v.accepted_at < now() - interval '400 days';
  delete from public.event_changes ec where ec.at < now() - interval '400 days';
  delete from public.source_events se where se.source_status = 'gone' and se.starts_at < now() - interval '30 days';
  delete from private.autopilot_reports ar where ar.created_at < now() - interval '400 days';
  delete from private.autopilot_log al where al.at < now() - interval '400 days';
  update private.takedown_requests t
     set envelope_from = null, header_from = null, subject = null, body_text = null, message_id = null, parsed = null
   where t.received_at < now() - interval '400 days'
     and (t.envelope_from is not null or t.header_from is not null or t.subject is not null or t.body_text is not null
          or t.message_id is not null or t.parsed is not null);
  perform set_config('tv.retention', 'off', true);
end $$;

-- 2.6 Grants: S1's cumulative block verbatim (20261203000500_duplicate_guard_core.sql:654-724), including admin_unmerge_event and admin_forget_not_duplicate.
-- 9 Grants (cumulative): deny everything, then the exact cumulative allowlist (N2 block + the six N3 svc_nl_* RPCs).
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
