-- Coverage Gaps B2 (#78, Spec_Coverage_Gaps AC-CG-17..21, AC-CG-19b).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------------------------------
-- Shared helpers (copied verbatim from 14_queue_jobs.test.sql:8-199)
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.ctx(p_ctx text) returns void language plpgsql as $$
begin
  if p_ctx in ('admin', 'user') then
    perform set_config('request.jwt.claims', jsonb_build_object(
      'sub', case p_ctx when 'admin' then 'e1500000-0000-4000-a000-000000000001' else 'e1500000-0000-4000-a000-000000000002' end,
      'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal2',
      'amr', '[{"method":"totp","timestamp":1791564301},{"method":"password","timestamp":1791564300}]'::jsonb)::text, true);
    perform set_config('role', 'authenticated', true);
  elsif p_ctx in ('anon', 'service_role') then
    perform set_config('request.jwt.claims', jsonb_build_object('role', p_ctx)::text, true);
    perform set_config('role', p_ctx, true);
  end if;
end $$;
create function pg_temp.v(p_ctx text, p_expr text) returns text language plpgsql as $$
declare r text; v_msg text; v_detail text;
begin
  perform pg_temp.ctx(p_ctx);
  execute 'select (' || p_expr || ')::text' into r;
  perform set_config('role', 'postgres', true);
  return coalesce(r, '<null>');
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  perform set_config('role', 'postgres', true);
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '') || '|' || coalesce(v_detail, '');
end $$;
create function pg_temp.x(p_ctx text, p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  perform pg_temp.ctx(p_ctx);
  execute p_sql;
  perform set_config('role', 'postgres', true);
  return 'OK';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  perform set_config('role', 'postgres', true);
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '') || '|' || coalesce(v_detail, '');
end $$;
create function pg_temp.q(p_expr text) returns text language sql as $$ select pg_temp.v('postgres', p_expr) $$;
create function pg_temp.err(p_x text, p_state text, p_msg text, p_detail text default null) returns boolean language sql as $$
  select p_x like 'ERR:' || p_state || '|' || p_msg || '|' || coalesce(p_detail, '') || case when p_detail is null then '%' else '' end
$$;
create function pg_temp.errm(p_x text, p_msg text) returns boolean language sql as $$
  select p_x like 'ERR:%|' || p_msg || '|%' $$;
create function pg_temp.snap(p_from text) returns text language plpgsql as $$
declare r text;
begin
  execute format('select coalesce(md5(string_agg(t::text, ''|'' order by t::text)), ''-'') from %s t', p_from) into r;
  return r;
exception when others then return 'ERR:' || sqlstate;
end $$;
create function pg_temp.n(p_from text) returns bigint language plpgsql as $$
declare r bigint;
begin
  execute 'select count(*) from ' || p_from into r;
  return r;
exception when others then return -1;
end $$;
create function pg_temp.eq(p_expr text, p_expected text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), p_expected, p_desc) $$;
create function pg_temp.t(p_expr text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), 'true', p_desc) $$;
create function pg_temp.jb(p_t text) returns jsonb language plpgsql as $$
begin return p_t::jsonb; exception when others then return null; end $$;
create function pg_temp.ts(p_days int, p_hh int, p_mm int default 0, p_plus int default 0) returns text language sql as $$
  select to_char(((((now() at time zone 'America/Los_Angeles')::date + p_days) + make_time(p_hh, p_mm, 0)
                   + make_interval(mins => p_plus)) at time zone 'America/Los_Angeles') at time zone 'UTC',
                 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
$$;
create function pg_temp.tstz(p_days int, p_hh int, p_mm int default 0, p_plus int default 0) returns timestamptz language sql as $$
  select pg_temp.ts(p_days, p_hh, p_mm, p_plus)::timestamptz $$;
create function pg_temp.mk_admin() returns void language plpgsql as $$
begin
  insert into auth.users (id, aud, role, email)
    select ('e1500000-0000-4000-a000-00000000000' || n)::uuid, 'authenticated', 'authenticated', 'm1fx' || n || '@example.test'
      from generate_series(1, 2) n on conflict do nothing;
  insert into public.admins (user_id, note) values ('e1500000-0000-4000-a000-000000000001', 'm1 test') on conflict do nothing;
end $$;
create function pg_temp.mk_source(p_slug text, p_class text default 'organizer', p_trust text default 'review',
                                  p_hosts text[] default array['example.test'], p_cadence text default '24h') returns uuid
language plpgsql as $$
declare v_id uuid;
begin
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, trust, enabled, cadence,
      ingest_disposition, allowed_methods, terms_url, terms_hash, terms_reviewed_by, terms_reviewed_at, terms_recheck_at)
    values (p_slug, 'Src ' || p_slug, 'https://example.test/' || p_slug, p_hosts, 'ics', p_class::public.source_class,
            p_trust::public.source_trust, true, p_cadence, 'permitted', array['feed'], 'https://example.test/terms',
            repeat('a', 64), 'test', now(), now() + interval '30 days')
    returning id into v_id;
  return v_id;
