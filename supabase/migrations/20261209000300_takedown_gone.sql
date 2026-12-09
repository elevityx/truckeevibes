-- Takedown #216: private.list_gone_pages() for staff-only gone list (Amendment 12; build reads TV_GONE_PAGES).
-- Idempotent: drop public RPC if present, create private function + cumulative grant block from 20261209000200 (no list_gone_pages grant).

drop function if exists public.list_gone_pages();

create or replace function private.list_gone_pages()
returns jsonb
language sql stable set search_path = '' as $$
  with recursive latest_status as (
    select distinct on (c.event_id) c.event_id, c.decided_by, c.at
      from public.event_changes c
     where c.field = 'status'
     order by c.event_id, c.at desc, c.id desc
  ),
  gone_roots as (
    select e.id, e.slug, ls.at as takedown_at
      from public.events e
      join latest_status ls on ls.event_id = e.id
     where e.merged_into is null
       and e.status = 'hidden'
       and e.published_at is not null
       and e.slug ~ '^[a-z0-9-]{3,60}-[a-z0-9]{6}$'
       and ls.decided_by in ('rule:takedown_hide', 'rule:takedown_stop')
       and ls.at >= now() - interval '30 days'
       and e.starts_at < now() + interval '120 days'
       and coalesce(e.ends_at, e.starts_at + interval '3 hours') > now() - interval '30 days'
  ),
  rd0 as (
    select l.id as loser_id, l.slug as loser_slug, l.merged_into
      from public.events l
     where l.merged_into is not null and l.published_at is not null
       and l.slug ~ '^[a-z0-9-]{3,60}-[a-z0-9]{6}$'
       and exists (select 1 from public.event_changes c1 join public.event_changes c2
                     on c2.event_id = c1.event_id and c2.at = c1.at and c2.decided_by = c1.decided_by
                    where c1.event_id = l.id and c1.field = 'status' and c1.new_value = '"hidden"'::jsonb
                      and c1.old_value in ('"published"'::jsonb, '"cancelled"'::jsonb)
                      and c2.field = 'merged_into' and c2.new_value = to_jsonb(l.merged_into))),
  chain as (
    select r.loser_id, r.loser_slug, r.merged_into as cur, 1 as depth, array[r.loser_id, r.merged_into] as seen
      from rd0 r
    union all
    select c.loser_id, c.loser_slug, e.merged_into, c.depth + 1, c.seen || e.merged_into
      from chain c join public.events e on e.id = c.cur
     where e.merged_into is not null and c.depth < 10 and e.merged_into <> all (c.seen)
  ),
  gone_losers as (
    select distinct c.loser_slug as slug, g.takedown_at
      from chain c
      join gone_roots g on g.id = c.cur
  ),
  all_gone as (
    select slug, takedown_at from gone_roots
    union
    select slug, takedown_at from gone_losers
  ),
  totals as (
    select count(*)::int as total from all_gone
  )
  select jsonb_build_object(
    'total', (select total from totals),
    'capped', (select total from totals) > 400,
    'slugs', coalesce((
      select jsonb_agg(p.slug order by p.takedown_at desc, p.slug)
        from (select slug, takedown_at from all_gone order by takedown_at desc, slug limit 400) p
    ), '[]'::jsonb)
  )
$$;

revoke all on function private.list_gone_pages() from public, anon, authenticated, service_role;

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
grant execute on function public.list_regular_nights() to anon, authenticated;