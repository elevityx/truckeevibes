-- Public read of moderated organizer photos on event detail only (not list_events / api catalog).
-- Idempotent: create/replace only.

create or replace function public.public_event_media(p_event_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'v', 1,
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'path', em.public_path,
          'width', em.width,
          'height', em.height,
          'alt', em.alt_text
        )
        order by em.approved_at, em.id
      )
      from public.event_media em
      join public.events e on e.id = p_event_id
      where (em.event_id = e.id or (em.series_id is not null and em.series_id = e.series_id))
        and em.status = 'active'
        and e.status = 'published'
        and e.merged_into is null
    ), '[]'::jsonb)
  );
$$;

-- =============================================================================
-- Grants (cumulative allowlist tail)
-- =============================================================================
revoke all on all tables    in schema public, private from service_role;
revoke all on all sequences in schema public, private from service_role;
revoke execute on all functions in schema public  from public, anon, authenticated, service_role;
revoke execute on all functions in schema private from public, anon, authenticated, service_role;

grant execute on function public.svc_ingest_nonce(text) to service_role;
grant execute on function public.svc_issue_run_grants() to service_role;
grant execute on function public.svc_ingest_batch(text, jsonb, jsonb) to service_role;
grant execute on function public.svc_set_venue_geocode(uuid, double precision, double precision, text) to service_role;
grant execute on function public.svc_cluster_and_publish(integer) to service_role;
grant execute on function public.svc_weekly_report() to service_role;
grant execute on function public.svc_manual_grant(text) to service_role;
grant execute on function public.svc_manual_grant_requested(text) to service_role;
grant execute on function public.svc_autopilot_claim(bigint) to service_role;
grant execute on function public.svc_autopilot_mark(bigint, text, text) to service_role;
grant execute on function public.svc_autopilot_state() to service_role;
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
grant execute on function public.svc_takedown_ack_claim(bigint) to service_role;
grant execute on function public.svc_takedown_ack_mark(bigint, text, text) to service_role;
grant execute on function public.svc_takedown_ack_event(text, text, uuid, text) to service_role;
grant execute on function public.svc_submission_create(jsonb) to service_role;
grant execute on function public.svc_submission_upload_slots(uuid, text) to service_role;
grant execute on function public.svc_submission_media_verify(uuid, smallint, jsonb) to service_role;
grant execute on function public.svc_submission_finalize(uuid, text) to service_role;
grant execute on function public.svc_submission_notify_claim(uuid, integer) to service_role;
grant execute on function public.svc_submission_notify_payload(uuid) to service_role;
grant execute on function public.svc_submission_notify_prepare(uuid, uuid) to service_role;
grant execute on function public.svc_submission_notify_mark(uuid, uuid, text, text, integer) to service_role;
grant execute on function public.svc_submission_approve(uuid, jsonb) to service_role;
grant execute on function public.svc_submission_decline(uuid, text) to service_role;
grant execute on function public.svc_submission_map_calendar(uuid, text, text) to service_role;
grant execute on function public.svc_submission_stop_series(uuid, boolean) to service_role;
grant execute on function public.svc_submission_storage_claim(integer) to service_role;
grant execute on function public.svc_submission_storage_mark(uuid, text) to service_role;
grant execute on function public.svc_submission_sweep() to service_role;

grant execute on function public.admin_owner_minutes_7d() to authenticated;
grant execute on function public.list_event_pages() to anon, authenticated;
grant execute on function public.api_events_v1(text, text, integer, date, date, text[], text[], integer, text) to anon, authenticated;
grant execute on function public.admin_set_force_due(text, boolean) to authenticated;
grant execute on function public.admin_set_read_request(text, boolean) to authenticated;
grant execute on function public.admin_jobs(integer) to authenticated;
grant execute on function public.public_nl_enroll_open() to anon, authenticated;
grant execute on function public.public_nl_next_sends() to anon, authenticated;
grant execute on function public.public_nl_latest_picks() to anon, authenticated;
grant execute on function public.public_event_media(uuid) to anon, authenticated;
grant execute on function public.admin_nl_stats() to authenticated;
grant execute on function public.admin_unmerge_event(uuid) to authenticated;
grant execute on function public.admin_forget_not_duplicate(uuid, uuid) to authenticated;
grant execute on function public.list_regular_nights() to anon, authenticated;
grant execute on function public.admin_nl_overview(boolean) to authenticated;
grant execute on function public.admin_nl_subscribers(text, text, boolean, text, integer) to authenticated;
grant execute on function public.admin_nl_remove(uuid) to authenticated;
grant execute on function public.admin_nl_issues(boolean, text, integer) to authenticated;
grant execute on function public.admin_nl_issue(text) to authenticated;
grant execute on function public.admin_nl_health() to authenticated;
grant execute on function public.admin_submissions_list() to authenticated;
grant execute on function public.admin_submission_detail(uuid) to authenticated;
grant execute on function public.admin_retry_submission_notify(uuid) to authenticated;
grant execute on function public.list_sources_public() to anon, authenticated;
grant execute on function public.list_events(integer) to anon, authenticated;
grant execute on function public.admin_whoami() to authenticated;
grant execute on function public.admin_list_sources() to authenticated;
grant execute on function public.admin_set_source_enabled(text, boolean) to authenticated;
grant execute on function public.admin_set_source_trust(text, text) to authenticated;
grant execute on function public.admin_merge_events(uuid, uuid) to authenticated;
grant execute on function public.admin_add_suppression(text, text, text) to authenticated;
grant execute on function public.admin_card_open(uuid) to authenticated;
grant execute on function public.admin_decide_card(uuid, text, text, integer) to authenticated;
grant execute on function public.admin_queue(text, integer) to authenticated;
grant execute on function public.admin_set_event_status(uuid, text, text) to authenticated;
grant execute on function public.admin_unlock_field(uuid, text) to authenticated;
grant execute on function public.admin_update_event(uuid, jsonb) to authenticated;
grant execute on function public.admin_log_activity(text, integer) to authenticated;
grant execute on function public.admin_source_health() to authenticated;