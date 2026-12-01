-- Owner rule (TruckeeVibes Learnings 2026-10-31; owner "auto once sane"): publish the pending Tahoe City Downtown events by hand,
-- because all-day items never auto-publish outside TTUSD. status_by_admin keeps the status through recompute.
-- Coverage Gaps B2 (#78). Run after the first live ingest: `supabase db query --linked -f scripts/visit-tahoe-city-owner-bulk-approve.sql`
-- Replace the placeholder UUIDs with live event ids from AC-CG-37 before running in production.
with ids(id) as (values ('<event-uuid-1>'::uuid), ('<event-uuid-2>'::uuid), ('<event-uuid-3>'::uuid)),
hit as (
  select e.id from public.events e join ids using (id)
   where e.status = 'pending' and not e.status_by_admin and e.merged_into is null
     and coalesce(e.ends_at, e.starts_at) >= now()
     and exists (select 1 from public.source_events se join public.sources s on s.id = se.source_id
                  where se.cluster_id = e.id and s.slug = 'visit-tahoe-city' and se.source_status = 'live')
     and not exists (select 1 from public.source_events se join public.sources s on s.id = se.source_id
                      where se.cluster_id = e.id and s.slug <> 'visit-tahoe-city' and se.source_status <> 'gone')
     and exists (select 1 from public.venues v where v.id = e.venue_id and v.lat is not null and not v.outside_region)
   for update of e),
upd as (
  update public.events e
     set status = 'published', status_by_admin = true, published_at = coalesce(e.published_at, now()), moderated_by = null, moderated_at = now()
    from hit where e.id = hit.id
      and e.status = 'pending' and not e.status_by_admin and e.merged_into is null
  returning e.id),
aud as (
  insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
  select id, 'status', '"pending"'::jsonb, '"published"'::jsonb, 'rule:owner_bulk_approve' from upd
  returning event_id)
update public.review_cards c
   set status = 'closed', decision = 'owner_bulk_approve', decided_at = now(),
       reason = 'Owner rule: Tahoe City Downtown all-day events published by the conductor (#78).'
 where c.kind = 'event' and c.status = 'open' and c.event_id in (select event_id from aud);