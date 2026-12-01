-- Coverage Gaps B3b (#79, Spec_Coverage_Gaps_B3). Page readers on the scheduled path, our crawler UA and robots.txt:
-- North Lake Tahoe SnowFest, Sierra State Parks Foundation and Arts for the Schools (Squarespace) and Auburn Ski Club Training Center (Webflow).
-- Terms gate removed by the owner decision of 2026-11-30 (ledger row 21). Data only: no function, no grant block.
-- Each row's setup, terms and enable run only inside its first-application guard, so a re-apply never re-enables a disabled source,
-- never resets trust and never overwrites newer terms.
-- All four ship at trust review (Amendment R2 item 1): promoting tahoe-snowfest to auto is a follow-up migration after two clean live reads.

do $$
declare
  want text[] := array['tribe','ics','ics_chambermaster','ics_civicplus','ics_eventsmanager','rss','squarespace','jsonld','html','llm',
                       'html_finalsite','html_tahoedonner','wprest_crystalbay','curated_dates','rss_libcal','rec1_catalog','elfsight',
                       'html_squarespace','html_webflow'];
  def  text;
  cur  text[];
begin
  select pg_get_constraintdef(c.oid) into def from pg_constraint c
   where c.conrelid = 'public.sources'::regclass and c.conname = 'sources_family_check';
  cur := coalesce((select array_agg(m[1]) from regexp_matches(coalesce(def, ''), '''([a-z][a-z0-9_]*)''', 'g') m), '{}');
  if def is not null and cardinality(cur) = 0 then raise exception 'family_check_unparsed'; end if;
  if def is not null and want <@ cur then return; end if;
  alter table public.sources drop constraint if exists sources_family_check;
  execute format('alter table public.sources add constraint sources_family_check check (family in (%s))',
                 (select string_agg(quote_literal(f), ',' order by f) from (select unnest(cur) union select unnest(want)) u(f)));
end $$;

-- BEGIN rows
do $$ begin
  if exists (select 1 from public.sources where slug = 'tahoe-snowfest') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values (
    'tahoe-snowfest', 'North Lake Tahoe SnowFest', 'https://www.tahoesnowfest.org/events/',
    array['www.tahoesnowfest.org','tahoesnowfest.org'], 'html_squarespace', 'organizer', '24h', 2, 'review',
    '{"listUrl":"https://www.tahoesnowfest.org/events/","tz":"America/Los_Angeles","defaultCategories":["community"],"venue":{"name":"Tahoe City","address":"Tahoe City, CA 96145","town":"Tahoe City","lat":39.1677134,"lng":-120.1451812}}'::jsonb);
  perform private.record_source_terms('tahoe-snowfest', 'permitted', array['html']::text[], 'https://www.squarespace.com/acceptable-use-policy',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'tahoe-snowfest'), 'owner', '2026-12-01', '2027-12-01',
    'No site terms; Squarespace AUP §1.6 names crawling of the Services (Webflow terms unverified). Read under owner decision 2026-11-30.');
  update public.sources set enabled = true where slug = 'tahoe-snowfest';
end $$;
do $$ begin
  if exists (select 1 from public.sources where slug = 'sierra-state-parks') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values (
    'sierra-state-parks', 'Sierra State Parks Foundation', 'https://www.sierrastateparks.org/events/',
    array['www.sierrastateparks.org','sierrastateparks.org'], 'html_squarespace', 'organizer', '24h', 2, 'review',
    '{"listUrl":"https://www.sierrastateparks.org/events/","tz":"America/Los_Angeles","defaultCategories":["outdoors"]}'::jsonb);
  perform private.record_source_terms('sierra-state-parks', 'permitted', array['html']::text[], 'https://www.squarespace.com/acceptable-use-policy',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'sierra-state-parks'), 'owner', '2026-12-01', '2027-12-01',
    'No site terms; Squarespace AUP §1.6 names crawling of the Services (Webflow terms unverified). Read under owner decision 2026-11-30.');
  update public.sources set enabled = true where slug = 'sierra-state-parks';
end $$;
do $$ begin
  if exists (select 1 from public.sources where slug = 'asc-training-center') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values (
    'asc-training-center', 'Auburn Ski Club Training Center', 'https://www.asctrainingcenter.org/events',
    array['www.asctrainingcenter.org','asctrainingcenter.org'], 'html_webflow', 'organizer', '24h', 2, 'review',
    '{"listUrl":"https://www.asctrainingcenter.org/events","attr":"data-rc","tz":"America/Los_Angeles","venue":{"name":"Auburn Ski Club Training Center","address":"19960 Boreal Ridge Rd, Soda Springs, CA 95728","town":"Soda Springs","lat":39.3364,"lng":-120.3497}}'::jsonb);
  perform private.record_source_terms('asc-training-center', 'permitted', array['html']::text[], 'https://www.asctrainingcenter.org/events',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'asc-training-center'), 'owner', '2026-12-01', '2027-12-01',
    'No site terms; Squarespace AUP §1.6 names crawling of the Services (Webflow terms unverified). Read under owner decision 2026-11-30.');
  update public.sources set enabled = true where slug = 'asc-training-center';
end $$;
do $$ begin
  if not exists (select 1 from public.sources where slug = 'arts-for-the-schools' and family = 'html') then return; end if;
  update public.sources set family = 'html_squarespace', cadence = '72h', page_cap = 2,
         config = '{"listUrl":"https://www.artsfortheschools.org/events","tz":"America/Los_Angeles","defaultCategories":["arts"]}'::jsonb
   where slug = 'arts-for-the-schools';
  perform private.record_source_terms('arts-for-the-schools', 'permitted', array['html']::text[], 'https://www.squarespace.com/acceptable-use-policy',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'arts-for-the-schools'),
    'owner', '2026-12-01', '2027-12-01',
    'No site terms; Squarespace AUP §1.6 names crawling of the Services (Webflow terms unverified). Read under owner decision 2026-11-30.');
  update public.sources set enabled = true where slug = 'arts-for-the-schools';
end $$;
-- END rows

do $$ begin
  if (select count(*) from public.sources where slug in ('tahoe-snowfest','sierra-state-parks','asc-training-center','arts-for-the-schools')
        and family in ('html_squarespace','html_webflow') and class = 'organizer' and page_cap = 2 and cadence in ('24h','72h')
        and not manual_only and not automation_restricted and not strict_auto) <> 4 then
    raise exception 'squarespace_sources_state';
  end if;
  if exists (select 1 from public.sources where automation_restricted and not manual_only) then
    raise exception 'squarespace_sources_state';
  end if;
end $$;