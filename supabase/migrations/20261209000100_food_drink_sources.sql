-- Food & drink venue curated sources (#192 Slice 2, Spec_Food_Drink_S2). Plan_Food_Drink r2.1 §4.
-- Data only: no function, grant or table change. Evidence date 2026-12-06. Dates extend only by a new migration after re-reading the host page.


do $$ begin
  if exists (select 1 from public.sources where slug = 'rmu-trivia') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('rmu-trivia', 'RMU Truckee: Trivia Night', 'https://rmumtnculture.com/pages/rmu-truckee', array['rmumtnculture.com'], 'curated_dates', 'venue'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"RMU Truckee page event calendar, weekly Monday series, checked 2026-12-06","title":"Trivia Night","venueName":"RMU Truckee","address":"10292 Donner Pass Rd, Truckee, CA 96161","town":"Truckee","lat":39.326552623392,"lng":-120.189017299284,"url":"https://rmumtnculture.com/pages/rmu-truckee","categories":["food-drink","nightlife"],"dates":[{"date":"2026-12-07","start":"19:00","end":"21:00"},{"date":"2026-12-14","start":"19:00","end":"21:00"},{"date":"2026-12-21","start":"19:00","end":"21:00"},{"date":"2026-12-28","start":"19:00","end":"21:00"},{"date":"2027-01-04","start":"19:00","end":"21:00"},{"date":"2027-01-11","start":"19:00","end":"21:00"},{"date":"2027-01-18","start":"19:00","end":"21:00"},{"date":"2027-01-25","start":"19:00","end":"21:00"}]}'::jsonb);
  perform private.record_source_terms('rmu-trivia', 'permitted', array['feed']::text[], 'https://rmumtnculture.com/pages/rmu-truckee',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'rmu-trivia'), 'conductor',
    timestamptz '2026-12-06 00:00:00+00', timestamptz '2027-01-26 00:00:00+00', 'Dates from the RMU Truckee page event calendar (Elfsight widget 87eb8b84), checked 2026-12-06; list first, owner 2026-12-06; never fetched by the runner; hash is of our config.');
  update public.sources set enabled = (now() < terms_recheck_at) where slug = 'rmu-trivia';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'rmu-karaoke') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('rmu-karaoke', 'RMU Truckee: Karaoke Night', 'https://rmumtnculture.com/pages/rmu-truckee', array['rmumtnculture.com'], 'curated_dates', 'venue'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"RMU Truckee page event calendar, weekly Tuesday series, checked 2026-12-06","title":"Karaoke Night","venueName":"RMU Truckee","address":"10292 Donner Pass Rd, Truckee, CA 96161","town":"Truckee","lat":39.326552623392,"lng":-120.189017299284,"url":"https://rmumtnculture.com/pages/rmu-truckee","categories":["food-drink","nightlife"],"dates":[{"date":"2026-12-08","start":"21:00","end":"23:45"},{"date":"2026-12-15","start":"21:00","end":"23:45"},{"date":"2026-12-22","start":"21:00","end":"23:45"},{"date":"2026-12-29","start":"21:00","end":"23:45"},{"date":"2027-01-05","start":"21:00","end":"23:45"},{"date":"2027-01-12","start":"21:00","end":"23:45"},{"date":"2027-01-19","start":"21:00","end":"23:45"},{"date":"2027-01-26","start":"21:00","end":"23:45"}]}'::jsonb);
  perform private.record_source_terms('rmu-karaoke', 'permitted', array['feed']::text[], 'https://rmumtnculture.com/pages/rmu-truckee',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'rmu-karaoke'), 'conductor',
    timestamptz '2026-12-06 00:00:00+00', timestamptz '2027-01-27 00:00:00+00', 'Dates from the RMU Truckee page event calendar (Elfsight widget 87eb8b84), checked 2026-12-06; list first, owner 2026-12-06; never fetched by the runner; hash is of our config.');
  update public.sources set enabled = (now() < terms_recheck_at) where slug = 'rmu-karaoke';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'rmu-open-mic') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('rmu-open-mic', 'RMU Truckee: Open Mic Night', 'https://rmumtnculture.com/pages/rmu-truckee', array['rmumtnculture.com'], 'curated_dates', 'venue'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"RMU Truckee page event calendar, weekly Wednesday series, checked 2026-12-06","title":"Open Mic Night","venueName":"RMU Truckee","address":"10292 Donner Pass Rd, Truckee, CA 96161","town":"Truckee","lat":39.326552623392,"lng":-120.189017299284,"url":"https://rmumtnculture.com/pages/rmu-truckee","categories":["music","food-drink"],"dates":[{"date":"2026-12-09","start":"19:00","end":"22:00"},{"date":"2026-12-16","start":"19:00","end":"22:00"},{"date":"2026-12-23","start":"19:00","end":"22:00"},{"date":"2026-12-30","start":"19:00","end":"22:00"},{"date":"2027-01-06","start":"19:00","end":"22:00"},{"date":"2027-01-13","start":"19:00","end":"22:00"},{"date":"2027-01-20","start":"19:00","end":"22:00"},{"date":"2027-01-27","start":"19:00","end":"22:00"}]}'::jsonb);
  perform private.record_source_terms('rmu-open-mic', 'permitted', array['feed']::text[], 'https://rmumtnculture.com/pages/rmu-truckee',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'rmu-open-mic'), 'conductor',
    timestamptz '2026-12-06 00:00:00+00', timestamptz '2027-01-28 00:00:00+00', 'Dates from the RMU Truckee page event calendar (Elfsight widget 87eb8b84), checked 2026-12-06; list first, owner 2026-12-06; never fetched by the runner; hash is of our config.');
  update public.sources set enabled = (now() < terms_recheck_at) where slug = 'rmu-open-mic';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'tahoe-national-trivia') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('tahoe-national-trivia', 'Tahoe National Brewing: Thursday Trivia', 'https://www.tahoenational.beer/events', array['www.tahoenational.beer'], 'curated_dates', 'venue'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"Tahoe National events page, weekly Thursday trivia 7-9 PM, checked 2026-12-06","title":"Thursday Trivia at National","venueName":"Tahoe National Brewing Co.","address":"850 North Lake Blvd, Tahoe City, CA 96145","town":"Tahoe City","lat":39.1739451,"lng":-120.1369173,"url":"https://www.tahoenational.beer/events","categories":["food-drink","nightlife"],"dates":[{"date":"2026-12-10","start":"19:00","end":"21:00"},{"date":"2026-12-17","start":"19:00","end":"21:00"},{"date":"2027-01-07","start":"19:00","end":"21:00"},{"date":"2027-01-14","start":"19:00","end":"21:00"},{"date":"2027-01-21","start":"19:00","end":"21:00"},{"date":"2027-01-28","start":"19:00","end":"21:00"}]}'::jsonb);
  perform private.record_source_terms('tahoe-national-trivia', 'permitted', array['feed']::text[], 'https://www.tahoenational.beer/events',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'tahoe-national-trivia'), 'conductor',
    timestamptz '2026-12-06 00:00:00+00', timestamptz '2027-01-29 00:00:00+00', 'Dates from the Tahoe National events page weekly trivia (Thu 7-9 PM), checked 2026-12-06; list first, owner 2026-12-06; never fetched by the runner; hash is of our config.');
  update public.sources set enabled = (now() < terms_recheck_at) where slug = 'tahoe-national-trivia';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'tahoe-tap-haus-bingo') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('tahoe-tap-haus-bingo', 'Tahoe Tap Haus: BINGO Night', 'https://tahoetaphaus.com/', array['tahoetaphaus.com'], 'curated_dates', 'venue'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"tahoe.com Tap Haus events listing, checked 2026-12-06; host page tahoetaphaus.com","title":"BINGO Night","venueName":"Tahoe Tap Haus","address":"475 N Lake Blvd, Tahoe City, CA 96145","town":"Tahoe City","lat":39.170892404946,"lng":-120.141152743518,"url":"https://tahoetaphaus.com/","categories":["food-drink","nightlife"],"dates":[{"date":"2026-12-08","start":"17:30"},{"date":"2026-12-22","start":"17:30"}]}'::jsonb);
  perform private.record_source_terms('tahoe-tap-haus-bingo', 'permitted', array['feed']::text[], 'https://tahoetaphaus.com/',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'tahoe-tap-haus-bingo'), 'conductor',
    timestamptz '2026-12-06 00:00:00+00', timestamptz '2026-12-23 00:00:00+00', 'Dates from the tahoe.com Tap Haus events listing, checked 2026-12-06; host link https://tahoetaphaus.com/; list first, owner 2026-12-06; never fetched by the runner.');
  update public.sources set enabled = (now() < terms_recheck_at) where slug = 'tahoe-tap-haus-bingo';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'tahoe-tap-haus-trivia') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('tahoe-tap-haus-trivia', 'Tahoe Tap Haus: Trivia Night', 'https://tahoetaphaus.com/', array['tahoetaphaus.com'], 'curated_dates', 'venue'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"tahoe.com Tap Haus events listing, checked 2026-12-06; host page tahoetaphaus.com","title":"Trivia Night","venueName":"Tahoe Tap Haus","address":"475 N Lake Blvd, Tahoe City, CA 96145","town":"Tahoe City","lat":39.170892404946,"lng":-120.141152743518,"url":"https://tahoetaphaus.com/","categories":["food-drink","nightlife"],"dates":[{"date":"2026-12-15","start":"18:30","end":"20:30"}]}'::jsonb);
  perform private.record_source_terms('tahoe-tap-haus-trivia', 'permitted', array['feed']::text[], 'https://tahoetaphaus.com/',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'tahoe-tap-haus-trivia'), 'conductor',
    timestamptz '2026-12-06 00:00:00+00', timestamptz '2026-12-16 00:00:00+00', 'Dates from the tahoe.com Tap Haus events listing, checked 2026-12-06; host link https://tahoetaphaus.com/; list first, owner 2026-12-06; never fetched by the runner.');
  update public.sources set enabled = (now() < terms_recheck_at) where slug = 'tahoe-tap-haus-trivia';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'tfw-paired-tastings') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('tfw-paired-tastings', 'Truckee Family Wines: Paired Tastings', 'https://truckeefamilywines.com/happenings/winter-wonderland-paired-tastings-2026', array['truckeefamilywines.com'], 'curated_dates', 'venue'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"Truckee Family Wines event page, offered daily Dec 17-Jan 2, checked 2026-12-06","title":"Winter Wonderland Paired Tastings","venueName":"Truckee Family Wines","address":"10061 South River Street, Truckee, CA 96161","town":"Truckee","lat":39.325616559168,"lng":-120.183688708394,"url":"https://truckeefamilywines.com/happenings/winter-wonderland-paired-tastings-2026","priceText":"$51","categories":["food-drink"],"dates":[{"date":"2026-12-17","start":"12:00","end":"18:00"},{"date":"2026-12-18","start":"12:00","end":"18:00"},{"date":"2026-12-19","start":"12:00","end":"18:00"},{"date":"2026-12-20","start":"12:00","end":"18:00"},{"date":"2026-12-26","start":"12:00","end":"18:00"},{"date":"2026-12-27","start":"12:00","end":"18:00"},{"date":"2027-01-02","start":"12:00","end":"18:00"}]}'::jsonb);
  perform private.record_source_terms('tfw-paired-tastings', 'permitted', array['feed']::text[], 'https://truckeefamilywines.com/happenings/winter-wonderland-paired-tastings-2026',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'tfw-paired-tastings'), 'conductor',
    timestamptz '2026-12-06 00:00:00+00', timestamptz '2027-01-03 00:00:00+00', 'Dates from the Truckee Family Wines event page (offered daily Dec 17-Jan 2), checked 2026-12-06; list first, owner 2026-12-06; never fetched by the runner.');
  update public.sources set enabled = (now() < terms_recheck_at) where slug = 'tfw-paired-tastings';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'glasses-champagne-caviar') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('glasses-champagne-caviar', 'Glasses Wine Bar: Champagne & Caviar', 'https://www.glasseswinebar.com/events', array['www.glasseswinebar.com'], 'curated_dates', 'venue'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"Glasses Wine Bar events page, checked 2026-12-06","title":"Champagne & Caviar: A Glasses 10-Year Anniversary Celebration","venueName":"Glasses Wine Bar","address":"760 Mays Blvd, Incline Village, NV 89451","town":"Incline Village","lat":39.247327776039,"lng":-119.964026368829,"url":"https://www.glasseswinebar.com/events","priceText":"$125–$145","categories":["food-drink"],"dates":[{"date":"2026-12-10","start":"19:00"}]}'::jsonb);
  perform private.record_source_terms('glasses-champagne-caviar', 'permitted', array['feed']::text[], 'https://www.glasseswinebar.com/events',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'glasses-champagne-caviar'), 'conductor',
    timestamptz '2026-12-06 00:00:00+00', timestamptz '2026-12-11 00:00:00+00', 'Dates from the Glasses Wine Bar events page, checked 2026-12-06; list first, owner 2026-12-06; never fetched by the runner; hash is of our config.');
  update public.sources set enabled = (now() < terms_recheck_at) where slug = 'glasses-champagne-caviar';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'glasses-new-years') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values
    ('glasses-new-years', 'Glasses Wine Bar: East Coast New Year''s', 'https://www.glasseswinebar.com/events', array['www.glasseswinebar.com'], 'curated_dates', 'venue'::public.source_class, '24h', 1, 'auto'::public.source_trust,
     '{"tz":"America/Los_Angeles","provenance":"Glasses Wine Bar events page, checked 2026-12-06","title":"Glasses East Coast New Year''s Celebration","venueName":"Glasses Wine Bar","address":"760 Mays Blvd, Incline Village, NV 89451","town":"Incline Village","lat":39.247327776039,"lng":-119.964026368829,"url":"https://www.glasseswinebar.com/events","categories":["holiday","music","food-drink"],"dates":[{"date":"2026-12-31","start":"21:00"}]}'::jsonb);
  perform private.record_source_terms('glasses-new-years', 'permitted', array['feed']::text[], 'https://www.glasseswinebar.com/events',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'glasses-new-years'), 'conductor',
    timestamptz '2026-12-06 00:00:00+00', timestamptz '2027-01-01 00:00:00+00', 'Dates from the Glasses Wine Bar events page, checked 2026-12-06; list first, owner 2026-12-06; never fetched by the runner; hash is of our config.');
  update public.sources set enabled = (now() < terms_recheck_at) where slug = 'glasses-new-years';