end $$;
create function pg_temp.item(p_key text, p_title text, p_days int, p_hh int default 18, p_over jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('externalKey', p_key, 'title', p_title,
      'startsAt', pg_temp.ts(p_days, p_hh), 'endsAt', pg_temp.ts(p_days, p_hh, 0, 120),
      'allDay', false, 'timeKnown', true, 'venueName', 'Test Hall', 'address', '10 Main St', 'town', 'Truckee',
      'lat', 39.328, 'lng', -120.1833, 'url', 'https://example.test/e/' || p_key,
      'priceKind', 'free', 'age', 'unknown', 'categoriesHint', jsonb_build_array('music')) || p_over
$$;
create function pg_temp.bulk(p_n int, p_prefix text default 'b', p_changed int default 0, p_urlbase text default 'https://example.test/e/') returns jsonb
language sql as $$
  select coalesce(jsonb_agg(pg_temp.item(p_prefix || n, 'Fest ' || substr(md5(p_prefix || n), 1, 12) || case when n <= p_changed then ' v2' else '' end,
                                         1 + (n % 100), 9 + (n % 5) * 2, jsonb_build_object('url', p_urlbase || p_prefix || n))), '[]')
    from generate_series(1, p_n) n
$$;
create function pg_temp.run_batch(p_slug text, p_items jsonb, p_run jsonb default '{}') returns jsonb language plpgsql as $$
declare v_tok text;
begin
  update public.sources set next_due_at = now() + interval '1 day' where slug <> p_slug and next_due_at <= now();
  update public.sources set next_due_at = now() where slug = p_slug;
  select g ->> 'grant' into v_tok from jsonb_array_elements(public.svc_issue_run_grants() -> 'grants') g
   where g #>> '{source,slug}' = p_slug;
  if v_tok is null then raise exception 'test fixture: no grant issued for %', p_slug; end if;
  return public.svc_ingest_batch(v_tok,
    jsonb_build_object('status', 'ok', 'started_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                       'http_status', 200, 'parser_version', 'test-1') || p_run, p_items);
end $$;
create function pg_temp.run_batch_err(p_slug text, p_items jsonb, p_run jsonb default '{}') returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  perform pg_temp.run_batch(p_slug, p_items, p_run);
  return 'OK';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '') || '|' || coalesce(v_detail, '');
end $$;
create temp table tres (label text primary key, res jsonb, err text);
create function pg_temp.rb(p_label text, p_slug text, p_items jsonb, p_run jsonb default '{}') returns void language plpgsql as $$
declare v_msg text; v_detail text;
begin
  insert into tres (label, res) values (p_label, pg_temp.run_batch(p_slug, p_items, p_run))
    on conflict (label) do update set res = excluded.res, err = null;
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  insert into tres (label, err) values (p_label, 'ERR:' || sqlstate || '|' || coalesce(v_msg, '') || '|' || coalesce(v_detail, ''))
    on conflict (label) do update set err = excluded.err, res = null;
end $$;
create function pg_temp.r(p_label text, p_key text) returns text language sql as $$
  select coalesce((select coalesce(res ->> p_key, err) from tres where label = p_label), '<no result>') $$;
create function pg_temp.cluster_all() returns jsonb language plpgsql as $$
declare r jsonb; i int := 0;
begin
  loop
    r := public.svc_cluster_and_publish(500);
    i := i + 1;
    exit when (r ->> 'remaining')::int = 0 or i > 10;
  end loop;
  return r;
exception when others then
  return jsonb_build_object('error', sqlstate || ':' || sqlerrm);
end $$;
create function pg_temp.ing(p_label text, p_slug text, p_items jsonb) returns void language plpgsql as $$
begin
  perform pg_temp.rb(p_label, p_slug, p_items);
  perform pg_temp.cluster_all();
end $$;
create function pg_temp.vid(p_name text) returns uuid language plpgsql as $$
declare r uuid;
begin execute 'select id from public.venues where name = $1 order by created_at limit 1' into r using p_name; return r;
exception when others then return null; end $$;
create function pg_temp.status_of(p_title text) returns text language sql as $$
  select coalesce((select status::text from public.events where title = p_title and merged_into is null), '<none>') $$;
create function pg_temp.seed_runs(p_slug text, p_n int, p_found int, p_new int) returns void language plpgsql as $$
begin
  insert into public.source_runs (id, source_id, started_at, finished_at, status, items_found, items_new)
    select gen_random_uuid(), (select id from public.sources where slug = p_slug),
           now() - make_interval(hours => 24 + n * 6), now() - make_interval(hours => 24 + n * 6), 'ok', p_found, p_new
      from generate_series(1, p_n) n;
exception when others then null;
end $$;

create function pg_temp.tcda_items() returns jsonb language sql as $$
  select coalesce(jsonb_agg(pg_temp.item(
    'tc-' || d || suf,
    case suf when 'a' then 'Sample Winter Stroll' else 'Sample Winter Stroll Dec. ' || d || ', 2026' end,
    d, 0,
    jsonb_build_object(
      'allDay', true, 'timeKnown', false,
      'startDate', to_char(((now() at time zone 'America/Los_Angeles')::date + d), 'YYYY-MM-DD'),
      'endDate', to_char(((now() at time zone 'America/Los_Angeles')::date + d + 1), 'YYYY-MM-DD'),
      'startsAt', pg_temp.ts(d, 0), 'endsAt', null,
      'venueName', 'Example Plaza', 'town', 'Tahoe City', 'lat', 39.1677134, 'lng', -120.1451812,
      'categoriesHint', jsonb_build_array('community'), 'priceKind', 'unknown',
      'url', 'https://visittahoecity.org/event/tc-' || d || suf || '/'
    )
  ) order by d, suf), '[]'::jsonb)
  from unnest(array[4, 11, 18]) d
  cross join unnest(array['a', 'b']) as suf
$$;

create function pg_temp.owner_bulk_tcda() returns void language plpgsql as $$
begin
  execute $sql$
    with ids(id) as (select id from tcda_ids),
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
     where c.kind = 'event' and c.status = 'open' and c.event_id in (select event_id from aud)
  $sql$;
end $$;

select pg_temp.mk_admin();

-- AC-CG-21 re-run idempotency (before grants or ingest touch next_due_at)
create temp table cg21 as select pg_temp.snap($q$(select * from public.sources where slug in ('libcal-incline','visit-tahoe-city'))$q$) s;
select ok((select s ~ '^[0-9a-f]{32}$' from cg21), 'AC-CG-21 the sources snapshot is a hash, not an error');
select is(pg_temp.x('postgres', $mig$
-- BEGIN migration copy
insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, config) values
  ('libcal-incline', 'Incline Village Library (Washoe County Library)',
   'https://events.washoecountylibrary.us/calendar?cid=12809&t=d&cam%5B%5D=1941',
   array['events.washoecountylibrary.us'], 'rss_libcal', 'municipal'::public.source_class, '24h', 1,
   '{"feedUrl":"https://events.washoecountylibrary.us/rss.php?cid=12809&m=month&cam=1941","campus":"Incline Village Library","tz":"America/Los_Angeles","venueName":"Incline Village Library","address":"845 Alder Ave, Incline Village, NV 89451","town":"Incline Village","lat":39.250886,"lng":-119.956547}'::jsonb)
  on conflict (slug) do nothing;
update public.sources
   set name = 'Tahoe City Downtown Association', family = 'tribe', class = 'dmo'::public.source_class, cadence = '24h', page_cap = 2,
       allowed_hosts = array['visittahoecity.org'],
       config = '{"base":"https://visittahoecity.org","tz":"America/Los_Angeles","defaultCategories":["community"]}'::jsonb
 where slug = 'visit-tahoe-city' and family = 'html' and not enabled;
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
update public.sources set robots_checked_at = '2026-12-01', robots_hash = '2a450735c2681370644e280bed76c551eb784eee2e9e8b54f0279ac7b8100a67',
       ai_bots_blocked = true where slug = 'libcal-incline' and robots_hash is null;
update public.sources set robots_checked_at = '2026-12-01', robots_hash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
       ai_bots_blocked = false where slug = 'visit-tahoe-city' and robots_hash is null;
update public.sources set enabled = true, trust = 'auto'
 where slug in ('libcal-incline', 'visit-tahoe-city') and (not enabled or trust <> 'auto');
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
-- END migration copy
$mig$), 'OK', 'AC-CG-21 migration copy runs');
select pg_temp.t($$(select pg_temp.snap($q$(select * from public.sources where slug in ('libcal-incline','visit-tahoe-city'))$q$) = s from cg21)$$, 'AC-CG-21 re-running the migration copy changes no coverage row');

-- AC-CG-17 row attributes
select pg_temp.eq($$(select slug from public.sources where slug = 'libcal-incline')$$, 'libcal-incline', 'AC-CG-17 libcal-incline slug');
select pg_temp.eq($$(select name from public.sources where slug = 'libcal-incline')$$, 'Incline Village Library (Washoe County Library)', 'AC-CG-17 libcal-incline name');
select pg_temp.eq($$(select family from public.sources where slug = 'libcal-incline')$$, 'rss_libcal', 'AC-CG-17 libcal-incline family');
select pg_temp.eq($$(select class::text from public.sources where slug = 'libcal-incline')$$, 'municipal', 'AC-CG-17 libcal-incline class');
select pg_temp.eq($$(select priority::text from public.sources where slug = 'libcal-incline')$$, '80', 'AC-CG-17 libcal-incline priority');
select pg_temp.eq($$(select trust::text from public.sources where slug = 'libcal-incline')$$, 'auto', 'AC-CG-17 libcal-incline trust');
select pg_temp.eq($$(select enabled::text from public.sources where slug = 'libcal-incline')$$, 'true', 'AC-CG-17 libcal-incline enabled');
select pg_temp.eq($$(select page_cap::text from public.sources where slug = 'libcal-incline')$$, '1', 'AC-CG-17 libcal-incline page_cap');
select pg_temp.eq($$(select cadence from public.sources where slug = 'libcal-incline')$$, '24h', 'AC-CG-17 libcal-incline cadence');
select pg_temp.eq($$(select array_to_string(allowed_methods, ',') from public.sources where slug = 'libcal-incline')$$, 'feed', 'AC-CG-17 libcal-incline methods');
select pg_temp.eq($$(select ingest_disposition::text from public.sources where slug = 'libcal-incline')$$, 'permitted', 'AC-CG-17 libcal-incline disposition');
select pg_temp.eq($$(select (terms_recheck_at at time zone 'UTC')::date::text from public.sources where slug = 'libcal-incline')$$, '2027-12-01', 'AC-CG-17 libcal-incline recheck');
select pg_temp.eq($$(select robots_hash from public.sources where slug = 'libcal-incline')$$, '2a450735c2681370644e280bed76c551eb784eee2e9e8b54f0279ac7b8100a67', 'AC-CG-17 libcal-incline robots_hash');
select pg_temp.eq($$(select ai_bots_blocked::text from public.sources where slug = 'libcal-incline')$$, 'true', 'AC-CG-17 libcal-incline ai_bots_blocked');
select pg_temp.t($$(select homepage_url = 'https://events.washoecountylibrary.us/calendar?cid=12809&t=d&cam%5B%5D=1941' from public.sources where slug = 'libcal-incline')$$, 'AC-CG-17 libcal-incline homepage_url');
select pg_temp.t($$(select config = '{"feedUrl":"https://events.washoecountylibrary.us/rss.php?cid=12809&m=month&cam=1941","campus":"Incline Village Library","tz":"America/Los_Angeles","venueName":"Incline Village Library","address":"845 Alder Ave, Incline Village, NV 89451","town":"Incline Village","lat":39.250886,"lng":-119.956547}'::jsonb from public.sources where slug = 'libcal-incline')$$, 'AC-CG-17 libcal-incline config');

select pg_temp.eq($$(select name from public.sources where slug = 'visit-tahoe-city')$$, 'Tahoe City Downtown Association', 'AC-CG-17 visit-tahoe-city name');
select pg_temp.eq($$(select family from public.sources where slug = 'visit-tahoe-city')$$, 'tribe', 'AC-CG-17 visit-tahoe-city family');
select pg_temp.eq($$(select class::text from public.sources where slug = 'visit-tahoe-city')$$, 'dmo', 'AC-CG-17 visit-tahoe-city class');
select pg_temp.eq($$(select priority::text from public.sources where slug = 'visit-tahoe-city')$$, '50', 'AC-CG-17 visit-tahoe-city priority');
select pg_temp.eq($$(select array_to_string(allowed_methods, ',') from public.sources where slug = 'visit-tahoe-city')$$, 'api', 'AC-CG-17 visit-tahoe-city methods');
select pg_temp.eq($$(select robots_hash from public.sources where slug = 'visit-tahoe-city')$$, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'AC-CG-17 visit-tahoe-city robots_hash');
select pg_temp.t($$(select config = '{"base":"https://visittahoecity.org","tz":"America/Los_Angeles","defaultCategories":["community"]}'::jsonb from public.sources where slug = 'visit-tahoe-city')$$, 'AC-CG-17 visit-tahoe-city config');

-- AC-CG-20 areas
select pg_temp.eq($$private.area_for(39.250886::double precision, -119.956547::double precision)$$, 'incline_crystal_bay', 'AC-CG-20 Incline Village library');
select pg_temp.eq($$private.area_for(39.1677134::double precision, -120.1451812::double precision)$$, 'tahoe_city_west_shore', 'AC-CG-20 Tahoe City plaza');

-- AC-CG-18 grants and public list
update public.sources set next_due_at = now() where slug in ('libcal-incline', 'visit-tahoe-city');
create temp table cg18_grants as
  select g #>> '{source,slug}' as slug from jsonb_array_elements(public.svc_issue_run_grants() -> 'grants') g;
select pg_temp.t($$(select count(*) from cg18_grants where slug = 'libcal-incline') = 1$$, 'AC-CG-18 libcal-incline gets a run grant');
select pg_temp.t($$(select count(*) from cg18_grants where slug = 'visit-tahoe-city') = 1$$, 'AC-CG-18 visit-tahoe-city gets a run grant');
select pg_temp.t($$(select allowed_methods from public.sources where slug = 'libcal-incline') = array['feed']::text[]$$, 'AC-CG-18 libcal-incline allowed_methods feed');
select pg_temp.t($$(select allowed_methods from public.sources where slug = 'visit-tahoe-city') = array['api']::text[]$$, 'AC-CG-18 visit-tahoe-city allowed_methods api');
select pg_temp.t($$(select count(*) from public.list_sources_public() p where p.name = 'Tahoe City Downtown Association' and p.homepage_url = 'https://visittahoecity.org/events/' and p.status = 'active') = 1$$, 'AC-CG-18 public list shows Tahoe City Downtown Association as active');
select pg_temp.t($$(select count(*) from public.list_sources_public() p where p.name = 'Visit Tahoe City') = 0$$, 'AC-CG-18 no Visit Tahoe City row');

-- AC-CG-19 cluster proof
select pg_temp.rb('tcda', 'visit-tahoe-city', pg_temp.tcda_items());
select pg_temp.eq($$(select pg_temp.r('tcda', 'status'))$$, 'ok', 'AC-CG-19 batch status ok');
select pg_temp.cluster_all();
select pg_temp.eq($$(select count(*) from public.source_events se join public.sources s on s.id = se.source_id where s.slug = 'visit-tahoe-city' and se.source_status = 'live')$$, '6', 'AC-CG-19 six live source_events');
select pg_temp.eq($$(select count(distinct cluster_id) from public.source_events se join public.sources s on s.id = se.source_id where s.slug = 'visit-tahoe-city' and se.source_status = 'live')$$, '3', 'AC-CG-19 three clustered events');
select pg_temp.eq($$(select count(*) from (
  select cluster_id from public.source_events se join public.sources s on s.id = se.source_id where s.slug = 'visit-tahoe-city' and se.source_status = 'live' group by cluster_id having count(*) = 2
) x)$$, '3', 'AC-CG-19 two rows per cluster');
select pg_temp.eq($$(select count(distinct e.id) from public.events e join public.source_events se on se.cluster_id = e.id join public.sources s on s.id = se.source_id
  where s.slug = 'visit-tahoe-city' and se.source_status = 'live' and e.area = 'tahoe_city_west_shore' and not e.time_known and e.status = 'pending')$$, '3', 'AC-CG-19 pending all-day events in tahoe_city_west_shore');
select pg_temp.eq($$(select count(distinct c.id) from public.review_cards c join public.events e on e.id = c.event_id join public.source_events se on se.cluster_id = e.id join public.sources s on s.id = se.source_id
  where s.slug = 'visit-tahoe-city' and se.source_status = 'live' and c.kind = 'event' and c.status = 'open')$$, '3', 'AC-CG-19 one open event card each');

-- AC-CG-19b owner-rule publish (B2.9 + Amendment 1)
select pg_temp.mk_source('tc-other', 'organizer', 'review');
select pg_temp.rb('tcx', 'tc-other', jsonb_build_array(pg_temp.item('tc-x', 'Control Winter Market', 25, 0,
  jsonb_build_object('allDay', true, 'timeKnown', false, 'startDate', to_char(((now() at time zone 'America/Los_Angeles')::date + 25), 'YYYY-MM-DD'),
    'endDate', to_char(((now() at time zone 'America/Los_Angeles')::date + 26), 'YYYY-MM-DD'), 'startsAt', pg_temp.ts(25, 0), 'endsAt', null))));
select pg_temp.cluster_all();
create temp table tcda_ids as select distinct se.cluster_id as id from public.source_events se join public.sources s on s.id = se.source_id where s.slug = 'visit-tahoe-city';
insert into tcda_ids select cluster_id from public.source_events where external_key = 'tc-x';
update public.events set status = 'hidden', status_by_admin = true where id = (select id from tcda_ids offset 0 limit 1);
select pg_temp.owner_bulk_tcda();
select pg_temp.eq($$(select count(*) from public.events e join tcda_ids i on i.id = e.id where e.status = 'published' and e.status_by_admin and e.published_at is not null and exists (select 1 from public.source_events se join public.sources s on s.id = se.source_id where se.cluster_id = e.id and s.slug = 'visit-tahoe-city'))$$, '2', 'AC-CG-19b two TCDA events published (one was hidden before publish)');
select pg_temp.t($$(select status from public.events where id = (select id from tcda_ids offset 0 limit 1)) = 'hidden'$$, 'AC-CG-19b Amendment 1: hidden event stays hidden');
select pg_temp.eq($$(select count(*) from public.event_changes ec where ec.field = 'status' and ec.decided_by = 'rule:owner_bulk_approve' and ec.new_value = '"published"'::jsonb and ec.event_id in (select id from tcda_ids))$$, '2', 'AC-CG-19b two audit rows');
select pg_temp.eq($$(select count(*) from public.review_cards c join public.events e on e.id = c.event_id join public.source_events se on se.cluster_id = e.id join public.sources s on s.id = se.source_id
  where s.slug = 'visit-tahoe-city' and se.source_status = 'live' and c.kind = 'event' and c.status = 'open' and e.status = 'published')$$, '0', 'AC-CG-19b no open cards on published TCDA events');
select pg_temp.t($$(select status from public.events e join public.source_events se on se.cluster_id = e.id where se.external_key = 'tc-x') = 'pending'$$, 'AC-CG-19b control event on another source stays pending');
select pg_temp.owner_bulk_tcda();
select pg_temp.eq($$(select count(*) from public.event_changes ec where ec.decided_by = 'rule:owner_bulk_approve' and ec.event_id in (select id from tcda_ids where id in (select distinct se.cluster_id from public.source_events se join public.sources s on s.id = se.source_id where s.slug = 'visit-tahoe-city')))$$, '2', 'AC-CG-19b second owner run adds no audit rows');
select pg_temp.rb('tcda2', 'visit-tahoe-city', pg_temp.tcda_items());
select pg_temp.cluster_all();
select pg_temp.eq($$(select count(distinct e.id) from public.events e join public.source_events se on se.cluster_id = e.id join public.sources s on s.id = se.source_id
  where s.slug = 'visit-tahoe-city' and se.source_status = 'live' and e.status = 'published')$$, '2', 'AC-CG-19b published events stay published after re-ingest');

select * from finish();
rollback;