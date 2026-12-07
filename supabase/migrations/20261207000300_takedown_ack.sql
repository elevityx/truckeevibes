-- Takedown autopilot T3 (#193, Spec_Takedown_Autopilot §I2/§I3/§P-8/§P-9): the one neutral note to the person who wrote to takedown@.
-- The ack columns on takedown_requests, the note queue and its predicate (takedown_ack_queue + takedown_ack_check), the three service_role
-- calls the weekly-email and newsletter-events functions use (claim, mark, provider event), takedown_report with the note column, and
-- run_notify with the kind takedown_ack.
-- Idempotent: columns `if not exists`, functions `create or replace`, the canonical grant block last (plus exactly the three grants below).
-- takedown_ack_queue and takedown_ack_check are reachable by no API role; the runner calls the queue as postgres. The three svc_takedown_ack_*
-- are granted to service_role only. Callers serialize on the takedown lock pg_advisory_xact_lock(7311046301); nothing here takes the cluster
-- drain lock 7311046001, so none of it can raise `busy`.
-- Every ack_state other than null is terminal for queueing. The only transitions: null -> queued | skip_*; queued -> sending | skip_* (claim) or
-- skip_lost (sweep); sending -> sent | failed | unconfirmed | skip_budget (mark); sending | sent | unconfirmed -> complained | bounced (provider event).

-- 1 Columns (staff-only table, so no new grant)
alter table private.takedown_requests add column if not exists ack_ref uuid unique;
alter table private.takedown_requests add column if not exists ack_state text
  check (ack_state ~ '^(queued|sending|sent|failed|unconfirmed|complained|bounced|skip_[a-z_]{1,20})$');
alter table private.takedown_requests add column if not exists ack_at timestamptz;
alter table private.takedown_requests add column if not exists ack_code text check (ack_code ~ '^[a-z0-9_]{1,40}$');
alter table private.takedown_requests add column if not exists ack_last_event text check (ack_last_event ~ '^[A-Za-z0-9_.-]{1,100}$');

-- 2 takedown_ack_check (§P-8 predicate): 'ok' or the first failing code. Pure read; the caller holds the takedown lock and the row.
create or replace function private.takedown_ack_check(r private.takedown_requests, p_now timestamptz) returns text
language plpgsql stable set search_path = '' as $$
declare v_addr text; v_pt date := (p_now at time zone 'America/Los_Angeles')::date;
begin
  if not private.takedown_runner_ok() then return 'switch'; end if;
  if r.origin <> 'mail' then return 'origin'; end if;
  if r.dup_of is not null then return 'dup'; end if;
  if r.auto_kind is not null then return 'auto'; end if;
  if r.kind not in ('remove_events', 'stop_source', 'correction', 'add_calendar', 'other') then return 'kind'; end if;
  if r.legal or (r.parsed -> 'legal_language') = 'true'::jsonb then return 'legal'; end if;
  if r.envelope_from is null or r.header_from is null or lower(r.envelope_from) <> lower(r.header_from) then return 'from_mismatch'; end if;
  if split_part(lower(r.header_from), '@', 1) ~ '^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?([+._-].*)?)$' then return 'noreply'; end if;
  if r.received_at < p_now - interval '48 hours' then return 'late'; end if;
  if r.auth = 'fail' then return 'auth_fail'; end if;
  v_addr := lower(btrim(r.header_from));
  if exists (select 1 from private.takedown_requests q
              where q.id <> r.id and lower(btrim(q.header_from)) = v_addr and q.ack_state in ('complained', 'bounced')) then return 'blocked'; end if;
  if exists (select 1 from private.takedown_requests q
              where q.id <> r.id and lower(btrim(q.header_from)) = v_addr and q.ack_state in ('queued', 'sending', 'sent', 'unconfirmed')
                and q.ack_at > p_now - interval '7 days') then return 'recent'; end if;
  if exists (select 1 from private.nl_suppressions z where z.email_hash = extensions.digest(v_addr, 'sha256')) then return 'suppressed'; end if;
  if (select count(*) from private.takedown_requests q
       where q.id <> r.id and q.ack_state in ('queued', 'sending', 'sent', 'unconfirmed', 'complained', 'bounced')
         and (q.ack_at at time zone 'America/Los_Angeles')::date = v_pt) >= 5 then return 'day_cap'; end if;
  return 'ok';
end $$;

-- 3 takedown_ack_queue (§P-8): sweep stale queued rows, then queue (or skip) this request. Returns the request's ack_state, 'ack_off'
--   (nothing stored) when p_ack_on is false, or null when there is no such request.
create or replace function private.takedown_ack_queue(p_request bigint, p_ack_on boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare r private.takedown_requests; v_code text; v_rid bigint; v_now timestamptz := now();
begin
  perform pg_advisory_xact_lock(7311046301);
  update private.takedown_requests set ack_state = 'skip_lost', updated_at = v_now
   where ack_state = 'queued' and ack_at < v_now - interval '60 minutes';
  select * into r from private.takedown_requests x where x.id = p_request for update;
  if not found then return null; end if;
  if r.ack_state is not null then return r.ack_state; end if;
  if p_ack_on is not true then return 'ack_off'; end if;
  v_code := private.takedown_ack_check(r, v_now);
  if v_code <> 'ok' then
    update private.takedown_requests set ack_state = 'skip_' || v_code, ack_at = v_now, updated_at = v_now where id = r.id;
    return 'skip_' || v_code;
  end if;
  update private.takedown_requests set ack_state = 'queued', ack_at = v_now, ack_ref = coalesce(ack_ref, gen_random_uuid()), updated_at = v_now
   where id = r.id;
  v_rid := private.run_notify('takedown_ack', r.id);
  if v_rid is null then
    update private.takedown_requests set ack_state = 'skip_notify', updated_at = v_now where id = r.id;
    return 'skip_notify';
  end if;
  return 'queued';
end $$;

-- 4 svc_takedown_ack_claim: queued -> sending, after the predicate is checked again. {to, ack_ref, message_id}, or null.
create or replace function public.svc_takedown_ack_claim(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r private.takedown_requests; v_code text; v_now timestamptz := now();
begin
  perform pg_advisory_xact_lock(7311046301);
  select * into r from private.takedown_requests x where x.id = p_id for update;
  if not found or r.ack_state is distinct from 'queued' then return null; end if;
  v_code := private.takedown_ack_check(r, v_now);
  if v_code <> 'ok' then
    update private.takedown_requests set ack_state = 'skip_' || v_code, updated_at = v_now where id = r.id;
    return null;
  end if;
  update private.takedown_requests set ack_state = 'sending', updated_at = v_now where id = r.id;
  return jsonb_build_object('to', r.header_from, 'ack_ref', r.ack_ref, 'message_id', r.message_id);
end $$;

-- 5 svc_takedown_ack_mark: only a sending row, and only to sent | failed | unconfirmed | skip_budget; anything else is false.
create or replace function public.svc_takedown_ack_mark(p_id bigint, p_status text, p_code text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  if p_status is null or p_status not in ('sent', 'failed', 'unconfirmed', 'skip_budget')
     or p_code is null or p_code !~ '^[a-z0-9_]{1,40}$' then
    return false;
  end if;
  perform pg_advisory_xact_lock(7311046301);
  update private.takedown_requests set ack_state = p_status, ack_code = p_code, updated_at = now()
   where id = p_id and ack_state = 'sending';
  get diagnostics v_n = row_count;
  return v_n = 1;
end $$;

-- 6 svc_takedown_ack_event (§P-9): a Resend webhook about a note (tag td_ref). complained | bounced | ignored | unknown. Never touches nl_*.
create or replace function public.svc_takedown_ack_event(p_svix_id text, p_type text, p_ref uuid, p_bounce_kind text) returns text
language plpgsql security definer set search_path = '' as $$
declare r private.takedown_requests; v_to text;
begin
  if p_svix_id is null or p_svix_id !~ '^[A-Za-z0-9_.-]{1,100}$' then raise exception 'invalid_input' using errcode = '22023'; end if;
  if p_ref is null then return 'unknown'; end if;
  perform pg_advisory_xact_lock(7311046301);
  select * into r from private.takedown_requests x where x.ack_ref = p_ref for update;
  if not found then return 'unknown'; end if;
  v_to := case when p_type = 'email.complained' then 'complained'
               when p_type = 'email.bounced' and p_bounce_kind = 'permanent' then 'bounced' end;
  if v_to is null or r.ack_state is null or r.ack_state not in ('sending', 'sent', 'unconfirmed') then
    update private.takedown_requests set ack_last_event = p_svix_id, updated_at = now() where id = r.id;
    return 'ignored';
  end if;
  update private.takedown_requests set ack_state = v_to, ack_last_event = p_svix_id, updated_at = now() where id = r.id;
  return v_to;
end $$;

-- 7 takedown_report: T1's body plus ack_state (a note still queued after 60 min is shown as skip_lost; typed fields only, never subject, body, address or message id).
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
                                                             'ticket_url', 'price', 'venue') then r.parsed #>> '{fix,field}' end,
      'ack_state', case when r.ack_state = 'queued' and r.ack_at < now() - interval '60 minutes' then 'skip_lost' else r.ack_state end)
      order by r.received_at, r.id), '[]'::jsonb) into v_rows
    from private.takedown_requests r
   where (r.received_at >= p_since and r.received_at < p_until)
      or r.state in ('needs_owner', 'acted')
      or (r.owner_answered_at >= p_since and r.owner_answered_at < p_until);
  return jsonb_build_object('state', v_state, 'rows', v_rows);
