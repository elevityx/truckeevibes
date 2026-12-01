-- Coverage Gaps B2 (#78, Spec_Coverage_Gaps). Two feeds at trust auto (gate: the offline replay AC-CG-24 passed before merge,
-- Spec_Kids_Live DR-K4 precedent): Incline Village Library (Washoe LibCal on its own domain) and Tahoe City Downtown Association
-- (reuses the disabled link-only `visit-tahoe-city` row). Data only: no function is created or replaced, so this migration
-- intentionally has no revoke/grant block (the allowlist is unchanged and pgTAP 01 still asserts it). Idempotent.

-- 1 Incline Village Library
insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, config) values
  ('libcal-incline', 'Incline Village Library (Washoe County Library)',
   'https://events.washoecountylibrary.us/calendar?cid=12809&t=d&cam%5B%5D=1941',
   array['events.washoecountylibrary.us'], 'rss_libcal', 'municipal'::public.source_class, '24h', 1,
   '{"feedUrl":"https://events.washoecountylibrary.us/rss.php?cid=12809&m=month&cam=1941","campus":"Incline Village Library","tz":"America/Los_Angeles","venueName":"Incline Village Library","address":"845 Alder Ave, Incline Village, NV 89451","town":"Incline Village","lat":39.250886,"lng":-119.956547}'::jsonb)
  on conflict (slug) do nothing;

-- 2 Tahoe City Downtown Association: the existing disabled link-only row becomes a Tribe reader (class dmo, priority 50).
update public.sources
   set name = 'Tahoe City Downtown Association', family = 'tribe', class = 'dmo'::public.source_class, cadence = '24h', page_cap = 2,
       allowed_hosts = array['visittahoecity.org'],
       config = '{"base":"https://visittahoecity.org","tz":"America/Los_Angeles","defaultCategories":["community"]}'::jsonb
 where slug = 'visit-tahoe-city' and family = 'html' and not enabled;   -- first application only (seed: html, link_only, disabled)

-- 3 Terms evidence through the gate, first application only (both rows start at ingest_disposition 'unknown'), so a re-run never
--   rewrites evidence or touches updated_at, and never replaces a later refreshed terms record.
do $$ begin
  if exists (select 1 from public.sources where slug = 'libcal-incline' and ingest_disposition = 'unknown') then
    perform private.record_source_terms('libcal-incline', 'permitted', array['feed']::text[], 'https://events.washoecountylibrary.us/robots.txt',
      '2a450735c2681370644e280bed76c551eb784eee2e9e8b54f0279ac7b8100a67', 'conductor', '2026-12-01', '2027-12-01',
      'No terms page on LibCal; public RSS subscribe feed; robots allows rss.php (crawl-delay 10). Facts + link only: no description or images.');
  end if;
  if exists (select 1 from public.sources where slug = 'visit-tahoe-city' and ingest_disposition = 'unknown') then
    perform private.record_source_terms('visit-tahoe-city', 'permitted', array['api']::text[], 'https://visittahoecity.org/robots.txt',
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'conductor', '2026-12-01', '2027-12-01',
      'No terms page (privacy policy only, no automated-access clause); robots.txt answers 204 empty; public events API. Facts + link only.');
  end if;
end $$;

-- 4 Robots fields (2026-11-30 fetch, repo robots-parser), first application only
update public.sources set robots_checked_at = '2026-12-01', robots_hash = '2a450735c2681370644e280bed76c551eb784eee2e9e8b54f0279ac7b8100a67',
       ai_bots_blocked = true where slug = 'libcal-incline' and robots_hash is null;
update public.sources set robots_checked_at = '2026-12-01', robots_hash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
       ai_bots_blocked = false where slug = 'visit-tahoe-city' and robots_hash is null;

-- 5 Enable at auto (normal UPDATE path); a no-op once both rows are enabled at auto
update public.sources set enabled = true, trust = 'auto'
 where slug in ('libcal-incline', 'visit-tahoe-city') and (not enabled or trust <> 'auto');

-- 6 Self-check over every attribute of the two rows
do $$ begin
  if (select count(*) from public.sources s join (values
        ('libcal-incline', 'Incline Village Library (Washoe County Library)', 'https://events.washoecountylibrary.us/calendar?cid=12809&t=d&cam%5B%5D=1941',
         array['events.washoecountylibrary.us'], 'rss_libcal', 'municipal', 1, array['feed'], '2a450735c2681370644e280bed76c551eb784eee2e9e8b54f0279ac7b8100a67', true,
         '{"feedUrl":"https://events.washoecountylibrary.us/rss.php?cid=12809&m=month&cam=1941","campus":"Incline Village Library","tz":"America/Los_Angeles","venueName":"Incline Village Library","address":"845 Alder Ave, Incline Village, NV 89451","town":"Incline Village","lat":39.250886,"lng":-119.956547}'::jsonb),
        ('visit-tahoe-city', 'Tahoe City Downtown Association', 'https://visittahoecity.org/events/',
         array['visittahoecity.org'], 'tribe', 'dmo', 2, array['api'], 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', false,
         '{"base":"https://visittahoecity.org","tz":"America/Los_Angeles","defaultCategories":["community"]}'::jsonb)
      ) e(slug, name, url, hosts, family, class, page_cap, methods, robots, ai, config)
      on s.slug = e.slug and s.name = e.name and s.homepage_url = e.url and s.allowed_hosts = e.hosts and s.family = e.family
         and s.class::text = e.class and s.page_cap = e.page_cap and s.cadence = '24h' and s.trust = 'auto' and s.enabled
         and not s.strict_auto and not s.manual_only and not s.opt_out and s.ingest_disposition = 'permitted'
         and s.allowed_methods = e.methods and s.terms_reviewed_by = 'conductor'
         and (s.terms_recheck_at at time zone 'UTC')::date = date '2027-12-01'
         and s.robots_hash = e.robots and s.ai_bots_blocked = e.ai and s.config = e.config) <> 2 then
    raise exception 'coverage_sources_state';
  end if;
end $$;