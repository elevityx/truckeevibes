-- Coverage Gaps B1 (#71, Spec_Coverage_Gaps). The review-budget rule only alerts: it never writes public.sources and never closes cards.
-- Chamber and Alibi, silently demoted by the old rule, are read again at auto. visit-lake-tahoe, ttusd-te, ttusd-ths are not touched.
-- Idempotent: guarded writes, self-check on this migration's own rows.

-- 1 Function
create or replace function private.queue_budget() returns void
language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  -- A card "needed a person" when it is still open, a person decided it, or it expired unseen. System closures never count.
  for s in
    select x.id from public.sources x
     where x.enabled and x.trust <> 'link_only' and not x.manual_only
       and (select count(*) from public.review_cards c
             where c.source_id = x.id and c.kind in ('event', 'held_run')
               and (c.status = 'open' or c.decided_by is not null or c.decision = 'expired')
               and c.created_at > now() - interval '7 days') > 5
       and (select count(*) from public.review_cards c
             where c.source_id = x.id and c.kind in ('event', 'held_run')
               and (c.status = 'open' or c.decided_by is not null or c.decision = 'expired')
               and c.created_at <= now() - interval '7 days' and c.created_at > now() - interval '14 days') > 5
     order by x.id
     for update                                    -- row lock serializes the dedupe below; no column is written
  loop
    if not exists (select 1 from public.review_cards c
                    where c.source_id = s.id and c.kind = 'source_budget' and c.created_at > now() - interval '7 days') then
      insert into public.review_cards (kind, source_id) values ('source_budget', s.id);
    end if;
  end loop;
end $$;

-- 2 Revival
update public.sources
   set trust = 'auto', strict_auto = false, next_due_at = now(), etag = null, last_modified = null, content_hash = null
 where slug in ('truckee-chamber', 'alibi-truckee')
   and (trust <> 'auto' or strict_auto);

-- 3 Card acks
update public.review_cards c
   set status = 'closed', decision = 'budget_revived', decided_at = now(),
       reason = 'Source revived by migration 20261201000200 (#71): the budget rule now only alerts.'
 where c.kind = 'source_budget' and c.status = 'open'
   and c.source_id in (select id from public.sources where slug in ('truckee-chamber', 'alibi-truckee'));

-- 4 Self-check
do $$ begin
  if (select count(*) from public.sources
       where slug in ('truckee-chamber', 'alibi-truckee') and enabled and trust = 'auto' and not strict_auto
         and ingest_disposition = 'permitted' and terms_recheck_at > now()) <> 2
     or exists (select 1 from public.review_cards c join public.sources s on s.id = c.source_id
                 where s.slug in ('truckee-chamber', 'alibi-truckee') and c.kind = 'source_budget' and c.status = 'open')
     or (select p.prosrc from pg_proc p where p.oid = 'private.queue_budget()'::regprocedure) ~* 'update\s+public\.(sources|review_cards)'
  then
    raise exception 'queue_budget_alerts_state';
  end if;
end $$;

-- 5 Grants: deny everything, then the exact cumulative allowlist (unchanged from 20261201000100_autopilot.sql; this file creates no public function).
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