end $$;

do $$ declare r record; begin
  for r in select * from (values
      ('rmu-trivia','rmumtnculture.com',date '2027-01-26',8), ('rmu-karaoke','rmumtnculture.com',date '2027-01-27',8),
      ('rmu-open-mic','rmumtnculture.com',date '2027-01-28',8), ('tahoe-national-trivia','www.tahoenational.beer',date '2027-01-29',6),
      ('tahoe-tap-haus-bingo','tahoetaphaus.com',date '2026-12-23',2), ('tahoe-tap-haus-trivia','tahoetaphaus.com',date '2026-12-16',1),
      ('tfw-paired-tastings','truckeefamilywines.com',date '2027-01-03',7), ('glasses-champagne-caviar','www.glasseswinebar.com',date '2026-12-11',1),
      ('glasses-new-years','www.glasseswinebar.com',date '2027-01-01',1)) v(slug, host, recheck, n) loop
    if not exists (select 1 from public.sources s where s.slug = r.slug and s.family = 'curated_dates' and s.class::text = 'venue'
        and s.allowed_hosts = array[r.host] and s.page_cap = 1 and s.cadence = '24h' and s.trust::text = 'auto'
        and not s.manual_only and not s.strict_auto and s.ingest_disposition::text = 'permitted'
        and (s.terms_recheck_at at time zone 'UTC')::date = r.recheck
        and s.homepage_url = s.config ->> 'url'
        and s.terms_hash = encode(sha256(convert_to(s.config::text, 'UTF8')), 'hex')
        and jsonb_array_length(s.config -> 'dates') = r.n
        and (s.config ->> 'url') like 'https://' || r.host || '/%'
        and s.config -> 'categories' ? 'food-drink') then
      raise exception 'food_drink_sources_state' using detail = r.slug;
    end if;
  end loop;
  if not exists (select 1 from public.sources where slug = 'rmu-truckee' and trust::text = 'link_only' and not enabled)
     or not exists (select 1 from public.sources where slug = 'glasses-wine-bar' and trust::text = 'link_only' and not enabled) then
    raise exception 'food_drink_sources_state' using detail = 'manifest rows changed';
  end if;
end $$;

-- Restores Takedown T3 svc grants dropped by 20261207000400_categories_main's full EXECUTE re-allowlist (no function bodies).
grant execute on function public.svc_takedown_ack_claim(bigint) to service_role;
grant execute on function public.svc_takedown_ack_mark(bigint, text, text) to service_role;
grant execute on function public.svc_takedown_ack_event(text, text, uuid, text) to service_role;
