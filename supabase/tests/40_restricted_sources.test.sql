-- Coverage Gaps B3a (#85, Spec_Coverage_Gaps_B3 AC-B3A-18..24, 37).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------------------------------
-- Shared helpers (this block is repeated verbatim at the top of each M1 pgTAP file; pgTAP files cannot include).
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


select pg_temp.mk_admin();

select pg_temp.eq($$(select string_agg(slug||':'||family||':'||class||':'||trust||':'||enabled||':'||manual_only||':'||automation_restricted||':'||cadence||':'||page_cap||':'||array_to_string(allowed_methods,'+')||':'||(config->>'readMode'), ',' order by slug)
  from public.sources where slug in ('palisades-tahoe','donner-memorial-sp','clair-tappaan','tcpud-rec1'))$$,
  'clair-tappaan:elfsight:venue:review:true:true:true:24h:1:feed:honest,donner-memorial-sp:parks_ca_cards:municipal:review:true:true:true:24h:1:html:honest,palisades-tahoe:alterra_events:venue:review:true:true:true:24h:1:html:honest,tcpud-rec1:rec1_catalog:municipal:review:true:true:true:168h:12:html+api:honest',
  'AC-B3A-18 four restricted rows');

select pg_temp.t($$(select count(*) = 1 from public.sources where slug = 'homewood' and config ->> 'readMode' = 'honest')$$, 'AC-B3A-18 homewood comes only from 20261201000700 (Amendment H), not from this migration');

update public.sources set next_due_at = now() - interval '1 hour' where slug in ('palisades-tahoe','donner-memorial-sp','clair-tappaan','tcpud-rec1');
select pg_temp.eq($$(select count(*) from jsonb_array_elements(public.svc_issue_run_grants() -> 'grants') g where g #>> '{source,slug}' in ('palisades-tahoe','donner-memorial-sp','clair-tappaan','tcpud-rec1'))$$, '0', 'AC-B3A-19 no scheduled grant');

create temp table _pal_grant as select pg_temp.jb(pg_temp.v('service_role', $sql$select public.svc_manual_grant('palisades-tahoe')::text$sql$)) as g;
select pg_temp.t($$(select (g ->> 'grant') is not null from _pal_grant)$$, 'AC-B3A-20 palisades grant ok');
select ok(pg_temp.err(pg_temp.v('service_role', $sql$select public.svc_manual_grant('palisades-tahoe')::text$sql$), 'P0001', 'manual_grant_refused'), 'AC-B3A-20 palisades second refused');

select pg_temp.t($$(select (pg_temp.jb(pg_temp.v('service_role', $sql$select public.svc_manual_grant('tcpud-rec1')::text$sql$)) ->> 'grant') is not null)$$, 'AC-B3A-20 tcpud grant ok');
select ok(pg_temp.err(pg_temp.v('service_role', $sql$select public.svc_manual_grant('tcpud-rec1')::text$sql$), 'P0001', 'manual_grant_refused'), 'AC-B3A-20 tcpud second refused');

select pg_temp.eq($$(select count(*) from public.sources where slug in ('palisades-tahoe','donner-memorial-sp','clair-tappaan','tcpud-rec1') and terms_note like 'Manual read only (owner 2026-11-30, C&D risk accepted); %' and length(terms_note) <= 200)$$, '4', 'AC-B3A-21 terms');

-- AC-B3A-22 golden stored rows. The literal below is the Palisades payload that the real manual-read main submits for the A.14
-- fixture at now = 2027-01-04T20:00:00Z (honest.test.ts AC-B3A-09 asserts equality). Shifted to today, stored through the
-- manual grant above + svc_ingest_batch + svc_cluster_and_publish; then no stored column carries a sentinel.
-- BEGIN golden palisades
create temp table _golden (p jsonb);
insert into _golden values ($golden$[{"externalKey":"alterra:www.palisadestahoe.com#/events-and-activities/events-calendar/sample-timed-same-day","title":"Sample Timed Same Day","startsAt":"2027-01-11T01:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["community"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2027-01-11T04:00:00Z","venueName":"The Village at Palisades Tahoe","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"1750 Village East Rd, Olympic Valley, CA 96146","town":"Olympic Valley","lat":39.197341,"lng":-120.23277,"url":"https://www.palisadestahoe.com/events-and-activities/events-calendar/sample-timed-same-day"},
{"externalKey":"alterra:www.palisadestahoe.com#/events-and-activities/events-calendar/sample-three-day-timed","title":"Sample Three Day Timed","startsAt":"2027-01-15T18:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["community"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2027-01-18T02:00:00Z","venueName":"Alpine Base Area, Palisades Tahoe","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"2600 Alpine Meadows Rd, Alpine Meadows, CA 96146","town":"Olympic Valley","lat":39.170244,"lng":-120.238773,"url":"https://www.palisadestahoe.com/events-and-activities/events-calendar/sample-three-day-timed"},
{"externalKey":"alterra:www.palisadestahoe.com#/events-and-activities/events-calendar/sample-series-a-1","title":"Sample Series A","startsAt":"2027-03-02T03:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["community"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2027-03-02T05:00:00Z","venueName":"The Village at Palisades Tahoe","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"1750 Village East Rd, Olympic Valley, CA 96146","town":"Olympic Valley","lat":39.197341,"lng":-120.23277,"url":"https://www.palisadestahoe.com/events-and-activities/events-calendar/sample-series-a-1","seriesUid":"alterra:sample series a|The Village at Palisades Tahoe"},
{"externalKey":"alterra:www.palisadestahoe.com#/events-and-activities/events-calendar/sample-series-a-2","title":"Sample Series A","startsAt":"2027-03-09T03:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["community"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2027-03-09T05:00:00Z","venueName":"The Village at Palisades Tahoe","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"1750 Village East Rd, Olympic Valley, CA 96146","town":"Olympic Valley","lat":39.197341,"lng":-120.23277,"url":"https://www.palisadestahoe.com/events-and-activities/events-calendar/sample-series-a-2","seriesUid":"alterra:sample series a|The Village at Palisades Tahoe"},
{"externalKey":"alterra:www.palisadestahoe.com#/events-and-activities/events-calendar/sample-midnight-end","title":"Sample Midnight End","startsAt":"2027-01-12T03:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["community"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","venueName":"The Village at Palisades Tahoe","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"1750 Village East Rd, Olympic Valley, CA 96146","town":"Olympic Valley","lat":39.197341,"lng":-120.23277,"url":"https://www.palisadestahoe.com/events-and-activities/events-calendar/sample-midnight-end"},
{"externalKey":"alterra:www.palisadestahoe.com#/events-and-activities/events-calendar/sample-overnight","title":"Sample Overnight","startsAt":"2027-01-13T05:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["community"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2027-01-13T09:00:00Z","venueName":"The Village at Palisades Tahoe","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"1750 Village East Rd, Olympic Valley, CA 96146","town":"Olympic Valley","lat":39.197341,"lng":-120.23277,"url":"https://www.palisadestahoe.com/events-and-activities/events-calendar/sample-overnight"},
{"externalKey":"alterra:www.palisadestahoe.com#/events-and-activities/events-calendar/sample-all-day-two","title":"Sample All Day Two","startsAt":"2027-01-30T08:00:00Z","allDay":true,"timeKnown":false,"tz":"America/Los_Angeles","categoriesHint":["community"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","startDate":"2027-01-30","endDate":"2027-02-01","venueName":"The Village at Palisades Tahoe","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"1750 Village East Rd, Olympic Valley, CA 96146","town":"Olympic Valley","lat":39.197341,"lng":-120.23277,"url":"https://www.palisadestahoe.com/events-and-activities/events-calendar/sample-all-day-two"},
{"externalKey":"alterra:www.palisadestahoe.com#2027-02-03|sample off host link","title":"Sample Off Host Link","startsAt":"2027-02-04T02:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["community"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2027-02-04T04:00:00Z","venueName":"The Village at Palisades Tahoe","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"1750 Village East Rd, Olympic Valley, CA 96146","town":"Olympic Valley","lat":39.197341,"lng":-120.23277,"url":"https://www.palisadestahoe.com/events-and-activities/events-calendar"},
{"externalKey":"alterra:www.palisadestahoe.com#2027-02-06|sample percent query","title":"Sample Percent Query","startsAt":"2027-02-07T02:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["community"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2027-02-07T04:00:00Z","venueName":"The Village at Palisades Tahoe","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"1750 Village East Rd, Olympic Valley, CA 96146","town":"Olympic Valley","lat":39.197341,"lng":-120.23277,"url":"https://www.palisadestahoe.com/events-and-activities/events-calendar"},
{"externalKey":"alterra:www.palisadestahoe.com#/events-and-activities/events-calendar/sample-far-out","title":"Sample Far Out","startsAt":"2027-06-11T01:00:00Z","allDay":false,"timeKnown":true,"tz":"America/Los_Angeles","categoriesHint":["community"],"rawSummaryLength":0,"priceKind":"unknown","age":"unknown","endsAt":"2027-06-11T03:00:00Z","venueName":"The Village at Palisades Tahoe","tagReasons":["cat:source_map","price:unknown","age:unknown"],"address":"1750 Village East Rd, Olympic Valley, CA 96146","town":"Olympic Valley","lat":39.197341,"lng":-120.23277,"url":"https://www.palisadestahoe.com/events-and-activities/events-calendar/sample-far-out"}]$golden$::jsonb);
-- END golden
-- adds `days` to every startsAt/endsAt (UTC instants) and startDate/endDate (dates)
create function pg_temp.shift(p jsonb, days int) returns jsonb language sql as $$
  select coalesce(jsonb_agg((select jsonb_object_agg(k, case
      when k in ('startsAt', 'endsAt') and jsonb_typeof(v) = 'string'
        then to_jsonb(to_char(((v #>> '{}')::timestamptz + make_interval(days => $2)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      when k in ('startDate', 'endDate') and jsonb_typeof(v) = 'string'
        then to_jsonb(to_char((v #>> '{}')::date + $2, 'YYYY-MM-DD'))
      else v end) from jsonb_each(x) e(k, v)) order by ord), '[]'::jsonb)
  from jsonb_array_elements($1) with ordinality a(x, ord)
$$;
create temp table _pal_batch as select public.svc_ingest_batch(
    (select g ->> 'grant' from _pal_grant),
    jsonb_build_object('status', 'ok', 'started_at', to_char((now() - interval '1 second') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                       'http_status', 200, 'parser_version', 'alterra_events.1-c5-h', 'robots', '{}'::jsonb,
                       'error_code', 'partial_calendar', 'covered_from', current_date::text, 'covered_until', current_date::text),
    pg_temp.shift((select p from _golden), current_date - date '2027-01-04')) as r;
select pg_temp.cluster_all();
select is((select jsonb_array_length(p) from _golden), 10, 'AC-B3A-22 golden: 10 items (A.14 outcomes after honestFacts)');
select is((select r ->> 'status' from _pal_batch), 'partial', 'AC-B3A-22 golden batch partial after contact-bearing rows are rejected');
select is((select (r ->> 'new')::int from _pal_batch), 10, 'AC-B3A-22 golden: 10 new occurrences');
select is((select (r ->> 'invalid')::int from _pal_batch), 0, 'AC-B3A-22 golden: 0 invalid');
create temp view _pal_se as select se.* from public.source_events se join public.sources s on s.id = se.source_id where s.slug = 'palisades-tahoe';
create temp view _pal_ev as select e.* from public.events e where e.id in (select cluster_id from _pal_se);
select is((select count(*)::int from _pal_se where cluster_id is not null and not needs_cluster), 10, 'AC-B3A-22 every golden occurrence clustered');
select is((select count(*)::int from public.source_event_versions v where v.source_event_id in (select id from _pal_se)), 10, 'AC-B3A-22 one version per occurrence');
select is((select count(*)::int from _pal_ev where status = 'pending' and not all_day), 9, 'AC-B3A-22 the 9 timed events wait for review (trust review, Amendment R3)');
select is((select count(*)::int from _pal_ev where status = 'published'), 0, 'AC-B3A-22 nothing from Palisades auto-publishes (trust review)');
select is((select string_agg(title || ':' || status, ',') from _pal_ev where all_day), 'Sample All Day Two:pending', 'AC-B3A-22 the all-day event waits for review');
select is((select count(*)::int from public.series x where x.id in (select series_id from _pal_ev)), 1, 'AC-B3A-22 the 2-row series stored');
select is((select count(*)::int from public.venues x where x.id in (select venue_id from _pal_ev)), 2, 'AC-B3A-22 the two config venues used (default Village, Alpine Base Area)');
create function pg_temp.dirty(p_text text) returns boolean language sql as $$
  select coalesce(p_text, '') ilike any (array['%SENTINEL%', '%sentinel@example.test%', '%sentinel\%40example.test%', '%530-555-0142%', '%img.example.test%']) $$;
select ok(pg_temp.dirty('x SENTINEL-DESC y') and pg_temp.dirty('?c=sentinel%40example.test') and not pg_temp.dirty('Sample Percent Query https://www.palisadestahoe.com/events-and-activities/events-calendar'), 'AC-B3A-22 the sentinel matcher works');
select is((select count(*)::int from _pal_se se where pg_temp.dirty(se::text) or pg_temp.dirty(se.facts::text)), 0, 'AC-B3A-22 no sentinel in source_events (any column, facts)');
select is((select count(*)::int from public.source_event_versions v where v.source_event_id in (select id from _pal_se) and pg_temp.dirty(v.normalized::text)), 0, 'AC-B3A-22 no sentinel in source_event_versions.normalized');
select is((select count(*)::int from _pal_ev e where pg_temp.dirty(e.title) or pg_temp.dirty(e.summary) or pg_temp.dirty(e.organizer_url) or pg_temp.dirty(e.ticket_url)), 0, 'AC-B3A-22 no sentinel in events');
select is((select count(*)::int from public.venues x where x.id in (select venue_id from _pal_ev) and (pg_temp.dirty(x.name) or pg_temp.dirty(x.address))), 0, 'AC-B3A-22 no sentinel in venues');
select is((select count(*)::int from public.series x where x.id in (select series_id from _pal_ev) and (pg_temp.dirty(x.source_uid) or pg_temp.dirty(x.title))), 0, 'AC-B3A-22 no sentinel in series');

-- AC-B3A-37 re-application
update public.sources set enabled = false where slug = 'palisades-tahoe';
update public.sources set trust = 'auto' where slug = 'clair-tappaan';
do $$ begin
  perform private.record_source_terms('donner-memorial-sp', 'permitted', array['html']::text[], 'https://www.parks.ca.gov/ConditionsOfUse',
    (select terms_hash from public.sources where slug = 'donner-memorial-sp'), 'owner', '2027-01-01', '2027-06-01', 'Terms refresh 2027-01-01: permitted.');
end $$;
create temp table _b3a_before as select * from public.sources where slug in ('palisades-tahoe','donner-memorial-sp','clair-tappaan','tcpud-rec1');
-- BEGIN rows
do $$ begin
  if exists (select 1 from public.sources where slug = 'palisades-tahoe') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values ('palisades-tahoe', 'Palisades Tahoe', 'https://www.palisadestahoe.com/events-and-activities/events-calendar', '{www.palisadestahoe.com}', 'alterra_events', 'venue'::public.source_class, '24h', 1, 'review'::public.source_trust, '{"mapper":"manual_alterra","readMode":"honest","feedUrl":"https://www.palisadestahoe.com/events-and-activities/events-calendar","link":"https://www.palisadestahoe.com/events-and-activities/events-calendar","tz":"America/Los_Angeles","town":"Olympic Valley","dropTypes":["Camps and Clinics"],"defaultLocation":"The Village at Palisades Tahoe","venues":[{"displayName":"The Village at Palisades Tahoe","name":"The Village at Palisades Tahoe","address":"1750 Village East Rd, Olympic Valley, CA 96146","lat":39.197341,"lng":-120.23277},{"displayName":"Olympic Village Events Center","name":"Olympic Village Events Center","address":"1750 Village East Rd, Olympic Valley, CA 96146","lat":39.197341,"lng":-120.23277},{"displayName":"Palisades Base Area","name":"Palisades Tahoe Base Area","address":"1960 Squaw Valley Rd, Olympic Valley, CA 96146","lat":39.197542,"lng":-120.235695},{"displayName":"Palisades On-Mountain","name":"Palisades Tahoe (on mountain)","address":"1960 Squaw Valley Rd, Olympic Valley, CA 96146","lat":39.197542,"lng":-120.235695},{"displayName":"Palisades High Camp","name":"High Camp, Palisades Tahoe","address":"1960 Squaw Valley Rd, Olympic Valley, CA 96146","lat":39.197542,"lng":-120.235695},{"displayName":"Alpine Base Area","name":"Alpine Base Area, Palisades Tahoe","address":"2600 Alpine Meadows Rd, Alpine Meadows, CA 96146","lat":39.170244,"lng":-120.238773},{"displayName":"Alpine On-Mountain","name":"Alpine Meadows (on mountain), Palisades Tahoe","address":"2600 Alpine Meadows Rd, Alpine Meadows, CA 96146","lat":39.170244,"lng":-120.238773}]}'::jsonb);
  perform private.record_source_terms('palisades-tahoe', 'permitted', array['html']::text[], 'https://www.alterra.co/terms-of-use',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'palisades-tahoe'), 'owner', '2026-12-01', '2027-12-01', 'Manual read only (owner 2026-11-30, C&D risk accepted); Alterra terms forbid bots; facts only, honest UA; no venue OK');
  update public.sources set manual_only = true, automation_restricted = true where slug = 'palisades-tahoe';
  update public.sources set enabled = true where slug = 'palisades-tahoe';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'donner-memorial-sp') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values ('donner-memorial-sp', 'Donner Memorial State Park', 'https://www.parks.ca.gov/?page_id=503', '{www.parks.ca.gov}', 'parks_ca_cards', 'municipal'::public.source_class, '24h', 1, 'review'::public.source_trust, '{"mapper":"manual_parks_ca","readMode":"honest","feedUrl":"https://www.parks.ca.gov/?page_id=503","link":"https://www.parks.ca.gov/?page_id=503","tz":"America/Los_Angeles","town":"Truckee","venue":{"name":"Donner Memorial State Park","address":"12593 Donner Pass Rd, Truckee, CA 96161","lat":39.324649,"lng":-120.232491}}'::jsonb);
  perform private.record_source_terms('donner-memorial-sp', 'permitted', array['html']::text[], 'https://www.parks.ca.gov/ConditionsOfUse',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'donner-memorial-sp'), 'owner', '2026-12-01', '2027-12-01', 'Manual read only (owner 2026-11-30, C&D risk accepted); State Parks terms forbid bots; facts only, honest UA, no republishing beyond facts + link; no venue OK');
  update public.sources set manual_only = true, automation_restricted = true where slug = 'donner-memorial-sp';
  update public.sources set enabled = true where slug = 'donner-memorial-sp';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'clair-tappaan') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values ('clair-tappaan', 'Clair Tappaan Lodge', 'https://www.clairtappaanlodge.com/events-lake-tahoe/', '{www.clairtappaanlodge.com,core.service.elfsight.com}', 'elfsight', 'venue'::public.source_class, '24h', 1, 'review'::public.source_trust, '{"mapper":"manual_elfsight","readMode":"honest","widget":"a28da1af-8568-4882-bce5-7761b39c469a","feedUrl":"https://core.service.elfsight.com/p/boot/?w=a28da1af-8568-4882-bce5-7761b39c469a","link":"https://www.clairtappaanlodge.com/events-lake-tahoe/","locationIds":["c5ff5efb-4eaa-4c13-a637-26dc56621a70"],"tz":"America/Los_Angeles","town":"Norden","venue":{"name":"Clair Tappaan Lodge","address":"19940 Donner Pass Rd, Norden, CA 95724","lat":39.317461,"lng":-120.352414}}'::jsonb);
  perform private.record_source_terms('clair-tappaan', 'permitted', array['feed']::text[], 'https://www.clairtappaanlodge.com/terms/',
    (select encode(sha256(convert_to(config::text, 'UTF8')), 'hex') from public.sources where slug = 'clair-tappaan'), 'owner', '2026-12-01', '2027-12-01', 'Manual read only (owner 2026-11-30, C&D risk accepted); Sierra Club terms forbid bots (unverified); facts only, honest UA; no venue OK');
  update public.sources set manual_only = true, automation_restricted = true where slug = 'clair-tappaan';
  update public.sources set enabled = true where slug = 'clair-tappaan';
end $$;

do $$ begin
  if exists (select 1 from public.sources where slug = 'tcpud-rec1') then return; end if;
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, cadence, page_cap, trust, config) values ('tcpud-rec1', 'Tahoe City PUD programs', 'https://secure.rec1.com/CA/tahoe-city-public-utility-district-ca/catalog', '{secure.rec1.com}', 'rec1_catalog', 'municipal'::public.source_class, '168h', 12, 'review'::public.source_trust, '{"readMode":"honest","catalogUrl":"https://secure.rec1.com/CA/tahoe-city-public-utility-district-ca/catalog","tabs":["youthprograms"],"tz":"America/Los_Angeles","town":"Tahoe City","venues":[{"match":"winter sports park|ice rink|sled","name":"Tahoe City Winter Sports Park","address":"251 N Lake Blvd, Tahoe City, CA 96145","lat":39.167885,"lng":-120.145061},{"match":"fairway","name":"Fairway Community Center","address":"330 Fairway Dr, Tahoe City, CA 96145","lat":39.169581,"lng":-120.148463}]}'::jsonb);
  perform private.record_source_terms('tcpud-rec1', 'permitted', array['html','api']::text[], 'https://www.civicplus.help/legal-center/docs/civicplus-terms-of-use',
    'b0f1ea35ac30d7127d7b9d38e83fe5d29712a8e5e2d32b1ee6a34031b02ca0b9', 'owner', '2026-12-01', '2027-12-01', 'Manual read only (owner 2026-11-30, C&D risk accepted); CivicPlus terms forbid bots; facts only, honest UA, weekly; no agency OK');
  update public.sources set manual_only = true, automation_restricted = true where slug = 'tcpud-rec1';
  update public.sources set enabled = true where slug = 'tcpud-rec1';
  update public.sources set robots_checked_at = '2026-11-30', robots_hash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', ai_bots_blocked = false where slug = 'tcpud-rec1';
end $$;

-- END rows
select pg_temp.t($$(select (select count(*) from (select * from public.sources where slug in ('palisades-tahoe','donner-memorial-sp','clair-tappaan','tcpud-rec1') except select * from _b3a_before) x) = 0)$$, 'AC-B3A-37 re-application leaves rows unchanged');


-- AC-B3A-23 takedown (a)-(f). Fixture sources st-a, st-b (auto). st-a contributes a shared event (st-b too), a sole event with an
-- open card, and an undrained occurrence; a grant for st-a is issued (and committed in this transaction) before the takedown.
create function pg_temp.grant_only(p_slug text) returns text language plpgsql as $$
declare v_tok text;
begin
  update public.sources set next_due_at = now() + interval '1 day' where slug <> p_slug and next_due_at <= now();
  update public.sources set next_due_at = now() where slug = p_slug;
  select g ->> 'grant' into v_tok from jsonb_array_elements(public.svc_issue_run_grants() -> 'grants') g where g #>> '{source,slug}' = p_slug;
  return v_tok;
end $$;
-- st-a (organizer, priority 100) outranks st-b (municipal, 80), so it wins the shared event's fields and (c) is sensitive
create temp table _st as select pg_temp.mk_source('st-a', 'organizer', 'auto') as a, pg_temp.mk_source('st-b', 'municipal', 'auto') as b;
select pg_temp.ing('st-a-1', 'st-a', jsonb_build_array(pg_temp.item('st-a-sh', 'St Shared Gala', 31), pg_temp.item('st-a-k1', 'St A Solo', 30)));
select pg_temp.ing('st-b-1', 'st-b', jsonb_build_array(pg_temp.item('st-b-sh', 'St Shared Gala', 31)));
-- the undrained occurrence: a second full st-a batch (the two known items unchanged) plus one new item, not drained
select pg_temp.rb('st-a-2', 'st-a', jsonb_build_array(pg_temp.item('st-a-sh', 'St Shared Gala', 31), pg_temp.item('st-a-k1', 'St A Solo', 30),
                                                      pg_temp.item('st-a-u1', 'St A Undrained', 32)));
create temp table _st_grant as select pg_temp.grant_only('st-a') as tok;
insert into public.review_cards (kind, event_id, source_id)
  select 'event', e.id, (select a from _st) from public.events e where e.title = 'St A Solo' and e.merged_into is null;
create temp view _st_ev as select e.* from public.events e where e.title in ('St Shared Gala', 'St A Solo', 'St A Undrained') and e.merged_into is null;
create function pg_temp.st_a_refs(p_event uuid) returns int language sql as $$
  select count(*)::int from public.events e, jsonb_each_text(e.field_sources) f
    join public.source_event_versions v on f.value = 'sev:' || v.id
    join public.source_events se on se.id = v.source_event_id
   where e.id = p_event and se.source_id = (select a from _st) $$;
-- preconditions (each later assertion is sensitive)
select is(pg_temp.r('st-a-1', 'status') || '/' || pg_temp.r('st-b-1', 'status') || '/' || pg_temp.r('st-a-2', 'status'), 'ok/ok/ok', 'AC-B3A-23 fixture batches ok');
select is((select count(*)::int from public.source_events where source_id = (select a from _st) and external_key = 'st-a-u1' and needs_cluster and cluster_id is null), 1, 'AC-B3A-23 pre: one undrained st-a occurrence');
select ok((select tok from _st_grant) is not null, 'AC-B3A-23 pre: an st-a grant issued before the takedown');
select is((select string_agg(title || ':' || status, ',' order by title) from _st_ev), 'St A Solo:published,St Shared Gala:published', 'AC-B3A-23 pre: both events published');
select is((select count(*)::int from public.source_events z where z.cluster_id = (select id from _st_ev where title = 'St Shared Gala')), 2, 'AC-B3A-23 pre: the shared event has an st-a and an st-b occurrence');
select ok(pg_temp.st_a_refs((select id from _st_ev where title = 'St Shared Gala')) > 0, 'AC-B3A-23 pre: the shared event takes fields from st-a');
select is((select count(*)::int from public.review_cards c where c.event_id = (select id from _st_ev where title = 'St A Solo') and c.status = 'open'), 1, 'AC-B3A-23 pre: the sole event has an open card');

create temp table _tk as select $sql$
-- BEGIN takedownSql('st-a','test reason')
do $tk$
declare s public.sources; v_all uuid[]; v_r text := 'test reason'; e uuid;
begin
  perform set_config('lock_timeout', '30s', true);
  select * into s from public.sources x where x.slug = 'st-a' for no key update;
  if not found then raise exception 'takedown_no_source'; end if;
  perform pg_advisory_xact_lock(7311046001);
  update public.sources set enabled = false where id = s.id and enabled;
  select coalesce(array_agg(distinct se.cluster_id) filter (where se.cluster_id is not null), '{}') into v_all
    from public.source_events se where se.source_id = s.id;
  update public.source_events set source_status = 'gone', needs_cluster = false
   where source_id = s.id and (source_status <> 'gone' or needs_cluster);
  with sole as (
    select x.id, x.status from public.events x
     where x.id = any (v_all) and x.merged_into is null
       and not exists (select 1 from public.source_events z where z.cluster_id = x.id and z.source_status <> 'gone')
       and not (x.status = 'hidden' and x.status_by_admin and x.reject_reason like 'owner_takedown %')),
  upd as (
    update public.events x set status = 'hidden', status_by_admin = true, moderated_by = null, moderated_at = now(),
           reject_reason = left('owner_takedown ' || s.slug || ': ' || v_r, 200)
      from sole where x.id = sole.id returning x.id, sole.status)
  insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
  select id, 'status', to_jsonb(status::text), '"hidden"'::jsonb, 'rule:owner_takedown' from upd;
  update public.review_cards c set status = 'closed', decision = 'owner_takedown', decided_at = now(),
         reason = left('Owner takedown of ' || s.slug || ': ' || v_r, 200)
   where c.status = 'open' and c.kind in ('event', 'possible_duplicate')
     and (c.event_id in (select x.id from public.events x where x.reject_reason like 'owner_takedown ' || s.slug || ':%')
          or c.other_event_id in (select x.id from public.events x where x.reject_reason like 'owner_takedown ' || s.slug || ':%'));
  for e in select x.id from public.events x
            where x.id = any (v_all) and x.merged_into is null
              and exists (select 1 from public.source_events z where z.cluster_id = x.id and z.source_status <> 'gone')
  loop perform private.recompute_event(e); end loop;
end;
$tk$;
-- END takedownSql
$sql$::text as q;
select is(pg_temp.x('postgres', (select q from _tk)), 'OK', 'AC-B3A-23 takedown runs');

-- (a) every st-a occurrence retired, the undrained one included; (b) the earlier grant is refused; a drain changes nothing
select is((select count(*)::int from public.source_events where source_id = (select a from _st) and (source_status <> 'gone' or needs_cluster)), 0, 'AC-B3A-23 (a) every st-a occurrence gone and out of the outbox');
select is((select count(*)::int from public.source_events where source_id = (select a from _st)), 3, 'AC-B3A-23 (a) the three st-a occurrences kept as gone rows');
select ok(pg_temp.err(pg_temp.x('postgres', format('select public.svc_ingest_batch(%L, %L::jsonb, %L::jsonb)', (select tok from _st_grant),
    jsonb_build_object('status', 'ok', 'started_at', to_char((now() - interval '1 second') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                       'http_status', 200, 'parser_version', 'test-1'),
    jsonb_build_array(pg_temp.item('st-a-k2', 'St A Late', 33)))), '23514', 'source_not_permitted'), 'AC-B3A-23 (b) ingest on the earlier grant -> source_not_permitted');
create temp table _st_pre as select pg_temp.snap('public.events') as ev, pg_temp.snap('public.source_events') as se;
select pg_temp.cluster_all();
select is((select pg_temp.snap('public.events') || pg_temp.snap('public.source_events')), (select ev || se from _st_pre), 'AC-B3A-23 (a)(b) a drain after the takedown changes nothing');
select is(pg_temp.status_of('St A Undrained'), '<none>', 'AC-B3A-23 (a) the undrained st-a item never becomes an event');
select is(pg_temp.status_of('St A Late'), '<none>', 'AC-B3A-23 (b) the refused batch created nothing');
-- (c) the shared event stays published, recomputed without the st-a occurrence
select is(pg_temp.status_of('St Shared Gala'), 'published', 'AC-B3A-23 (c) shared event stays published');
select is(pg_temp.st_a_refs((select id from _st_ev where title = 'St Shared Gala')), 0, 'AC-B3A-23 (c) no st-a occurrence in field_sources');
select ok((select field_sources <> '{}'::jsonb from _st_ev where title = 'St Shared Gala'), 'AC-B3A-23 (c) field_sources still filled (from st-b)');
-- (d) the st-a-only event hidden by the owner takedown, one change row, its card closed
select is((select status::text || '|' || status_by_admin || '|' || reject_reason || '|' || (moderated_by is null) from public.events where title = 'St A Solo' and merged_into is null),
  'hidden|true|owner_takedown st-a: test reason|true', 'AC-B3A-23 (d) sole event hidden by the owner takedown');
select is((select string_agg(field || ' ' || old_value::text || '->' || new_value::text || ' ' || decided_by, ',') from public.event_changes
            where event_id = (select id from public.events where title = 'St A Solo' and merged_into is null) and decided_by = 'rule:owner_takedown'),
  'status "published"->"hidden" rule:owner_takedown', 'AC-B3A-23 (d) exactly one event_changes row');
select is((select string_agg(status || ':' || decision, ',') from public.review_cards where event_id = (select id from public.events where title = 'St A Solo' and merged_into is null)),
  'closed:owner_takedown', 'AC-B3A-23 (d) its card closed owner_takedown');
-- (e) a second run changes nothing
create temp table _st_snap as select pg_temp.snap('public.sources') as s, pg_temp.snap('public.source_events') as se, pg_temp.snap('public.events') as ev,
  pg_temp.snap('public.event_changes') as ch, pg_temp.snap('public.review_cards') as rc;
select is(pg_temp.x('postgres', (select q from _tk)), 'OK', 'AC-B3A-23 (e) second run succeeds');
select is((select pg_temp.snap('public.sources') || pg_temp.snap('public.source_events') || pg_temp.snap('public.events') || pg_temp.snap('public.event_changes') || pg_temp.snap('public.review_cards')),
  (select s || se || ev || ch || rc from _st_snap), 'AC-B3A-23 (e) sources, source_events, events, event_changes, review_cards unchanged');
-- (f) st-a disabled; st-b untouched
select is((select string_agg(slug || ':' || enabled, ',' order by slug) from public.sources where slug in ('st-a', 'st-b')), 'st-a:false,st-b:true', 'AC-B3A-23 (f) st-a disabled, st-b enabled');

-- AC-B3A-24 lock order
select ok((select q from _tk) ~ 'for no key update[\s\S]*pg_advisory_xact_lock\(7311046001\)', 'AC-B3A-24 the copy locks the row FOR NO KEY UPDATE before the cluster-drain lock');
select ok((select q from _tk) !~* 'for update;', 'AC-B3A-24 the copy has no FOR UPDATE');
select ok(
  (select prosrc from pg_proc p join pg_namespace n on p.pronamespace = n.oid where n.nspname = 'private' and p.proname = 'cluster_and_publish' limit 1)
    !~* 'from public\.sources[^;]*for update',
  'AC-B3A-24 cluster_and_publish does not FOR UPDATE sources');

select * from finish();
rollback;
