-- Christmas in Truckee (Dec 24, 2026): owner report 2026-12-03 (a downtown Truckee holiday event missing from the site).
-- Dates read on the host's own page https://tahoe.church/events/christmas-truckee/ on 2026-12-03 ("December 24 | Truckee Railroad Station | 3pm AND 5pm | Free").
-- curated_dates: one row per day, so the two sessions are named in the title. Data only; no function or grant changes. Idempotent.

do $$ begin
  if exists (select 1 from public.sources where slug = 'tahoe-church-christmas') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('tahoe-church-christmas', 'Christmas in Truckee (Tahoe Church)', 'https://tahoe.church/events/christmas-truckee/',
     array['tahoe.church'], 'curated_dates', 'community'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"Tahoe Church event page, checked 2026-12-03","title":"Christmas in Truckee (3 pm and 5 pm)","venueName":"Truckee Railroad Station","address":"10065 Donner Pass Rd, Truckee, CA 96161","town":"Truckee","lat":39.327782577425,"lng":-120.185249857226,"url":"https://tahoe.church/events/christmas-truckee/","priceText":"Free","categories":["holiday","family","community"],"dates":[{"date":"2026-12-24","start":"15:00"}]}'::jsonb);
  perform private.record_source_terms('tahoe-church-christmas', 'permitted', array['feed']::text[], 'https://tahoe.church/events/christmas-truckee/',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'tahoe-church-christmas'), 'conductor', '2026-12-03', '2026-12-25',
    'Date and times listed on the host''s own event page, checked 2026-12-03 (robots.txt 404, no terms); hash is of our config; never fetched by the runner.');
  update public.sources set enabled = (current_date < date '2026-12-25') where slug = 'tahoe-church-christmas';
end $$;

do $$ begin
  if not exists (select 1 from public.sources where slug = 'tahoe-church-christmas' and family = 'curated_dates' and class::text = 'community'
                  and allowed_hosts = array['tahoe.church'] and page_cap = 1 and cadence = '24h' and trust::text = 'auto' and not manual_only and not strict_auto
                  and enabled = (current_date < date '2026-12-25') and ingest_disposition::text = 'permitted'
                  and terms_hash = encode(sha256(convert_to(config::text, 'UTF8')), 'hex')) then
    raise exception 'christmas_in_truckee_state';
  end if;
end $$;
