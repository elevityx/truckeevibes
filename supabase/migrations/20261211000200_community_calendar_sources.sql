-- The lodge's published address and its embedded Google place record agree.
-- The lodge is in Tahoe City. Its verified locality takes precedence over the coarse, overlapping resort-area boxes.
-- Pin: https://tahoexc.org/location-hours/ (Google place CID 3939731803978596304).
insert into public.venues (name, normalized_name, address, town, area, lat, lng, geocoder, verified)
values ('Tahoe XC', private.normalize_title('Tahoe XC'), '925 Country Club Dr, Tahoe City, CA 96145',
  'Tahoe City', 'tahoe_city_west_shore', 39.1971686, -120.1063621, 'source', true)
on conflict (normalized_name, town) do nothing;

-- The resort's contact page gives this address. California's water board records its matching lodge point:
-- https://ciwqs.waterboards.ca.gov/ciwqs/readOnly/CiwqsReportServlet?reportID=173068&sortCol=4
with corrected_lodge as (
  insert into public.venues as existing (name, normalized_name, address, town, area, lat, lng, geocoder, verified)
  values ('Tahoe Donner Downhill Ski Resort', private.normalize_title('Tahoe Donner Downhill Ski Resort'),
    '11603 Slalom Way, Truckee, CA 96161', 'Truckee', 'truckee', 39.35519, -120.25904, 'source', true)
  on conflict (normalized_name, town) do update set
    address = excluded.address, area = excluded.area, lat = excluded.lat, lng = excluded.lng,
    place_id = null, geocoder = excluded.geocoder, verified = true
  where not existing.verified and not existing.outside_region and existing.geocoder is distinct from 'admin'
    and (existing.address is null or existing.address ilike '11603 Slalom Way%')
  returning id
)
update public.source_events se set needs_cluster = true
from corrected_lodge lodge
where se.venue_id = lodge.id and se.source_status <> 'gone';

do $$
declare
  xc_robots constant text := '34c737f4d850fe64ea43b27ef875f4a208f3a9ea2aca8d89a28cad5255cd8a6c';
begin
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config)
    values ('tahoe-xc', 'Tahoe XC', 'https://tahoexc.org/calendar/', array['tahoexc.org'], 'ics_eventsmanager', 'organizer', '24h', 1, 'review',
      '{"icsUrl":"https://tahoexc.org/calendar/?ical=1","icsFormat":"tribe_list","tz":"America/Los_Angeles","defaultCategories":["community"]}')
    on conflict (slug) do nothing;
  if found then
    perform private.record_source_terms('tahoe-xc', 'permitted', array['feed'], 'https://tahoexc.org/robots.txt', xc_robots,
      'conductor', '2026-12-10', '2027-12-10', 'Publisher links the iCalendar export. Robots permits this feed with a 10s delay. No terms link on homepage or calendar. Event facts and organizer links only.');
    update public.sources set robots_checked_at = '2026-12-10', robots_hash = xc_robots, ai_bots_blocked = true where slug = 'tahoe-xc';
    update public.sources set enabled = true where slug = 'tahoe-xc';
  end if;

  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, trust)
    values ('north-tahoe-pud', 'North Tahoe Public Utility District Recreation', 'https://ntpud.org/recreation-parks/things-to-do/events/',
      array['ntpud.org'], 'html', 'municipal', 'link_only') on conflict (slug) do nothing;
  if found then
    perform private.record_source_terms('north-tahoe-pud', 'permission_required', array[]::text[], 'https://ntpud.org/privacy-policy/',
      'af0211fa514a3feba1bbd8db0ec28bf3ccd497affd75e55ae56973118cc536c3', 'conductor', '2026-12-10', '2027-12-10',
      'Restrictions on Use of Materials covers information and requires separate authorization. Calendar offers personal subscription and export; no third-party republication license identified.');
    update public.sources set robots_checked_at = '2026-12-10', robots_hash = 'f7c90bbef8bb55c126bdce1444fca81bb423fed6de54f7193ab79df09f7b3251',
      ai_bots_blocked = false where slug = 'north-tahoe-pud';
  end if;
end $$;
