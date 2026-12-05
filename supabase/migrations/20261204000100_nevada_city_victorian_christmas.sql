-- Nevada City Victorian Christmas (Dec 6–20, 2026): owner report 2026-12-04. The site showed "CANCELLED: Victorian Christmas In Nevada City",
-- which was IVGID's senior bus trip to the festival (yourtahoeplace.com, cancelled for low enrollment), not the festival. The festival is on.
-- Dates read on the host's own page https://www.nevadacitychamber.com/nevada-city-events/victorian-christmas/ on 2026-12-04:
-- "Sundays – Dec 6, 13, & 20, 2026 from 1:30 – 6pm; Wednesdays – Dec 9 & 16, 2026 from 5 – 9pm".
-- curated_dates: one row per day. Data only; no function or grant changes. Idempotent.
-- Nevada City is outside the area boxes, so ingest would reject these rows as out_of_region. The five rows were published on prod by the owner report
-- (2026-12-05, status_by_admin = true, event_changes rule:owner_report; RCA_Victorian_Christmas_Cancelled), which recompute does not touch.

do $$ begin
  if exists (select 1 from public.sources where slug = 'nevada-city-victorian-christmas') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('nevada-city-victorian-christmas', 'Nevada City Victorian Christmas (Nevada City Chamber)', 'https://www.nevadacitychamber.com/nevada-city-events/victorian-christmas/',
     array['www.nevadacitychamber.com'], 'curated_dates', 'community'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"Nevada City Chamber event page, checked 2026-12-04","title":"Nevada City Victorian Christmas","venueName":"Downtown Nevada City","address":"Broad St, Nevada City, CA 95959","town":"Nevada City","lat":39.2622,"lng":-121.0172,"url":"https://www.nevadacitychamber.com/nevada-city-events/victorian-christmas/","categories":["holiday","family","community"],"dates":[{"date":"2026-12-06","start":"13:30","end":"18:00"},{"date":"2026-12-09","start":"17:00","end":"21:00"},{"date":"2026-12-13","start":"13:30","end":"18:00"},{"date":"2026-12-16","start":"17:00","end":"21:00"},{"date":"2026-12-20","start":"13:30","end":"18:00"}]}'::jsonb);
  perform private.record_source_terms('nevada-city-victorian-christmas', 'permitted', array['feed']::text[], 'https://www.nevadacitychamber.com/nevada-city-events/victorian-christmas/',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'nevada-city-victorian-christmas'), 'conductor', '2026-12-04', '2026-12-21',
    'Dates and times listed on the host''s own event page, checked 2026-12-04 (robots.txt allows it); hash is of our config; never fetched by the runner.');
  update public.sources set enabled = (current_date < date '2026-12-21') where slug = 'nevada-city-victorian-christmas';
end $$;

do $$ begin
  if not exists (select 1 from public.sources where slug = 'nevada-city-victorian-christmas' and family = 'curated_dates' and class::text = 'community'
                  and allowed_hosts = array['www.nevadacitychamber.com'] and page_cap = 1 and cadence = '24h' and trust::text = 'auto' and not manual_only and not strict_auto
                  and enabled = (current_date < date '2026-12-21') and ingest_disposition::text = 'permitted'
                  and terms_hash = encode(sha256(convert_to(config::text, 'UTF8')), 'hex')
                  and config ->> 'title' = 'Nevada City Victorian Christmas'
                  and config ->> 'url' = 'https://www.nevadacitychamber.com/nevada-city-events/victorian-christmas/'
                  and config -> 'dates' = '[{"date":"2026-12-06","start":"13:30","end":"18:00"},{"date":"2026-12-09","start":"17:00","end":"21:00"},{"date":"2026-12-13","start":"13:30","end":"18:00"},{"date":"2026-12-16","start":"17:00","end":"21:00"},{"date":"2026-12-20","start":"13:30","end":"18:00"}]'::jsonb) then
    raise exception 'nevada_city_victorian_christmas_state';
  end if;
end $$;
