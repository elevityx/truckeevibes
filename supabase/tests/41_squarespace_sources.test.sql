-- Coverage Gaps B3b (#79, Spec_Coverage_Gaps_B3 AC-B3B-10..13, 19, 20).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------------------------------
-- Shared helpers (this block is repeated verbatim at the top of each M1 pgTAP file; pgTAP files cannot include).
-- Every call into code under test goes through pg_temp.v / pg_temp.x / pg_temp.rb, which turn a database error into a
-- text value, so a missing object fails exactly one assertion instead of aborting the whole file.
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
-- scalar expression -> text as ctx in (postgres, anon, authenticated-user, admin, service_role); error -> 'ERR:<state>|<msg>|<detail>'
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
-- statement -> 'OK' or the same ERR text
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
-- an ERR text carries this SQLSTATE / this exact message / this detail
create function pg_temp.err(p_x text, p_state text, p_msg text, p_detail text default null) returns boolean language sql as $$
  select p_x like 'ERR:' || p_state || '|' || p_msg || '|' || coalesce(p_detail, '') || case when p_detail is null then '%' else '' end
$$;
create function pg_temp.errm(p_x text, p_msg text) returns boolean language sql as $$
  select p_x like 'ERR:%|' || p_msg || '|%' $$;
-- md5 over a whole table / query (row text sorted), '-' when empty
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

-- assertion wrappers: the expression is evaluated through pg_temp.q, so a missing object fails this assertion only
create function pg_temp.eq(p_expr text, p_expected text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), p_expected, p_desc) $$;
create function pg_temp.t(p_expr text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), 'true', p_desc) $$;
create function pg_temp.jb(p_t text) returns jsonb language plpgsql as $$
begin return p_t::jsonb; exception when others then return null; end $$;