end $$;

-- 8 run_notify: T1's body (20261207000100_takedown_intake.sql §2.8) with the kind takedown_ack added (needs report >= 1, no reason).
create or replace function private.run_notify(p_kind text, p_report bigint default null, p_reason text default null) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_url text; v_key text; v_body jsonb;
begin
  if p_kind is null or p_kind not in ('weekly', 'heartbeat', 'daily', 'autopilot_down', 'takedown_ack') then return null; end if;
  if p_kind in ('weekly', 'heartbeat') and (p_report is not null or p_reason is not null) then return null; end if;
  if p_kind = 'daily' and (p_report is null or p_report < 1 or p_reason is not null) then return null; end if;
  if p_kind = 'autopilot_down' and (p_reason is null or p_reason not in ('no_report', 'failed', 'stuck', 'takedown_stale')
                                    or (p_report is not null and p_report < 1)) then
    return null;
  end if;
  if p_kind = 'takedown_ack' and (p_report is null or p_report < 1 or p_reason is not null) then return null; end if;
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

-- 9 Grants: the canonical block verbatim from 20261207000200_takedown_act.sql (2.6 Grants to EOF), plus exactly the three grants below.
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
grant execute on function public.svc_takedown_ack_claim(bigint) to service_role;
grant execute on function public.svc_takedown_ack_mark(bigint, text, text) to service_role;
grant execute on function public.svc_takedown_ack_event(text, text, uuid, text) to service_role;
