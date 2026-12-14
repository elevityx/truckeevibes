-- Amendment N2-F1 (Spec_Newsletter §5.4, AC-N2-04b): the freshness gate disagreed with the ingest scheduler.
-- 1. 'partial' (added by 20261210000200_calendar_coverage after nl_fresh was written) is a successful read: its items are
--    applied exactly like 'ok'. It now counts for the ratio and for the sweep.
-- 2. Dormant sources leave the denominator: an eligible source with no ok/partial/not_modified run in
--    (p_at - greatest(7 days, 3 x cadence), p_at] is a source-health problem (blocked, broken; the source-health alert
--    already reports it), not a sign that this week's sweep is missing. Floor: when dormant sources are more than a quarter
--    of the eligible set, nothing is excluded (fails closed on a wide outage).
-- Only private.nl_fresh changes (create or replace keeps its signature and ACL). Idempotent.
create or replace function private.nl_fresh(p_at timestamptz) returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare n int; n_live int; ok int; swept boolean;
begin
  select count(*)::int,
         (count(*) filter (where lr.fin > p_at - greatest(interval '7 days', 3 * private.cadence_interval(s.cadence))))::int,
         (count(*) filter (where lr.fin > p_at - private.cadence_interval(s.cadence) - interval '1 hour'))::int,
         coalesce(bool_or(lr.fin > p_at - interval '4 hours'), false)
    into n, n_live, ok, swept
    from public.sources s
    left join lateral (
      select max(r.finished_at) as fin from public.source_runs r
       where r.source_id = s.id and r.status in ('ok','partial','not_modified') and r.finished_at <= p_at) lr on true
   where s.id in (select private.nl_eligible_sources());
  if n = 0 then return null; end if;
  if not swept then return 0; end if;
  -- every fresh source is also live (cadence + 1 h < greatest(7 days, 3 x cadence)), so ok <= n_live
  if n_live::numeric >= 0.75 * n then
    return ok::numeric / n_live::numeric;
  end if;
  return ok::numeric / n::numeric;
end $$;
