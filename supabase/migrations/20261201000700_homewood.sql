-- Homewood + region edge (#88, Spec_Coverage_Gaps_B3 Amendment H). Owner decision 2026-12-01 (verbatim): "homewood extend".
-- 1. Region `truckee` southern edge 39.09 (drive box) / 39.10 (local box) -> 39.07 for both, so Homewood Mountain Resort
--    (5145 West Lake Blvd, US Census geocoder 2026-12-01: 39.084097, -120.159576) is inside the region and lands in area
--    tahoe_city_west_shore (box 39.04-39.185, unchanged). Homewood is local West Shore, not "worth the drive".
--    private.lights_mirror_box('truckee') stays at 39.09 on purpose: it mirrors TruckeeLights' own eventBoundsAdmin, and
--    Lights' bounds are Lights' decision (widening only ours would mirror events Lights rejects). reno_carson is unchanged.
-- 2. `homewood`: a manual-only, automation-restricted source read in honest mode (our crawler UA, robots.txt, crawl-delay 10 s,
--    facts only) through the existing Tribe adapter, at trust review (the B3a pattern of 20261201000400_restricted_sources.sql;
--    owner decision 2026-11-30 on terms-restricted sources, C&D risk accepted).
-- Data only: no function, no grant block, no table. Idempotent: the region update is guarded on the old or target values, the
-- row is set up, gets its terms and is enabled only inside its first-application guard (a re-apply never re-enables a disabled
-- source, never resets trust and never overwrites newer terms evidence).

-- BEGIN region
update public.regions set drive_min_lat = 39.07, local_min_lat = 39.07
 where slug = 'truckee' and drive_min_lat in (39.09, 39.07) and local_min_lat in (39.10, 39.07)
   and (drive_min_lat <> 39.07 or local_min_lat <> 39.07);
-- END region

-- BEGIN rows
do $$ begin
  if exists (select 1 from public.sources where slug = 'homewood') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values ('homewood', 'Homewood Mountain Resort', 'https://skihomewood.com/', '{skihomewood.com}', 'tribe', 'venue'::public.source_class, '24h', 2, 'review'::public.source_trust, '{"base":"https://skihomewood.com","readMode":"honest","tz":"America/Los_Angeles","town":"Homewood","venue":{"name":"Homewood Mountain Resort","address":"5145 West Lake Blvd, Homewood, CA 96141","lat":39.084097,"lng":-120.159576}}'::jsonb);
  perform private.record_source_terms('homewood', 'permitted', array['api']::text[], 'https://skihomewood.com/terms/',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'homewood'), 'owner', '2026-12-01', '2027-12-01', 'Manual read only (owner 2026-11-30, C&D risk accepted); Homewood terms forbid bots; facts only, honest UA; region edge 39.07 (owner 2026-12-01); no venue OK');
  update public.sources set manual_only = true, automation_restricted = true where slug = 'homewood';
  update public.sources set enabled = true where slug = 'homewood';
end $$;
-- END rows

-- Self-check (identity only; never enabled/trust/terms values that ops may change later)
do $$ begin
  if not exists (select 1 from public.regions where slug = 'truckee'
                   and local_min_lat = 39.07 and local_max_lat = 39.50 and local_min_lng = -120.47 and local_max_lng = -119.88
                   and drive_min_lat = 39.07 and drive_max_lat = 39.60 and drive_min_lng = -120.47 and drive_max_lng = -119.60)
     or private.area_for(39.084097, -120.159576) is distinct from 'tahoe_city_west_shore'
     or not private.in_drive_box((select id from public.regions where slug = 'truckee'), 39.084097, -120.159576)
     or (select count(*) from public.sources where slug = 'homewood' and family = 'tribe' and allowed_hosts = array['skihomewood.com']
           and allowed_methods = array['api'] and page_cap = 2 and config ->> 'readMode' = 'honest' and not (config ? 'mapper')
           and manual_only and automation_restricted and not strict_auto) <> 1
     or exists (select 1 from public.sources where automation_restricted and not manual_only) then
    raise exception 'homewood_region_state';
  end if;
end $$;
