-- Coverage Gaps B1 (#71, Spec_Coverage_Gaps AC-CG-01..07).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------------------------------
-- copied verbatim from 14_queue_jobs.test.sql:8-199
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

-- n cards of p_kind for p_slug, half in each 7-day window (created 1 and 10 days ago); closed ones carry p_decision and, when
-- p_person, the admin uuid as decided_by.
create function pg_temp.cards(p_slug text, p_kind text, p_status text, p_decision text, p_person boolean, p_n int default 12)
returns void language sql as $$
  insert into public.review_cards (kind, status, source_id, created_at, decided_at, decision, decided_by)
  select p_kind, p_status, (select id from public.sources where slug = p_slug),
         now() - make_interval(days => case when n % 2 = 0 then 1 else 10 end),
         case when p_status = 'closed' then now() end, p_decision,
         case when p_person then 'e1500000-0000-4000-a000-000000000001'::uuid end
    from generate_series(1, p_n) n $$;
create function pg_temp.alerts(p_slug text) returns bigint language sql as $$
  select count(*) from public.review_cards where kind = 'source_budget' and source_id = (select id from public.sources where slug = p_slug) $$;

select pg_temp.mk_admin();

-- AC-CG-07 (reset): Chamber and Alibi arrive auto with no open source_budget card
select pg_temp.eq($$(select count(*)::text from public.sources where slug in ('truckee-chamber','alibi-truckee') and enabled and trust = 'auto' and not strict_auto)$$, '2', 'AC-CG-07 Chamber and Alibi are enabled auto on reset');
select pg_temp.eq($$(select count(*) from public.review_cards c join public.sources s on s.id = c.source_id where s.slug in ('truckee-chamber','alibi-truckee') and c.kind = 'source_budget' and c.status = 'open')$$, '0', 'AC-CG-07 ... and no open source_budget alert');

-- Fixtures
select pg_temp.mk_source('qa-auto', 'organizer', 'review');
select pg_temp.cards('qa-auto', 'event', 'closed', 'auto_published', false);

select pg_temp.mk_source('qa-sys', 'organizer', 'review');
select pg_temp.cards('qa-sys', 'event', 'closed', 'auto_published', false, 2);
select pg_temp.cards('qa-sys', 'event', 'closed', 'merged', false, 2);
select pg_temp.cards('qa-sys', 'event', 'closed', 'out_of_region', false, 2);
select pg_temp.cards('qa-sys', 'event', 'closed', 'autopilot_linked', false, 2);
select pg_temp.cards('qa-sys', 'event', 'closed', 'autopilot_opening', false, 2);
select pg_temp.cards('qa-sys', 'event', 'closed', 'autopilot_regional', false, 2);

select pg_temp.mk_source('qa-sysheld', 'organizer', 'review');
select pg_temp.cards('qa-sysheld', 'held_run', 'closed', 'autopilot_noop', false, 6);
select pg_temp.cards('qa-sysheld', 'held_run', 'closed', 'superseded', false, 6);

select pg_temp.mk_source('qa-exp', 'organizer', 'review');
select pg_temp.cards('qa-exp', 'event', 'closed', 'expired', false);

select pg_temp.mk_source('qa-person', 'organizer', 'review');
select pg_temp.cards('qa-person', 'event', 'closed', 'reject', true);

select pg_temp.mk_source('qa-held', 'organizer', 'review');
do $$ declare i int; v_run uuid; v_src uuid; begin
  select id into v_src from public.sources where slug = 'qa-held';
  for i in 1..12 loop
    v_run := gen_random_uuid();
    insert into public.source_runs (id, source_id, started_at, finished_at, status) values (v_run, v_src, now(), now(), 'ok');
    insert into public.held_runs (run_id, source_id, items, summary) values (v_run, v_src, '[]'::jsonb, '{}'::jsonb);
    insert into public.review_cards (kind, status, held_run_id, source_id, created_at)
      values ('held_run', 'open', v_run, v_src, now() - make_interval(days => case when i % 2 = 0 then 1 else 10 end));
  end loop;
end $$;

select pg_temp.mk_source('qa-five', 'organizer', 'review');
select pg_temp.cards('qa-five', 'event', 'open', null, false, 10);

select pg_temp.mk_source('qa-off', 'organizer', 'review');
select pg_temp.cards('qa-off', 'event', 'open', null, false);
select pg_temp.x('postgres', $$update public.sources set enabled = false where slug = 'qa-off'$$);

select pg_temp.mk_source('qa-link', 'organizer', 'link_only');
select pg_temp.cards('qa-link', 'event', 'open', null, false);

select pg_temp.mk_source('qa-manual', 'organizer', 'review');
select pg_temp.cards('qa-manual', 'event', 'open', null, false);
select pg_temp.x('postgres', $$update public.sources set manual_only = true where slug = 'qa-manual'$$);

select pg_temp.mk_source('qa-old', 'organizer', 'review');
select pg_temp.cards('qa-old', 'event', 'open', null, false);
select pg_temp.x('postgres', $$insert into public.review_cards (kind, source_id, created_at)
  select 'source_budget', id, now() - interval '8 days' from public.sources where slug = 'qa-old'$$);

select pg_temp.mk_source('qa-acked', 'organizer', 'review');
select pg_temp.cards('qa-acked', 'event', 'open', null, false);
select pg_temp.x('postgres', $$insert into public.review_cards (kind, status, source_id, decision, created_at, decided_at)
  select 'source_budget', 'closed', id, 'ack', now() - interval '3 days', now() - interval '3 days' from public.sources where slug = 'qa-acked'$$);

create temp table qa_trust0 as
  select slug, trust::text as trust from public.sources where slug like 'qa-%';
create temp table qa_open0 as
  select s.slug, count(*)::bigint as n from public.sources s
    join public.review_cards c on c.source_id = s.id and c.kind = 'event' and c.status = 'open'
   where s.slug like 'qa-%' group by s.slug;

-- AC-CG-01
create temp table cg01_src0 as select pg_temp.snap($q$public.sources$q$) s;
select ok((select s ~ '^[0-9a-f]{32}$' from cg01_src0), 'AC-CG-01 sources snapshot is a hash');
select is(pg_temp.x('postgres', $$select private.queue_budget()$$), 'OK', 'AC-CG-01 first queue_budget() runs');
select pg_temp.t($$(select pg_temp.snap('public.sources') = s from cg01_src0)$$, 'AC-CG-01 first run writes no sources row');
select pg_temp.t($$(select bool_and((select trust::text from public.sources where slug = t.slug) = t.trust) from qa_trust0 t)$$, 'AC-CG-01 first run leaves every qa-* trust unchanged');
select is(pg_temp.x('postgres', $$select private.queue_budget()$$), 'OK', 'AC-CG-01 second queue_budget() runs');
select pg_temp.t($$(select pg_temp.snap('public.sources') = s from cg01_src0)$$, 'AC-CG-01 second run still writes no sources row');
select pg_temp.t($$(select bool_and((select trust::text from public.sources where slug = t.slug) = t.trust) from qa_trust0 t)$$, 'AC-CG-01 second run leaves every qa-* trust unchanged');
select pg_temp.t($$(select bool_and(coalesce((select n from qa_open0 o where o.slug = s.slug), 0) =
    coalesce((select count(*) from public.review_cards c join public.sources x on x.id = c.source_id
               where x.slug = s.slug and c.kind = 'event' and c.status = 'open'), 0))
    from (select distinct slug from public.sources where slug like 'qa-%') s)$$, 'AC-CG-01 open event card counts per qa-* source unchanged');

-- AC-CG-02..05
select pg_temp.eq($$(select pg_temp.alerts('qa-auto')::text)$$, '0', 'AC-CG-02 qa-auto system closures -> 0 alerts');
select pg_temp.eq($$(select pg_temp.alerts('qa-sys')::text)$$, '0', 'AC-CG-02 qa-sys event system closures -> 0');
select pg_temp.eq($$(select pg_temp.alerts('qa-sysheld')::text)$$, '0', 'AC-CG-02 qa-sysheld held_run system closures -> 0');
select pg_temp.eq($$(select pg_temp.alerts('qa-exp')::text)$$, '1', 'AC-CG-03 qa-exp expired -> 1 alert');
select pg_temp.eq($$(select pg_temp.alerts('qa-person')::text)$$, '1', 'AC-CG-03 qa-person person reject -> 1');
select pg_temp.eq($$(select pg_temp.alerts('qa-held')::text)$$, '1', 'AC-CG-03 qa-held open held_run -> 1');
select pg_temp.eq($$(select pg_temp.alerts('qa-five')::text)$$, '0', 'AC-CG-03 qa-five 5 per window -> 0');
select pg_temp.eq($$(select pg_temp.alerts('qa-off')::text)$$, '0', 'AC-CG-05 qa-off disabled -> 0');
select pg_temp.eq($$(select pg_temp.alerts('qa-link')::text)$$, '0', 'AC-CG-05 qa-link link_only -> 0');
select pg_temp.eq($$(select pg_temp.alerts('qa-manual')::text)$$, '0', 'AC-CG-05 qa-manual manual_only -> 0');
select pg_temp.eq($$(select pg_temp.alerts('qa-old')::text)$$, '2', 'AC-CG-04 qa-old 8-day alert plus new -> 2');
select pg_temp.eq($$(select pg_temp.alerts('qa-acked')::text)$$, '1', 'AC-CG-04 qa-acked recent ack blocks second -> 1');

select pg_temp.x('postgres', $$select private.queue_budget()$$);
select pg_temp.eq($$(select pg_temp.alerts('qa-exp')::text)$$, '1', 'AC-CG-04 second run adds no qa-exp alert');
select pg_temp.eq($$(select pg_temp.alerts('qa-old')::text)$$, '2', 'AC-CG-04 second run adds no qa-old alert');

-- AC-CG-06 revival (migration copy)
select pg_temp.x('postgres', $$update public.sources set trust = 'link_only', etag = '"e1"', last_modified = 'Mon, 01 Jan 2026 00:00:00 GMT', content_hash = 'h1',
      next_due_at = now() + interval '3 days' where slug in ('truckee-chamber', 'alibi-truckee')$$);
select pg_temp.x('postgres', $$update public.sources set strict_auto = true where slug = 'truckee-chamber'$$);
select pg_temp.x('postgres', $$insert into public.review_cards (kind, source_id) select 'source_budget', id from public.sources
   where slug in ('truckee-chamber', 'alibi-truckee', 'visit-lake-tahoe')$$);
create temp table untouched0 as select pg_temp.snap($q$(select * from public.sources where slug in ('visit-lake-tahoe','ttusd-te','ttusd-ths'))$q$) s;
select ok((select s ~ '^[0-9a-f]{32}$' from untouched0), 'AC-CG-06 untouched snapshot is a hash');

-- BEGIN migration copy
update public.sources
   set trust = 'auto', strict_auto = false, next_due_at = now(), etag = null, last_modified = null, content_hash = null
 where slug in ('truckee-chamber', 'alibi-truckee')
   and (trust <> 'auto' or strict_auto);
update public.review_cards c
   set status = 'closed', decision = 'budget_revived', decided_at = now(),
       reason = 'Source revived by migration 20261201000200 (#71): the budget rule now only alerts.'
 where c.kind = 'source_budget' and c.status = 'open'
   and c.source_id in (select id from public.sources where slug in ('truckee-chamber', 'alibi-truckee'));
do $$ begin
  if (select count(*) from public.sources
       where slug in ('truckee-chamber', 'alibi-truckee') and enabled and trust = 'auto' and not strict_auto
         and ingest_disposition = 'permitted' and terms_recheck_at > now()) <> 2
     or exists (select 1 from public.review_cards c join public.sources s on s.id = c.source_id
                 where s.slug in ('truckee-chamber', 'alibi-truckee') and c.kind = 'source_budget' and c.status = 'open')
     or (select p.prosrc from pg_proc p where p.oid = 'private.queue_budget()'::regprocedure) ~* 'update\s+public\.(sources|review_cards)'
  then
    raise exception 'queue_budget_alerts_state';
  end if;
end $$;
-- END migration copy

select pg_temp.t($$(select bool_and(enabled and trust = 'auto' and not strict_auto and next_due_at <= now()
    and etag is null and last_modified is null and content_hash is null) from public.sources
    where slug in ('truckee-chamber','alibi-truckee'))$$, 'AC-CG-06 Chamber and Alibi revived to auto with validators cleared');
select pg_temp.eq($$(select count(*) from public.review_cards c join public.sources s on s.id = c.source_id
    where s.slug in ('truckee-chamber','alibi-truckee') and c.kind = 'source_budget' and c.status = 'closed' and c.decision = 'budget_revived' and c.reason like '%#71%')$$, '2', 'AC-CG-06 their source_budget cards closed budget_revived');
select pg_temp.eq($$(select count(*) from public.review_cards c join public.sources s on s.id = c.source_id
    where s.slug = 'visit-lake-tahoe' and c.kind = 'source_budget' and c.status = 'open')$$, '1', 'AC-CG-06 visit-lake-tahoe alert stays open');
select pg_temp.t($$(select pg_temp.snap($q$(select * from public.sources where slug in ('visit-lake-tahoe','ttusd-te','ttusd-ths'))$q$) = s from untouched0)$$, 'AC-CG-06 VLT/TE/THS rows unchanged');

-- AC-CG-07 idempotent re-run of migration copy sections 2-4
create temp table cg07_src as select pg_temp.snap($q$public.sources$q$) s;
create temp table cg07_cards as select pg_temp.snap($q$public.review_cards$q$) s;
select ok((select s ~ '^[0-9a-f]{32}$' from cg07_src), 'AC-CG-07 sources snapshot hash');
select ok((select s ~ '^[0-9a-f]{32}$' from cg07_cards), 'AC-CG-07 review_cards snapshot hash');

-- BEGIN migration copy
update public.sources
   set trust = 'auto', strict_auto = false, next_due_at = now(), etag = null, last_modified = null, content_hash = null
 where slug in ('truckee-chamber', 'alibi-truckee')
   and (trust <> 'auto' or strict_auto);
update public.review_cards c
   set status = 'closed', decision = 'budget_revived', decided_at = now(),
       reason = 'Source revived by migration 20261201000200 (#71): the budget rule now only alerts.'
 where c.kind = 'source_budget' and c.status = 'open'
   and c.source_id in (select id from public.sources where slug in ('truckee-chamber', 'alibi-truckee'));
do $$ begin
  if (select count(*) from public.sources
       where slug in ('truckee-chamber', 'alibi-truckee') and enabled and trust = 'auto' and not strict_auto
         and ingest_disposition = 'permitted' and terms_recheck_at > now()) <> 2
     or exists (select 1 from public.review_cards c join public.sources s on s.id = c.source_id
                 where s.slug in ('truckee-chamber', 'alibi-truckee') and c.kind = 'source_budget' and c.status = 'open')
     or (select p.prosrc from pg_proc p where p.oid = 'private.queue_budget()'::regprocedure) ~* 'update\s+public\.(sources|review_cards)'
  then
    raise exception 'queue_budget_alerts_state';
  end if;
end $$;
-- END migration copy

select pg_temp.t($$(select pg_temp.snap('public.sources') = s from cg07_src)$$, 'AC-CG-07 re-run migration copy leaves sources unchanged');
select pg_temp.t($$(select pg_temp.snap('public.review_cards') = s from cg07_cards)$$, 'AC-CG-07 re-run leaves review_cards unchanged');

select * from finish();
rollback;