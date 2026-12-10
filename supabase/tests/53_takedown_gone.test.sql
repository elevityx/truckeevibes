-- Takedown gone pages (#216). Amendment 12: private function, no grants; census counts unchanged.
-- pgTAP behaviour cases call private.list_gone_pages(); fails until 20261209000300_takedown_gone.sql lands.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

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
create function pg_temp.eq(p_expr text, p_expected text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), p_expected, p_desc) $$;

-- helpers from 51 (minimal fixture path)
create function pg_temp.d(p_n int) returns date language sql as $$ select (now() at time zone 'America/Los_Angeles')::date + p_n $$;
create function pg_temp.at(p_n int, p_hhmm text) returns timestamptz language sql as $$
  select (pg_temp.d(p_n) + p_hhmm::time) at time zone 'America/Los_Angeles' $$;
create function pg_temp.iso(p_n int, p_hhmm text, p_plus int default 0) returns text language sql as $$
  select to_char((pg_temp.at(p_n, p_hhmm) + make_interval(mins => p_plus)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') $$;
create temp table ids (k text primary key, id uuid);
create function pg_temp.id(p text) returns uuid language sql as $$ select id from pg_temp.ids where k = p $$;
create function pg_temp.item(p_key text, p_title text, p_start text, p_end text, p_venue text, p_address text,
                             p_lat double precision default null, p_lng double precision default null) returns jsonb
language sql as $$
  select jsonb_build_array(jsonb_build_object('external_key', p_key, 'facts', jsonb_build_object(
    'address', p_address, 'age', 'unknown', 'all_day', false, 'cancelled', false, 'categories', '[]'::jsonb, 'end_date', null,
    'ends_at', p_end, 'lat', p_lat, 'lng', p_lng, 'price_kind', 'unknown', 'price_max', null, 'price_min', null, 'start_date', null,
    'starts_at', p_start, 'ticket_url', null, 'time_known', true, 'title', p_title, 'town', null,
    'url', 'https://example.org/' || md5(p_key), 'venue_name', p_venue)))
$$;
create function pg_temp.apply(p_slug text, p_items jsonb) returns void language plpgsql as $$
declare src public.sources;
begin
  select * into src from public.sources where slug = p_slug;
  perform private.apply_items(src, gen_random_uuid(), 'test', p_items);
  update public.source_events set missing_runs = 0 where source_id = src.id and source_status = 'live';
  perform private.cluster_and_publish(500);
end $$;
create function pg_temp.putx_on(p_src text, p_name text, p_title text, p_day int) returns uuid language plpgsql as $$
declare v jsonb := pg_temp.vi(1); it jsonb; v_id uuid;
begin
  it := pg_temp.item(p_name || '#', p_title, pg_temp.iso(p_day, '19:00'), pg_temp.iso(p_day, '19:00', 120), v ->> 'name', v ->> 'addr',
                     (v ->> 'lat')::double precision, (v ->> 'lng')::double precision);
  perform pg_temp.apply(p_src, it);
  v_id := pg_temp.ev(p_src, p_name || '#');
  insert into pg_temp.ids values (p_name, v_id) on conflict (k) do update set id = excluded.id;
  return v_id;
end $$;
create function pg_temp.ev(p_slug text, p_key text) returns uuid language sql as $$
  select se.cluster_id from public.source_events se join public.sources s on s.id = se.source_id where s.slug = p_slug and se.external_key = p_key
$$;
create function pg_temp.vi(p_i int) returns jsonb language sql as $$
  select jsonb_build_object('name', 'Td53 Venue', 'addr', '10069 Bridge St, Truckee, CA 96161', 'lat', 39.3291704, 'lng', -120.1843897) $$;
create function pg_temp.mksrc(p_slug text) returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, trust, enabled, cadence,
      ingest_disposition, allowed_methods, terms_url, terms_hash, terms_reviewed_by, terms_reviewed_at, terms_recheck_at)
    values (p_slug, 'Td53 Source', 'https://www.td53.example.test/', array['td53.example.test'], 'ics', 'organizer', 'auto', true, '24h',
            'permitted', array['feed'], 'https://example.test/terms', repeat('a', 64), 'test', now(), now() + interval '30 days')
    returning id into v_id;
  insert into pg_temp.ids values ('src:' || p_slug, v_id);
  return v_id;
end $$;
create function pg_temp.putx(p_name text, p_title text, p_day int) returns uuid language plpgsql as $$
declare v jsonb := pg_temp.vi(1); it jsonb; v_id uuid;
begin
  it := pg_temp.item(p_name || '#', p_title, pg_temp.iso(p_day, '19:00'), pg_temp.iso(p_day, '19:00', 120), v ->> 'name', v ->> 'addr',
                     (v ->> 'lat')::double precision, (v ->> 'lng')::double precision);
  perform pg_temp.apply('td-53-gone', it);
  v_id := pg_temp.ev('td-53-gone', p_name || '#');
  insert into pg_temp.ids values (p_name, v_id) on conflict (k) do update set id = excluded.id;
  return v_id;
end $$;
create function pg_temp.mk(p_n int) returns text language sql as $$
  select 'm-20261207T' || lpad(p_n::text, 9, '0') || 'Z-' || lpad(to_hex((p_n % 256)::int), 16, '0') $$;
create function pg_temp.pl(p_n int) returns jsonb language sql as $$
  select jsonb_build_object('msg_key', pg_temp.mk(p_n), 'received_at', to_char((now() - interval '1 hour') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'envelope_from', 's' || p_n || '@example.org', 'header_from', 's' || p_n || '@example.org', 'from_domain', 'example.org',
    'message_id', '<gone' || p_n || '@example.org>', 'subject', 'remove', 'body_text', 'remove', 'has_attachments', false, 'truncated', false,
    'legal', false, 'links', '[]'::jsonb) $$;
create function pg_temp.rid(p_n int) returns bigint language plpgsql as $$
declare r bigint;
begin select id into r from private.takedown_requests where msg_key = pg_temp.mk(p_n); return r;
exception when others then return null; end $$;
create function pg_temp.ing(p_n int) returns void language sql as $$
  select pg_temp.v('postgres', format('private.takedown_ingest(%L::jsonb)', pg_temp.pl(p_n)::text)) $$;
create function pg_temp.slug(p_name text) returns text language sql as $$ select e.slug from public.events e where e.id = pg_temp.id(p_name) $$;
create function pg_temp.gone_slugs() returns text language sql as $$
  select coalesce(string_agg(elem, ',' order by elem), '')
    from jsonb_array_elements_text(private.list_gone_pages() -> 'slugs') elem $$;
create function pg_temp.has_gone(p_slug text) returns boolean language sql as $$
  select (private.list_gone_pages() -> 'slugs') @> to_jsonb(p_slug::text) $$;
create function pg_temp.in_pages(p_slug text) returns boolean language sql as $$
  select exists (select 1 from jsonb_array_elements(public.list_event_pages() -> 'pages') p where p ->> 'slug' = p_slug) $$;
create function pg_temp.domerge() returns void language plpgsql as $$
declare v uuid;
begin
  v := private.merge_events(pg_temp.id('surv'), pg_temp.id('loser'), 'rule:dedupe_guard', 't53 merge');
  insert into pg_temp.ids values ('root', v) on conflict (k) do update set id = excluded.id;
end $$;
create function pg_temp.merged_loser_slug() returns text language sql as $$
  select e.slug from public.events e where e.id in (pg_temp.id('surv'), pg_temp.id('loser')) and e.merged_into is not null limit 1 $$;

select ok(to_regprocedure('public.list_gone_pages()') is null, '#216 A12 public.list_gone_pages() is dropped');
select ok(to_regprocedure('private.list_gone_pages()') is not null, '#216 A12 private.list_gone_pages() exists');
select pg_temp.eq($$has_function_privilege('anon', 'private.list_gone_pages()', 'EXECUTE')$$, 'false', '#216 A12 anon cannot execute private.list_gone_pages()');
select pg_temp.eq($$has_function_privilege('authenticated', 'private.list_gone_pages()', 'EXECUTE')$$, 'false', '#216 A12 authenticated cannot execute private.list_gone_pages()');
select pg_temp.eq($$has_function_privilege('service_role', 'private.list_gone_pages()', 'EXECUTE')$$, 'false', '#216 A12 service_role cannot execute private.list_gone_pages()');
select pg_temp.eq($$has_function_privilege('public', 'private.list_gone_pages()', 'EXECUTE')$$, 'false', '#216 A12 PUBLIC cannot execute private.list_gone_pages()');
select ok(not exists (select 1 from pg_proc p, lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   where p.oid = 'private.list_gone_pages()'::regprocedure and a.grantee = 0), '#216 A12 aclexplode has no PUBLIC grantee');
select pg_temp.eq($$(select prosecdef::text || '|' || (proconfig = array['search_path=""'])::text from pg_proc where oid = 'private.list_gone_pages()'::regprocedure)$$, 'false|true',
  '#216 A12 private.list_gone_pages() is not security definer, search_path=""');

select pg_temp.mksrc('td-53-gone');

-- merged loser excluded (run before other hides so fixture state stays local)
select pg_temp.putx('surv', 'Merge Survivor Show', 45);
select pg_temp.putx('loser', 'Merge Loser Show', 45);
-- merge_events picks survivor by export/created_at; takedown_hide follows merged_into, so hide the returned root id.
select is(pg_temp.x('postgres', 'select pg_temp.domerge()'), 'OK', 'fixture: loser merged into survivor');
select pg_temp.ing(9004);
select is(pg_temp.v('postgres', format('private.takedown_hide(%s, array[%L::uuid], ''owner'')', pg_temp.rid(9004), pg_temp.id('root'))) like '%"result": "ok"%', true, 'fixture: hide merge root');
select is(pg_temp.has_gone(pg_temp.slug('root')), true, '#216 survivor slug is listed');
select is(pg_temp.has_gone(pg_temp.merged_loser_slug()), true, '#216 merged loser of takedown-hidden survivor is listed');
select pg_temp.putx('pub_surv', 'Published Merge Survivor', 46);
select pg_temp.putx('pub_loser', 'Published Merge Loser', 46);
select is(pg_temp.x('postgres', format('select private.merge_events(%L::uuid, %L::uuid, ''rule:dedupe_guard'', ''t53 pub merge'')', pg_temp.id('pub_surv'), pg_temp.id('pub_loser'))), 'OK', 'fixture: loser merged into published survivor');
select is(pg_temp.has_gone(pg_temp.slug('pub_loser')), false, '#216 merged loser of a still-published survivor is excluded');

select pg_temp.putx('sup_surv', 'Suppressed Survivor Show', 47);
select pg_temp.putx('sup_loser', 'Suppressed Loser Show', 47);
select is(pg_temp.x('postgres', format('select private.merge_events(%L::uuid, %L::uuid, ''rule:dedupe_guard'', ''t53 sup merge'')', pg_temp.id('sup_surv'), pg_temp.id('sup_loser'))), 'OK', 'fixture: suppressed loser merged into survivor');
select is(pg_temp.x('postgres', format($e$insert into public.suppressions (kind, value, reason) values ('event', %L, 'r') on conflict do nothing$e$, pg_temp.id('sup_loser'))), 'OK', 'fixture: event suppression on merged loser');
insert into pg_temp.ids values ('sup_root', (select e.id from public.events e where e.id in (pg_temp.id('sup_surv'), pg_temp.id('sup_loser')) and e.merged_into is null limit 1))
  on conflict (k) do update set id = excluded.id;
select pg_temp.ing(9010);
select is(pg_temp.v('postgres', format('private.takedown_hide(%s, array[%L::uuid], ''owner'')', pg_temp.rid(9010), pg_temp.id('sup_root'))) like '%"result": "ok"%', true,
  'fixture: hide suppressed merge root');
select is(pg_temp.has_gone(pg_temp.slug('sup_loser')), true, '#216 A11 merged loser with event suppression is still listed');

select pg_temp.putx('out_win', 'Outside Page Window Show', -60);
select pg_temp.ing(9011);
select is(pg_temp.v('postgres', format('private.takedown_hide(%s, array[%L::uuid], ''owner'')', pg_temp.rid(9011), pg_temp.id('out_win'))) like '%"result": "ok"%', true,
  'fixture: hide event outside list_event_pages window');
select is(pg_temp.has_gone(pg_temp.slug('out_win')), false, '#216 A11 event outside page window is not listed');

select pg_temp.putx('gone_ok', 'Gone Listed Marmot', 40);
select pg_temp.ing(1);
select is(pg_temp.v('postgres', format('private.takedown_hide(%s, array[%L::uuid], ''owner'')', pg_temp.rid(1), pg_temp.id('gone_ok'))) like '%"result": "ok"%', true,
  '#216 takedown_hide -> slug listed');
select is(pg_temp.has_gone(pg_temp.slug('gone_ok')), true, '#216 the hidden slug is in list_gone_pages()');

select pg_temp.putx('stale_hide', 'Stale Takedown Hide', 38);
update public.events set status = 'hidden', reject_reason = 'takedown' where id = pg_temp.id('stale_hide');
insert into public.event_changes (event_id, field, old_value, new_value, decided_by, at)
  values (pg_temp.id('stale_hide'), 'status', '"published"', '"hidden"', 'rule:takedown_hide', now() - interval '31 days');
select is(pg_temp.has_gone(pg_temp.slug('stale_hide')), false, '#216 takedown hide older than 30 days is not listed');

select pg_temp.putx('td_admin', 'Takedown Then Admin', 37);
select pg_temp.ing(9008);
select is(pg_temp.v('postgres', format('private.takedown_hide(%s, array[%L::uuid], ''owner'')', pg_temp.rid(9008), pg_temp.id('td_admin'))) like '%"result": "ok"%', true, 'fixture: takedown hide before admin');
insert into public.event_changes (event_id, field, old_value, new_value, decided_by) values (pg_temp.id('td_admin'), 'status', '"hidden"', '"hidden"', 'admin:e1500000-0000-4000-a000-000000000001');
select is(pg_temp.has_gone(pg_temp.slug('td_admin')), false, '#216 admin status change after takedown hide is not listed');

select pg_temp.putx('gone_undo', 'Gone Undo Parade', 41);
select pg_temp.ing(2);
select is(pg_temp.v('postgres', format('private.takedown_hide(%s, array[%L::uuid], ''owner'')', pg_temp.rid(2), pg_temp.id('gone_undo'))) like '%"result": "ok"%', true, 'fixture: second hide');
select is(pg_temp.has_gone(pg_temp.slug('gone_undo')), true, 'fixture: listed before undo');
select is(pg_temp.v('postgres', format('private.takedown_undo(%s, ''owner'')', pg_temp.rid(2))) like '%"reverted": 1%', true, '#216 undo removes from gone');
select is(pg_temp.has_gone(pg_temp.slug('gone_undo')), false, '#216 after takedown_undo the slug is not listed');
select is(pg_temp.in_pages(pg_temp.slug('gone_undo')), true, '#216 list_event_pages includes the slug again after undo');
select is(pg_temp.v('postgres', format('private.takedown_hide(%s, array[%L::uuid], ''owner'')', pg_temp.rid(2), pg_temp.id('gone_undo'))) like '%"result": "ok"%', true, 'fixture: re-hide after undo');
select is(pg_temp.has_gone(pg_temp.slug('gone_undo')), true, '#216 re-hide after undo lists the slug again');

select pg_temp.putx('admin_h', 'Admin Hidden Fox', 42);
update public.events set status = 'hidden', status_by_admin = true, reject_reason = 'admin' where id = pg_temp.id('admin_h');
insert into public.event_changes (event_id, field, old_value, new_value, decided_by) values (pg_temp.id('admin_h'), 'status', '"published"', '"hidden"', 'admin:e1500000-0000-4000-a000-000000000001');
select is(pg_temp.has_gone(pg_temp.slug('admin_h')), false, '#216 admin-hidden event is not listed');

select pg_temp.putx('auto_h', 'Autopilot Dup Jazz', 43);
update public.events set status = 'hidden', status_by_admin = true, reject_reason = 'autopilot_dup' where id = pg_temp.id('auto_h');
insert into public.event_changes (event_id, field, old_value, new_value, decided_by) values (pg_temp.id('auto_h'), 'status', '"published"', '"hidden"', 'rule:autopilot_dup');
select is(pg_temp.has_gone(pg_temp.slug('auto_h')), false, '#216 autopilot_dup-hidden event is not listed');

insert into pg_temp.ids values ('never_pub', 'a1000000-0000-4000-8000-000000000099'::uuid);
insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, ends_at, all_day, time_known, start_day, status,
    published_at, status_by_admin, price_kind, age, origin)
  select pg_temp.id('never_pub'), (select id from public.regions limit 1), 'never-pub-gala-aa0998', 'Never Published Gala', 'never published gala',
    'Details on the organizer''s site.', pg_temp.at(44, '19:00'), pg_temp.at(44, '19:00') + interval '2 hours', false, true, pg_temp.d(44), 'hidden', null, true, 'unknown', 'unknown', 'ingest';
insert into public.event_changes (event_id, field, old_value, new_value, decided_by) values (pg_temp.id('never_pub'), 'status', '"pending"', '"hidden"', 'rule:takedown_hide');
select is(pg_temp.has_gone('never-pub-gala-aa0998'), false, '#216 never-published hidden event is not listed');

select pg_temp.mksrc('td-53-stop');
select pg_temp.putx_on('td-53-stop', 'stop_ev', 'Stop Source Show', 36);
select pg_temp.ing(9006);
select is(pg_temp.v('postgres', format('private.takedown_stop_source(%s, %L::uuid, ''owner'')', pg_temp.rid(9006), pg_temp.id('src:td-53-stop'))) like '%"result": "ok"%', true,
  '#216 takedown_stop_source -> slug listed');
select is(pg_temp.has_gone(pg_temp.slug('stop_ev')), true, '#216 rule:takedown_stop hide is listed');

select is(pg_temp.v('postgres', format('private.takedown_undo(%s, ''owner'')', pg_temp.rid(9004))) like '%"reverted": 1%', true, 'fixture: undo merge survivor hide');
select is(pg_temp.has_gone(pg_temp.merged_loser_slug()), false, '#216 merged loser not listed after survivor undo');

select is(pg_temp.v('postgres', $$private.list_gone_pages() ->> 'total'$$), '5', '#216 postgres envelope total (gone_ok, gone_undo, stop_ev, sup_root+sup_loser; merge undone)');
select is(pg_temp.v('postgres', $$(jsonb_array_length(private.list_gone_pages() -> 'slugs'))::text$$), '5', '#216 postgres slugs length equals min(total, 400)');
select is(pg_temp.v('postgres', $$(private.list_gone_pages() ->> 'capped')$$), 'false', '#216 postgres capped false when total <= 400');

-- re-run: whole migration body (Learnings: paste entire migration)
create temp table _tg_mig as select $mig$
-- Takedown #216: private.list_gone_pages() for staff-only gone list (Amendment 12; build reads TV_GONE_PAGES).
-- Idempotent: drop public RPC if present, create private function + cumulative grant block from 20261209000200 (no list_gone_pages grant).

drop function if exists public.list_gone_pages();

create or replace function private.list_gone_pages()
returns jsonb
language sql stable set search_path = '' as $$
  with recursive latest_status as (
    select distinct on (c.event_id) c.event_id, c.decided_by, c.at
      from public.event_changes c
     where c.field = 'status'
     order by c.event_id, c.at desc, c.id desc
  ),
  gone_roots as (
    select e.id, e.slug, ls.at as takedown_at
      from public.events e
      join latest_status ls on ls.event_id = e.id
     where e.merged_into is null
       and e.status = 'hidden'
       and e.published_at is not null
       and e.slug ~ '^[a-z0-9-]{3,60}-[a-z0-9]{6}$'
       and ls.decided_by in ('rule:takedown_hide', 'rule:takedown_stop')
       and ls.at >= now() - interval '30 days'
       and e.starts_at < now() + interval '120 days'
       and coalesce(e.ends_at, e.starts_at + interval '3 hours') > now() - interval '30 days'
  ),
  rd0 as (
    select l.id as loser_id, l.slug as loser_slug, l.merged_into
      from public.events l
     where l.merged_into is not null and l.published_at is not null
       and l.slug ~ '^[a-z0-9-]{3,60}-[a-z0-9]{6}$'
       and exists (select 1 from public.event_changes c1 join public.event_changes c2
                     on c2.event_id = c1.event_id and c2.at = c1.at and c2.decided_by = c1.decided_by
                    where c1.event_id = l.id and c1.field = 'status' and c1.new_value = '"hidden"'::jsonb
                      and c1.old_value in ('"published"'::jsonb, '"cancelled"'::jsonb)
                      and c2.field = 'merged_into' and c2.new_value = to_jsonb(l.merged_into))),
  chain as (
    select r.loser_id, r.loser_slug, r.merged_into as cur, 1 as depth, array[r.loser_id, r.merged_into] as seen
      from rd0 r
    union all
    select c.loser_id, c.loser_slug, e.merged_into, c.depth + 1, c.seen || e.merged_into
      from chain c join public.events e on e.id = c.cur
     where e.merged_into is not null and c.depth < 10 and e.merged_into <> all (c.seen)
  ),
  gone_losers as (
    select distinct c.loser_slug as slug, g.takedown_at
      from chain c
      join gone_roots g on g.id = c.cur
  ),
  all_gone as (
    select slug, takedown_at from gone_roots
    union
    select slug, takedown_at from gone_losers
  ),
  totals as (
    select count(*)::int as total from all_gone
  )
  select jsonb_build_object(
    'total', (select total from totals),
    'capped', (select total from totals) > 400,
    'slugs', coalesce((
      select jsonb_agg(p.slug order by p.takedown_at desc, p.slug)
        from (select slug, takedown_at from all_gone order by takedown_at desc, slug limit 400) p
    ), '[]'::jsonb)
  )
$$;

revoke all on function private.list_gone_pages() from public, anon, authenticated, service_role;

revoke all on all tables    in schema public, private from service_role;
revoke all on all sequences in schema public, private from service_role;
revoke execute on all functions in schema public  from public, anon, authenticated, service_role;
revoke execute on all functions in schema private from public, anon, authenticated, service_role;

grant execute on function public.list_sources_public() to anon, authenticated;
grant execute on function public.list_events(integer) to anon, authenticated;
grant execute on function public.admin_whoami() to authenticated;
grant execute on function public.admin_list_sources() to authenticated;
grant execute on function public.admin_set_source_enabled(text, boolean) to authenticated;
grant execute on function public.admin_set_source_trust(text, text) to authenticated;
grant execute on function public.admin_merge_events(uuid, uuid) to authenticated;
grant execute on function public.admin_queue(text, integer) to authenticated;
grant execute on function public.admin_card_open(uuid) to authenticated;
grant execute on function public.admin_decide_card(uuid, text, text, integer) to authenticated;
grant execute on function public.admin_update_event(uuid, jsonb) to authenticated;
grant execute on function public.admin_set_event_status(uuid, text, text) to authenticated;
grant execute on function public.admin_unlock_field(uuid, text) to authenticated;
grant execute on function public.admin_source_health() to authenticated;
grant execute on function public.admin_add_suppression(text, text, text) to authenticated;
grant execute on function public.admin_log_activity(text, integer) to authenticated;
grant execute on function public.svc_ingest_nonce(text) to service_role;
grant execute on function public.svc_issue_run_grants() to service_role;
grant execute on function public.svc_ingest_batch(text, jsonb, jsonb) to service_role;
grant execute on function public.svc_set_venue_geocode(uuid, double precision, double precision, text) to service_role;
grant execute on function public.svc_cluster_and_publish(integer) to service_role;
grant execute on function public.svc_weekly_report() to service_role;
grant execute on function public.admin_owner_minutes_7d() to authenticated;
grant execute on function public.list_event_pages() to anon, authenticated;
grant execute on function public.api_events_v1(text, text, integer, date, date, text[], text[], integer, text) to anon, authenticated;
grant execute on function public.svc_manual_grant(text) to service_role;
grant execute on function public.admin_set_force_due(text, boolean) to authenticated;
grant execute on function public.admin_set_read_request(text, boolean) to authenticated;
grant execute on function public.admin_jobs(integer) to authenticated;
grant execute on function public.svc_manual_grant_requested(text) to service_role;
grant execute on function public.svc_autopilot_claim(bigint) to service_role;
grant execute on function public.svc_autopilot_mark(bigint, text, text) to service_role;
grant execute on function public.svc_autopilot_state() to service_role;
grant execute on function public.public_nl_enroll_open() to anon, authenticated;
grant execute on function public.public_nl_next_sends() to anon, authenticated;
grant execute on function public.admin_nl_stats() to authenticated;
grant execute on function public.svc_nl_subscribe(text, jsonb, text, bytea, bytea) to service_role;
grant execute on function public.svc_nl_outbox_fill(uuid, text) to service_role;
grant execute on function public.svc_nl_challenge_peek(bytea) to service_role;
grant execute on function public.svc_nl_confirm(bytea) to service_role;
grant execute on function public.svc_nl_get_prefs(uuid, integer, timestamptz) to service_role;
grant execute on function public.svc_nl_peek_unsub(uuid, integer) to service_role;
grant execute on function public.svc_nl_set_prefs(uuid, integer, timestamptz, jsonb) to service_role;
grant execute on function public.svc_nl_pause(uuid, integer, timestamptz, integer) to service_role;
grant execute on function public.svc_nl_unsubscribe(uuid, integer, timestamptz, boolean) to service_role;
grant execute on function public.svc_nl_undo(uuid, integer, uuid) to service_role;
grant execute on function public.svc_nl_delete(uuid, integer, timestamptz) to service_role;
grant execute on function public.svc_nl_fresh_link(uuid, integer, bytea) to service_role;
grant execute on function public.svc_nl_suppress(bytea, text) to service_role;
grant execute on function public.svc_nl_worker_begin(uuid) to service_role;
grant execute on function public.svc_nl_outbox_claim(uuid, integer) to service_role;
grant execute on function public.svc_nl_release(uuid) to service_role;
grant execute on function public.svc_nl_prepare(text, uuid) to service_role;
grant execute on function public.svc_nl_mark(text, uuid, text, text, text, integer) to service_role;
grant execute on function public.svc_nl_provider_event(text, text, text, bytea[], text, text) to service_role;
grant execute on function public.svc_nl_budget_reserve(text, text) to service_role;
grant execute on function public.svc_nl_wake_due() to service_role;
grant execute on function public.svc_nl_issue_due() to service_role;
grant execute on function public.svc_nl_materialize(uuid, text) to service_role;
grant execute on function public.svc_nl_issue_claim(uuid, uuid, integer) to service_role;
grant execute on function public.svc_nl_store_payload(text, uuid, text, bytea) to service_role;
grant execute on function public.svc_nl_issue_skip(uuid, text) to service_role;
grant execute on function public.svc_nl_issue_finalize(uuid) to service_role;
grant execute on function public.admin_unmerge_event(uuid) to authenticated;
grant execute on function public.admin_forget_not_duplicate(uuid, uuid) to authenticated;
grant execute on function public.svc_takedown_ack_claim(bigint) to service_role;
grant execute on function public.svc_takedown_ack_mark(bigint, text, text) to service_role;
grant execute on function public.svc_takedown_ack_event(text, text, uuid, text) to service_role;
grant execute on function public.list_regular_nights() to anon, authenticated;
$mig$::text as body;
select ok(position('RERUN-BODY' in (select body from _tg_mig)) = 0, '#216 whole migration body pasted (placeholder gone)');
create temp table _tg_snap as select pg_temp.gone_slugs() as slugs;
select is(case when position('RERUN-BODY' in (select body from _tg_mig)) = 0 then pg_temp.x('postgres', (select body from _tg_mig)) else 'placeholder not replaced' end,
  'OK', '#216 migration re-runs without error');
select is((select slugs from _tg_snap), pg_temp.gone_slugs(), '#216 re-run leaves gone slugs unchanged');
-- The later calendar migration intentionally replaces this definition. Compare
-- the archived version across two complete replay attempts.
create temp table _tg_original_def as
  select pg_get_functiondef('private.list_gone_pages()'::regprocedure) as def;
select is(pg_temp.x('postgres', (select body from _tg_mig)), 'OK', '#216 second full historical replay succeeds');
select is(pg_get_functiondef('private.list_gone_pages()'::regprocedure), (select def from _tg_original_def),
  '#216 archived list_gone_pages() definition is byte-identical across replays');
select pg_temp.eq($$has_function_privilege('anon', 'private.list_gone_pages()', 'EXECUTE')$$, 'false', '#216 A13 re-run anon cannot execute private.list_gone_pages()');
select pg_temp.eq($$has_function_privilege('authenticated', 'private.list_gone_pages()', 'EXECUTE')$$, 'false', '#216 A13 re-run authenticated cannot execute private.list_gone_pages()');
select pg_temp.eq($$has_function_privilege('service_role', 'private.list_gone_pages()', 'EXECUTE')$$, 'false', '#216 A13 re-run service_role cannot execute private.list_gone_pages()');
select pg_temp.eq($$has_function_privilege('public', 'private.list_gone_pages()', 'EXECUTE')$$, 'false', '#216 A13 re-run PUBLIC cannot execute private.list_gone_pages()');
select ok(not exists (select 1 from pg_proc p, lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   where p.oid = 'private.list_gone_pages()'::regprocedure and a.grantee = 0), '#216 A13 re-run aclexplode has no PUBLIC grantee');
select ok(to_regprocedure('public.list_gone_pages()') is null, '#216 A13 re-run public.list_gone_pages() stays dropped');

select * from finish();
rollback;
