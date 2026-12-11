-- Amendment UI-B6 (§16.26): used/superseded confirm links may return already for active subscribers.
create or replace function public.svc_nl_confirm(p_secret_hash bytea) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); c private.nl_challenges; sub private.nl_subscribers; v_hash bytea; v_ver integer;
begin
  select x.email_hash into v_hash from private.nl_challenges x where x.secret_hash = p_secret_hash;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  select * into sub from private.nl_subscribers s where s.email_hash = v_hash for update;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  select * into c from private.nl_challenges x where x.secret_hash = p_secret_hash for update;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  if c.consumed_at is not null then
    if sub.status = 'active'
       and coalesce(c.consumed_at, c.superseded_at) >= sub.confirmed_at
       and not exists (select 1 from private.nl_suppressions x where x.email_hash = c.email_hash)
       and c.expires_at + interval '30 days' > v_now then
      return jsonb_build_object('ok', true, 'already', true, 'public_id', sub.public_id, 'version', sub.token_version);
    end if;
    return '{"ok":false,"code":"used"}'::jsonb;
  end if;
  if c.superseded_at is not null then
    if sub.status = 'active'
       and coalesce(c.consumed_at, c.superseded_at) >= sub.confirmed_at
       and not exists (select 1 from private.nl_suppressions x where x.email_hash = c.email_hash)
       and c.expires_at + interval '30 days' > v_now then
      return jsonb_build_object('ok', true, 'already', true, 'public_id', sub.public_id, 'version', sub.token_version);
    end if;
    return '{"ok":false,"code":"superseded"}'::jsonb;
  end if;
  if c.expires_at <= v_now then return '{"ok":false,"code":"expired"}'::jsonb; end if;
  if sub.status = 'suppressed' or exists (select 1 from private.nl_suppressions x where x.email_hash = c.email_hash) then
    return '{"ok":false,"code":"suppressed"}'::jsonb;
  end if;
  v_ver := case when c.reopt then sub.token_version + 1 else sub.token_version end;
  update private.nl_subscribers
     set status = 'active', confirmed_at = v_now, token_version = v_ver,
         paused_until = case when c.reopt then null else paused_until end,
         unsubscribed_at = case when c.reopt then null else unsubscribed_at end,
         undo_nonce = null, undo_expires_at = null
   where id = sub.id;
  insert into private.nl_prefs (subscriber_id, weekly, monthly, updated_at)
    values (sub.id, coalesce((c.intent #>> '{prefs,weekly}')::boolean, true), coalesce((c.intent #>> '{prefs,monthly}')::boolean, true), v_now)
    on conflict (subscriber_id) do update set weekly = excluded.weekly, monthly = excluded.monthly, updated_at = excluded.updated_at;
  insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
    values (c.email_hash, case when c.reopt then 'regrant' else 'grant' end, sub.wording_version, sub.source, v_now);
  update private.nl_challenges set consumed_at = v_now where id = c.id;
  update private.nl_challenges set superseded_at = v_now
   where email_hash = c.email_hash and id <> c.id and consumed_at is null and superseded_at is null;
  perform private.nl_maybe_supabase_pro();
  return jsonb_build_object('ok', true, 'public_id', sub.public_id, 'version', v_ver);
end $$;

-- Restore the cumulative EXECUTE allowlist after function definitions.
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