-- 2026-12-28: six sources answer our honest identity (TruckeeVibesBot/1.0, robots-permitted paths) with a Cloudflare managed
-- challenge (HTTP 403, `cf-mitigated: challenge`) on every read since 2026-11-30/12-01. Our request headers and fetch code did not
-- change; a plain curl with the same identity gets the same challenge. We do not solve or evade challenges, so these leave the
-- scheduled set (manual_only) and out of the newsletter freshness denominator. Re-enable when a site drops the challenge or the
-- owner arranges a feed. Idempotent; identity-guarded (only touches rows still enabled and not manual).
do $$ begin
  update public.sources
     set manual_only = true,
         terms_note = coalesce(terms_note || E'\n', '') || '2026-12-28: Cloudflare managed challenge (403, cf-mitigated: challenge) for our honest UA since 2026-11-30/12-01; not evaded; manual_only until the site lifts it.'
   where slug in ('ttusd-district','ttusd-nths','ttusd-acms','ttusd-nts','ttusd-tle','truckee-chamber')
     and not manual_only;
  if (select count(*) from public.sources where slug in ('ttusd-district','ttusd-nths','ttusd-acms','ttusd-nts','ttusd-tle','truckee-chamber') and manual_only) <> 6 then
    raise exception 'cloudflare_challenged_sources_state';
  end if;
end $$;