-- local-time helpers: an ISO UTC timestamp for "<days> from today at hh:mm Pacific (+ plus minutes)"
create function pg_temp.ts(p_days int, p_hh int, p_mm int default 0, p_plus int default 0) returns text language sql as $$
  select to_char(((((now() at time zone 'America/Los_Angeles')::date + p_days) + make_time(p_hh, p_mm, 0)
                   + make_interval(mins => p_plus)) at time zone 'America/Los_Angeles') at time zone 'UTC',
                 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
$$;
create function pg_temp.tstz(p_days int, p_hh int, p_mm int default 0, p_plus int default 0) returns timestamptz language sql as $$
  select pg_temp.ts(p_days, p_hh, p_mm, p_plus)::timestamptz $$;

-- fixtures. Item key names are the camelCase of the `facts` columns (S1.2 step 6) plus the plan-3.2 SourceEvent keys.
create function pg_temp.mk_admin() returns void language plpgsql as $$
begin
  insert into auth.users (id, aud, role, email)
    select ('e1500000-0000-4000-a000-00000000000' || n)::uuid, 'authenticated', 'authenticated', 'm1fx' || n || '@example.test'
      from generate_series(1, 2) n on conflict do nothing;
  insert into public.admins (user_id, note) values ('e1500000-0000-4000-a000-000000000001', 'm1 test') on conflict do nothing;
end $$;
-- an enabled, permitted, evidenced source (the gate allows it); trust/class as asked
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
-- n distinct, non-clustering items (unique md5 titles, 5 time slots a day over ~100 days). The first p_changed items get
-- a " v2" title suffix (a content change); p_urlbase sets the URL prefix.
create function pg_temp.bulk(p_n int, p_prefix text default 'b', p_changed int default 0, p_urlbase text default 'https://example.test/e/') returns jsonb
language sql as $$
  select coalesce(jsonb_agg(pg_temp.item(p_prefix || n, 'Fest ' || substr(md5(p_prefix || n), 1, 12) || case when n <= p_changed then ' v2' else '' end,
                                         1 + (n % 100), 9 + (n % 5) * 2, jsonb_build_object('url', p_urlbase || p_prefix || n))), '[]')
    from generate_series(1, p_n) n
$$;
-- issue a fresh grant for exactly this source and submit; returns the RPC result. Runs as postgres.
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
-- run_batch returning only the error text (or 'OK'): for refusals whose result row is not needed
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
-- run_batch with the outcome recorded under a label (never raises)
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
-- drain the cluster outbox; returns the last result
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
-- ingest + drain in one step (label records the batch result)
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
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.mk_admin();

create function pg_temp.shift(p jsonb, days int) returns jsonb language sql as $$
  select coalesce(jsonb_agg(
    (e
      || case when e ? 'startsAt' then jsonb_build_object('startsAt', to_char((e->>'startsAt')::timestamptz + make_interval(days => days), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) else '{}'::jsonb end
      || case when e ? 'endsAt' then jsonb_build_object('endsAt', to_char((e->>'endsAt')::timestamptz + make_interval(days => days), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) else '{}'::jsonb end
      || case when e ? 'startDate' then jsonb_build_object('startDate', ((e->>'startDate')::date + days)::text) else '{}'::jsonb end
      || case when e ? 'endDate' then jsonb_build_object('endDate', ((e->>'endDate')::date + days)::text) else '{}'::jsonb end
    )), '[]'::jsonb)
  from jsonb_array_elements(p) e
$$;

select pg_temp.eq($$(select string_agg(slug||':'||family||':'||class::text||':'||trust::text||':'||enabled::text||':'||cadence||':'||page_cap||':'||array_to_string(allowed_methods,'+'), ',' order by slug)
  from public.sources where slug in ('arts-for-the-schools','asc-training-center','sierra-state-parks','tahoe-snowfest'))$$,
  'arts-for-the-schools:html_squarespace:organizer:review:true:72h:2:html,asc-training-center:html_webflow:organizer:review:true:24h:2:html,sierra-state-parks:html_squarespace:organizer:review:true:24h:2:html,tahoe-snowfest:html_squarespace:organizer:review:true:24h:2:html',
  'AC-B3B-10 row tuple (Amendment R2 item 1: tahoe-snowfest ships at review)');
select pg_temp.t($$(select count(*) = 4 from public.sources where slug in ('tahoe-snowfest','sierra-state-parks','asc-training-center','arts-for-the-schools')
  and terms_note = 'No site terms; Squarespace AUP §1.6 names crawling of the Services (Webflow terms unverified). Read under owner decision 2026-11-30.')$$,
  'AC-B3B-10 terms note on each');
select pg_temp.t($$(select robots_hash from public.sources where slug = 'arts-for-the-schools') = 'b8b63967ce1926c88db1906602669b6b215ef81944f72cc5d9b26b6c1b03124d'$$,
  'AC-B3B-10 AftS keeps its robots hash');
select pg_temp.eq($$(select private.area_for(39.3364::double precision, -120.3497::double precision))$$, 'truckee', 'AC-B3B-10 ASC pin area truckee');

update public.sources set next_due_at = now() - interval '1 hour' where slug in ('tahoe-snowfest','sierra-state-parks','asc-training-center','arts-for-the-schools');
select pg_temp.t($$(select count(*) = 4 from jsonb_array_elements(public.svc_issue_run_grants() -> 'grants') g
  where g #>> '{source,slug}' in ('tahoe-snowfest','sierra-state-parks','asc-training-center','arts-for-the-schools')
    and g #>> '{source,allowed_methods}' = '["html"]')$$,
  'AC-B3B-11 grants with allowed_methods html');

select pg_temp.rb('sf-timed', 'tahoe-snowfest', jsonb_build_array(
  jsonb_build_object('externalKey','b3b:sf#timed', 'title','Sample Hall Night', 'startsAt', pg_temp.ts(3,19), 'endsAt', pg_temp.ts(3,21),
    'allDay', false, 'timeKnown', true, 'venueName','Sample Hall', 'address','10 Main St', 'town','Truckee', 'url','https://www.tahoesnowfest.org/events/sample',
    'priceKind','unknown','age','unknown','categoriesHint', jsonb_build_array('community'))));
select pg_temp.x('postgres', $$select public.svc_set_venue_geocode(v.id, 39.167885, -120.145061, 'census') from public.venues v where v.name = 'Sample Hall' limit 1$$);
select pg_temp.cluster_all();
-- Amendment R2 item 1: SnowFest ships at review, so the timed item waits for a reviewer; the follow-up promotion to auto
-- (after two clean live reads) publishes it. Trust is put back to review before the re-application snapshot below.
select pg_temp.t($$(select e.status::text = 'pending' and e.area = 'tahoe_city_west_shore' from public.events e join public.source_events se on se.cluster_id = e.id where se.external_key = 'b3b:sf#timed' limit 1)$$, 'AC-B3B-12 timed SnowFest-like item is pending in tahoe_city_west_shore at shipped trust review');
select pg_temp.t($$(select exists(select 1 from public.review_cards rc join public.source_events se on se.cluster_id = rc.event_id where se.external_key = 'b3b:sf#timed' and rc.status = 'open'))$$,
  'AC-B3B-12 the pending SnowFest-like item has an open card');
update public.sources set trust = 'auto' where slug = 'tahoe-snowfest';
select pg_temp.cluster_all();
select pg_temp.t($$(select e.status::text = 'published' and e.area = 'tahoe_city_west_shore' from public.events e join public.source_events se on se.cluster_id = e.id where se.external_key = 'b3b:sf#timed' limit 1)$$, 'AC-B3B-12 after a promotion to auto + drain the timed SnowFest-like item publishes into tahoe_city_west_shore');
update public.sources set trust = 'review' where slug = 'tahoe-snowfest';

select pg_temp.rb('asc-allday', 'asc-training-center', jsonb_build_array(
  jsonb_build_object('externalKey','b3b:asc#day','title','Sample Ski Day','startsAt', pg_temp.ts(5,0),'allDay', true,'timeKnown', false,'startDate',(now()::date + 5)::text,
    'endDate',(now()::date + 6)::text,'venueName','Auburn Ski Club Training Center','address','19960 Boreal Ridge Rd, Soda Springs, CA 95728',
    'town','Soda Springs','lat',39.3364,'lng',-120.3497,'url','https://www.asctrainingcenter.org/events','priceKind','unknown','age','unknown','categoriesHint','[]'::jsonb)));
select pg_temp.cluster_all();
select pg_temp.t($$(select e.status::text = 'pending' from public.events e join public.source_events se on se.cluster_id = e.id where se.external_key = 'b3b:asc#day' limit 1)$$, 'AC-B3B-12 all-day ASC-like item stays pending');
select pg_temp.t($$(select exists(select 1 from public.review_cards rc join public.events e on e.id = rc.event_id join public.source_events se on se.cluster_id = e.id where se.external_key = 'b3b:asc#day' and rc.status = 'open'))$$,
  'AC-B3B-12 all-day ASC-like item raises an open card');

-- AC-B3B-19 (Amendment R2 item 4): the golden payload is the exact batch the real runner submits for the contaminated
-- ingest/fixtures/squarespace/eventlist-golden.html (htmlSquarespace.test.ts asserts this block = golden-payload.json = the
-- captured submission). It is submitted unchanged except for a whole-day date shift into the window.
-- BEGIN golden squarespace
create temp table _golden as select $golden$[{"externalKey":"sqs:www.tahoesnowfest.org#/events/golden-sample","title":"Golden Sample Night","startsAt":"2027-03-29T02:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["nightlife"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2027-03-29T04:00:00Z","venueName":"Golden Hall","tagReasons":["cat:title_kw","price:unknown","age:unknown"],"address":"100 Golden Way Truckee, CA, 96161","town":"Tahoe City","url":"https://www.tahoesnowfest.org/events/golden-sample"},{"externalKey":"sqs:www.tahoesnowfest.org#/events/golden-fallback","title":"Golden Fallback Morning","startsAt":"2027-03-29T07:00:00Z","allDay":true,"timeKnown":false,"tz":"America/Los_Angeles","categoriesHint":["community"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","startDate":"2027-03-29","endDate":"2027-03-30","venueName":"Tahoe City","tagReasons":["price:unknown","age:unknown","cat:default"],"address":"Tahoe City, CA 96145","town":"Tahoe City","lat":39.1677134,"lng":-120.1451812,"url":"https://www.tahoesnowfest.org/events/golden-fallback"}]$golden$::jsonb as p;
-- END golden squarespace
set local timezone to 'UTC';
create temp table _golden_sent as select pg_temp.shift(p, (current_date + 10) - date '2027-03-28') as p from _golden;
-- the stored facts an item of the payload must produce (clean_source_item keys; absent payload keys are null). An all-day
-- item's instants are canonical: local midnight of startDate / endDate in the item tz (the date shift can cross DST).
create function pg_temp.golden_facts(g jsonb) returns jsonb language sql as $$
  select jsonb_build_object('title', g -> 'title',
    'starts_at', case when (g ->> 'allDay')::boolean
      then to_jsonb(to_char(((g ->> 'startDate')::date::timestamp at time zone (g ->> 'tz')) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      else g -> 'startsAt' end,
    'ends_at', case when (g ->> 'allDay')::boolean
      then to_jsonb(to_char(((g ->> 'endDate')::date::timestamp at time zone (g ->> 'tz')) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      else coalesce(g -> 'endsAt', 'null'::jsonb) end,
    'all_day', g -> 'allDay', 'start_date', coalesce(g -> 'startDate', 'null'::jsonb), 'end_date', coalesce(g -> 'endDate', 'null'::jsonb),
    'time_known', g -> 'timeKnown', 'venue_name', g -> 'venueName', 'address', g -> 'address', 'town', g -> 'town',
    'lat', coalesce(g -> 'lat', 'null'::jsonb), 'lng', coalesce(g -> 'lng', 'null'::jsonb), 'url', g -> 'url', 'ticket_url', 'null'::jsonb,
    'price_kind', g -> 'priceKind', 'price_min', 'null'::jsonb, 'price_max', 'null'::jsonb, 'age', g -> 'age',
    'categories', g -> 'categoriesHint', 'cancelled', 'false'::jsonb) $$;
select pg_temp.eq($$(select jsonb_array_length(p) from _golden)$$, '2', 'AC-B3B-19 the golden payload holds the two clean items of the contaminated fixture');
select pg_temp.rb('sq-golden', 'tahoe-snowfest', (select p from _golden_sent));
select pg_temp.cluster_all();
select pg_temp.eq($$pg_temp.r('sq-golden', 'new')$$, '2', 'AC-B3B-19 the golden submit is accepted: two new source events');
select pg_temp.eq($$(select count(*) from jsonb_array_elements((select p from _golden_sent)) g
  join public.source_events se on se.source_id = (select id from public.sources where slug = 'tahoe-snowfest') and se.external_key = g ->> 'externalKey'
  where se.facts = pg_temp.golden_facts(g)
    and se.title = g ->> 'title' and se.url = g ->> 'url' and se.starts_at = (pg_temp.golden_facts(g) ->> 'starts_at')::timestamptz
    and se.all_day = (g ->> 'allDay')::boolean and se.time_known = (g ->> 'timeKnown')::boolean
    and se.categories = array(select jsonb_array_elements_text(g -> 'categoriesHint'))
    and se.tag_reasons = array(select jsonb_array_elements_text(g -> 'tagReasons')))$$, '2',
  'AC-B3B-19 each stored source_events row equals its golden payload item (facts, columns, categories, tag reasons)');
select pg_temp.eq($$(select count(*) from jsonb_array_elements((select p from _golden_sent)) g
  join public.source_events se on se.source_id = (select id from public.sources where slug = 'tahoe-snowfest') and se.external_key = g ->> 'externalKey'
  join public.source_event_versions sev on sev.source_event_id = se.id
  where sev.normalized = pg_temp.golden_facts(g) and sev.normalized = se.facts and sev.normalized_hash = se.content_hash)$$, '2',
  'AC-B3B-19 each golden item has exactly one version whose contents equal the payload item and the stored facts');
select pg_temp.eq($$(select count(*) from public.events e join public.source_events se on se.cluster_id = e.id
  where se.external_key in (select g ->> 'externalKey' from jsonb_array_elements((select p from _golden_sent)) g) and e.title = se.title)$$, '2',
  'AC-B3B-19 both golden items reach events with their stored titles');
select pg_temp.eq($$(select (select count(*) from public.source_events x where x::text ~* '(sentinel|530-555-0142|img\.example\.test|SYNTHETIC-)')
  + (select count(*) from public.source_event_versions x where x::text ~* '(sentinel|530-555-0142|img\.example\.test|SYNTHETIC-)')
  + (select count(*) from public.events x where x::text ~* '(sentinel|530-555-0142|img\.example\.test|SYNTHETIC-)')
  + (select count(*) from public.venues x where x::text ~* '(sentinel|530-555-0142|img\.example\.test|SYNTHETIC-)'))$$, '0',
  'AC-B3B-19 no sentinel in source_events, source_event_versions, events or venues');

update public.sources set enabled = false where slug in ('tahoe-snowfest','arts-for-the-schools');
update public.sources set trust = 'auto' where slug = 'sierra-state-parks';
select pg_temp.x('postgres', $$select private.record_source_terms('asc-training-center', 'permitted', array['html']::text[], 'https://www.asctrainingcenter.org/events',
  (select terms_hash from public.sources where slug = 'asc-training-center'), 'owner', '2026-12-01', '2027-06-01', 'Terms refresh 2027-01-01: permitted.')$$);
create temp table _b3b_before as select slug, updated_at, enabled, trust, config, terms_note, terms_reviewed_at, terms_recheck_at, family, cadence, page_cap
  from public.sources where slug in ('tahoe-snowfest','sierra-state-parks','asc-training-center','arts-for-the-schools');
-- BEGIN migration copy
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
-- END migration copy
select pg_temp.t($$(select not exists (
  select 1 from _b3b_before b join public.sources s using (slug)
   where row(b.slug, b.updated_at, b.enabled, b.trust, b.config, b.terms_note, b.terms_reviewed_at, b.terms_recheck_at, b.family, b.cadence, b.page_cap)
     is distinct from row(s.slug, s.updated_at, s.enabled, s.trust, s.config, s.terms_note, s.terms_reviewed_at, s.terms_recheck_at, s.family, s.cadence, s.page_cap)
))$$, 'AC-B3B-20 re-application changes no column of the four rows');

select * from finish();
rollback;
