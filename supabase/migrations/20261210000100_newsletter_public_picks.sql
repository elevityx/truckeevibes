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