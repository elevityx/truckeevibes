-- Organizer-submitted event photos: public read only on detail surfaces (not list catalog).
-- Fails until 20261216000200_organizer_media_read.sql.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

create function pg_temp.ctx(p_ctx text) returns void language plpgsql as $$
begin
  if p_ctx = 'user' then
    perform set_config('role', 'authenticated', true);
  elsif p_ctx in ('anon', 'service_role') then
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

create function pg_temp.j(p_expr text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  execute 'select (' || p_expr || ')::jsonb' into r;
  return r;
exception when others then return jsonb_build_object('_err', sqlstate);
end $$;

-- -------------------------------------------------------------------------
-- Shape / ACL
-- -------------------------------------------------------------------------
select ok(to_regprocedure('public.public_event_media(uuid)') is not null, 'public_event_media exists');
select is(
  (select prosecdef::text || '|' || (proconfig = array['search_path=""'])::text || '|' || provolatile::text
     from pg_proc where oid = 'public.public_event_media(uuid)'::regprocedure),
  'true|true|s',
  'public_event_media is security definer, stable, empty search_path');
select ok(pg_temp.v('anon', $$has_function_privilege('anon', 'public.public_event_media(uuid)', 'EXECUTE')$$) = 'true', 'anon may execute public_event_media');
select ok(pg_temp.v('user', $$has_function_privilege('authenticated', 'public.public_event_media(uuid)', 'EXECUTE')$$) = 'true', 'authenticated may execute public_event_media');
select ok(pg_temp.v('anon', $$has_function_privilege('service_role', 'public.public_event_media(uuid)', 'EXECUTE')$$) = 'false', 'service_role cannot execute public_event_media');

-- -------------------------------------------------------------------------
-- Published community event + active media
-- -------------------------------------------------------------------------
select set_config('om.terms', (select submission_terms_version from private.submission_settings where id = true), true);

select set_config('om.sid', pg_temp.v('service_role', format($q$
  (public.svc_submission_create(jsonb_build_object(
    'client_request_id', 'a1600000-0000-4000-8000-000000000061'::uuid,
    'ip_key', encode(extensions.digest('61-media-read', 'sha256'), 'hex'),
    'kind', 'event',
    'title', 'Photo Read Fixture',
    'description', 'Synthetic event for public_event_media pgTAP coverage.',
    'venue_name', 'Test Lodge',
    'area', 'truckee',
    'organizer', 'Neighbors',
    'contact_email', 'media@example.invalid',
    'start_date', ((now() at time zone 'America/Los_Angeles')::date + 14)::text,
    'start_time', '18:00',
    'end_time', '20:00',
    'all_day', false,
    'weekly', false,
    'event_url', 'https://example.test/photo-fixture',
    'terms_version', %L
  )) ->> 'submission_id')$q$, current_setting('om.terms'))), true);

select set_config('om.approve', pg_temp.j(format($q$public.svc_submission_approve(%L::uuid, jsonb_build_object(
  'summary', 'Synthetic photo read fixture at the lodge.',
  'categories', array['community']::text[]
))$q$, current_setting('om.sid')))::text, true);

select is(current_setting('om.approve')::jsonb ->> 'ok', 'true', 'approve fixture event');
select set_config('om.eid', current_setting('om.approve')::jsonb -> 'event_ids' ->> 0, true);

select ok(current_setting('om.eid', true) is not null and current_setting('om.eid', true) <> '', 'fixture: published community event id');

insert into public.event_media (event_id, public_path, width, height, alt_text, status)
values (
  current_setting('om.eid')::uuid,
  'v1/a1600000-0000-4000-8000-000000000099.jpg',
  1200,
  800,
  'Potluck at the lodge',
  'active'
);

select is(pg_temp.j(format('public.public_event_media(%L::uuid)', current_setting('om.eid'))) ->> 'v', '1', 'envelope version 1');
select is(
  jsonb_array_length(pg_temp.j(format('public.public_event_media(%L::uuid)', current_setting('om.eid'))) -> 'items'),
  1,
  'one active item for published event');
select is(
  pg_temp.j(format('public.public_event_media(%L::uuid)', current_setting('om.eid'))) -> 'items' -> 0 ->> 'path',
  'v1/a1600000-0000-4000-8000-000000000099.jpg',
  'returns public_path');
select is(
  pg_temp.j(format('public.public_event_media(%L::uuid)', current_setting('om.eid'))) -> 'items' -> 0 ->> 'alt',
  'Potluck at the lodge',
  'returns alt_text as alt');

select ok(pg_temp.v('anon', format($q$(public.public_event_media(%L::uuid) -> 'items' -> 0 ->> 'path')$q$, current_setting('om.eid'))) =
  'v1/a1600000-0000-4000-8000-000000000099.jpg', 'anon call returns media');

-- -------------------------------------------------------------------------
-- Hide / takedown cascade detaches media from the public read
-- -------------------------------------------------------------------------
update public.events set status = 'hidden', status_by_admin = true where id = current_setting('om.eid')::uuid;

select is(
  jsonb_array_length(pg_temp.j(format('public.public_event_media(%L::uuid)', current_setting('om.eid'))) -> 'items'),
  0,
  'hidden event -> empty items');
select is(
  (select status from public.event_media where public_path = 'v1/a1600000-0000-4000-8000-000000000099.jpg'),
  'removed',
  'hide cascades event_media to removed');

select * from finish();
rollback;