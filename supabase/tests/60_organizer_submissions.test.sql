-- Organizer submissions (#organizer-intake). Written FIRST (TDD). Fails until 20261216000100_organizer_submissions.sql.
-- Synthetic checks only; no outbound URL fetch; no production secrets.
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

create function pg_temp.q(p_expr text) returns text language sql as $$ select pg_temp.v('postgres', p_expr) $$;

create function pg_temp.j(p_expr text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  execute 'select (' || p_expr || ')::jsonb' into r;
  return r;
exception when others then return jsonb_build_object('_err', sqlstate);
end $$;

create function pg_temp.ip_key() returns bytea language sql as $$
  select extensions.digest('60-test-ip', 'sha256')
$$;

-- Fixed ids for replay tests
select set_config('os.crid', 'a1600000-0000-4000-8000-000000000001', true);
select set_config('os.terms', (select submission_terms_version from private.submission_settings where id = true), true);

-- -------------------------------------------------------------------------
-- Shape / ACL
-- -------------------------------------------------------------------------
select ok(to_regprocedure('public.svc_submission_create(jsonb)') is not null, 'svc_submission_create exists');
select ok(to_regprocedure('public.svc_submission_finalize(uuid, text)') is not null, 'svc_submission_finalize exists');
select ok(to_regprocedure('public.svc_submission_approve(uuid, jsonb)') is not null, 'svc_submission_approve exists');
select ok(to_regprocedure('public.admin_submissions_list()') is not null, 'admin_submissions_list exists');

select ok(pg_temp.v('anon', $$public.svc_submission_create('{}'::jsonb)$$) like 'ERR:42501%', 'anon cannot svc_submission_create');
select ok(pg_temp.v('user', $$public.admin_submissions_list()$$) like 'ERR:42501%', 'non-admin cannot admin_submissions_list');

select ok((select relrowsecurity and relforcerowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relname = 'organizer_submissions'), 'organizer_submissions RLS forced');

-- -------------------------------------------------------------------------
-- Text-only create + notify outbox + replay (no double quota / outbox)
-- -------------------------------------------------------------------------
select set_config('os.r1', pg_temp.v('service_role', format($q$
  public.svc_submission_create(jsonb_build_object(
    'client_request_id', %L::uuid,
    'ip_key', encode(%L::bytea, 'hex'),
    'kind', 'calendar',
    'organizer', 'Test Org',
    'contact_email', 'intake@example.invalid',
    'calendar_url', 'https://example.test/cal',
    'calendar_permission', true,
    'terms_version', %L
  ))$q$, current_setting('os.crid'), pg_temp.ip_key(), current_setting('os.terms'))), true);

select is(current_setting('os.r1')::jsonb ->> 'ok', 'true', 'calendar create ok');
select is(current_setting('os.r1')::jsonb ->> 'status', 'pending', 'calendar create -> pending');

select set_config('os.sid', current_setting('os.r1')::jsonb ->> 'submission_id', true);

select is(pg_temp.q(format($q$ (select count(*)::text from private.submission_notify_outbox o where o.submission_id = %L::uuid) $q$,
  current_setting('os.sid'))), '1', 'one notify outbox row on pending');

select set_config('os.r2', pg_temp.v('service_role', format($q$
  public.svc_submission_create(jsonb_build_object(
    'client_request_id', %L::uuid,
    'ip_key', encode(%L::bytea, 'hex'),
    'kind', 'calendar',
    'organizer', 'Test Org',
    'contact_email', 'intake@example.invalid',
    'calendar_url', 'https://example.test/cal',
    'calendar_permission', true,
    'terms_version', %L
  ))$q$, current_setting('os.crid'), pg_temp.ip_key(), current_setting('os.terms'))), true);

select is(current_setting('os.r2')::jsonb ->> 'replay', 'true', 'client_request_id replay');
select is(pg_temp.q(format($q$ (select count(*)::text from private.submission_notify_outbox o where o.submission_id = %L::uuid) $q$,
  current_setting('os.sid'))), '1', 'replay does not duplicate outbox');

-- Staff detail is checked with a genuine signed-in local staff session.

-- Event create (text) + map_calendar independent of approve
-- -------------------------------------------------------------------------
select set_config('os.eid', pg_temp.v('service_role', format($q$
  (public.svc_submission_create(jsonb_build_object(
    'client_request_id', 'a1600000-0000-4000-8000-000000000002'::uuid,
    'ip_key', encode(%L::bytea, 'hex'),
    'kind', 'event',
    'title', 'Community Potluck Night',
    'description', 'Bring a dish to share with neighbors at the lodge.',
    'venue_name', 'Test Lodge',
    'area', 'truckee',
    'organizer', 'Neighbors',
    'contact_email', 'potluck@example.invalid',
    'start_date', ((now() at time zone 'America/Los_Angeles')::date + 14)::text,
    'start_time', '18:00',
    'end_time', '20:00',
    'all_day', false,
    'weekly', false,
    'event_url', 'https://example.test/potluck',
    'calendar_url', 'https://example.test/calendar', 'calendar_permission', true,
    'terms_version', %L
  )) ->> 'submission_id')$q$, pg_temp.ip_key(), current_setting('os.terms'))), true);

select ok(pg_temp.j(format('public.svc_submission_map_calendar(%L::uuid, %L, null)',
  current_setting('os.eid'), 'queued_terms_review')) ->> 'ok' = 'true', 'queue_calendar while still pending');
select is(pg_temp.q(format($q$select calendar_disposition from private.organizer_submissions where id = %L::uuid$q$,
  current_setting('os.eid'))), 'queued_terms_review', 'calendar_disposition set');

select ok(pg_temp.j(format($q$public.svc_submission_approve(%L::uuid, jsonb_build_object(
  'summary', 'Neighbors potluck at the lodge — bring a dish.',
  'categories', array['community']::text[]
))$q$, current_setting('os.eid'))) ->> 'ok' = 'true', 'approve event');

select is(pg_temp.q(format($q$select status::text from private.organizer_submissions where id = %L::uuid$q$,
  current_setting('os.eid'))), 'approved', 'submission approved');
select is(pg_temp.q(format($q$select calendar_disposition from private.organizer_submissions where id = %L::uuid$q$,
  current_setting('os.eid'))), 'queued_terms_review', 'calendar disposition survives approve');

select ok(pg_temp.j(format($q$public.svc_submission_approve(%L::uuid, '{"summary":"x"}'::jsonb)$q$,
  current_setting('os.eid'))) ->> 'code' = 'not_pending', 'second approve -> not_pending');

-- -------------------------------------------------------------------------
-- Weekly series: exclusion + extend idempotent + stop
-- -------------------------------------------------------------------------
select set_config('os.wid', pg_temp.v('service_role', format($q$
  (public.svc_submission_create(jsonb_build_object(
    'client_request_id', 'a1600000-0000-4000-8000-000000000003'::uuid,
    'ip_key', encode(%L::bytea, 'hex'),
    'kind', 'event',
    'title', 'Thursday Yoga',
    'description', 'Weekly community yoga in the park for all levels.',
    'venue_name', 'River Park',
    'area', 'truckee',
    'organizer', 'Yoga Circle',
    'contact_email', 'yoga@example.invalid',
    'start_date', ((now() at time zone 'America/Los_Angeles')::date + 7)::text,
    'start_time', '09:00',
    'end_time', '10:00',
    'all_day', false,
    'weekly', true,
    'weekdays', array[4],
    'until', null,
    'excluded_dates', array[(date_trunc('week',now() at time zone 'America/Los_Angeles')::date + 24)::text],
    'terms_version', %L
  )) ->> 'submission_id')$q$, pg_temp.ip_key(), current_setting('os.terms'))), true);

select ok(pg_temp.j(format($q$public.svc_submission_approve(%L::uuid, jsonb_build_object(
  'summary', 'Weekly yoga in River Park on Thursday mornings.',
  'categories', array['community']::text[]
))$q$, current_setting('os.wid'))) ->> 'ok' = 'true', 'approve weekly');

select set_config('os.n0', pg_temp.q(format($q$
  (select count(*)::text from public.events e join public.series s on s.id = e.series_id
    where s.submission_id = %L::uuid and e.status = 'published')$q$, current_setting('os.wid'))), true);

select ok((current_setting('os.n0'))::int > 0, 'weekly publishes at least one occurrence');

select ok(not exists (
  select 1 from public.events e join public.series s on s.id = e.series_id
   where s.submission_id = current_setting('os.wid')::uuid
     and e.start_day = (date_trunc('week',now() at time zone 'America/Los_Angeles')::date + 24)
), 'excluded holiday date absent');

select private.submission_extend_series();
select is(pg_temp.q(format($q$
  (select count(*)::text from public.events e join public.series s on s.id = e.series_id
    where s.submission_id = %L::uuid and e.status = 'published')$q$, current_setting('os.wid'))),
  current_setting('os.n0'), 'extend_series is idempotent when window unchanged');

select ok(pg_temp.j(format('public.svc_submission_stop_series(%L::uuid, false)', current_setting('os.wid'))) ->> 'ok' = 'true', 'stop_series');
select private.submission_extend_series();
select is(pg_temp.q(format($q$
  (select count(*)::text from public.events e join public.series s on s.id = e.series_id
    where s.submission_id = %L::uuid and e.status = 'published')$q$, current_setting('os.wid'))),
  current_setting('os.n0'), 'after stop, extend does not add rows');

-- -------------------------------------------------------------------------
-- Finalize token gate (uploading without bytes -> bad)
-- -------------------------------------------------------------------------
select set_config('os.up', pg_temp.v('service_role', format($q$
  public.svc_submission_create(jsonb_build_object(
    'client_request_id', 'a1600000-0000-4000-8000-000000000004'::uuid,
    'ip_key', encode(%L::bytea, 'hex'),
    'kind', 'event',
    'title', 'Photo Show',
    'description', 'Gallery night with uploaded flyers for the show.',
    'venue_name', 'Gallery',
    'organizer', 'Arts',
    'contact_email', 'art@example.invalid',
    'start_date', ((now() at time zone 'America/Los_Angeles')::date + 10)::text,
    'start_time', '19:00',
    'end_time', '21:00',
    'all_day', false,
    'weekly', false,
    'site_rights', true,
    'media', jsonb_build_array(jsonb_build_object('slot', 1, 'name', 'flyer.jpg', 'mime', 'image/jpeg', 'bytes', 1024)),
    'terms_version', %L
  ))$q$, extensions.digest('60-photo-test-ip', 'sha256'), current_setting('os.terms'))), true);

select is(current_setting('os.up')::jsonb ->> 'status', 'uploading', 'media create -> uploading');
select set_config('os.upid', current_setting('os.up')::jsonb ->> 'submission_id', true);
select set_config('os.tok', current_setting('os.up')::jsonb ->> 'finalize_token', true);

select is(pg_temp.j(format($q$public.svc_submission_finalize(%L::uuid, %L)$q$,
  current_setting('os.upid'), current_setting('os.tok'))) ->> 'code', 'media_incomplete', 'finalize without verify -> media_incomplete');
select is(pg_temp.j(format($q$public.svc_submission_finalize(%L::uuid, 'deadbeef')$q$, current_setting('os.upid'))) ->> 'code',
  'bad_token', 'finalize wrong token');

-- -------------------------------------------------------------------------
-- Staff retry is covered through the authenticated HTTP integration.

-- Abuse counter rollover persists bucket starts (not only counts)
-- -------------------------------------------------------------------------
delete from private.submission_abuse where ip_key = extensions.digest('60-abuse-roll', 'sha256');
insert into private.submission_abuse (ip_key, hour_start, hour_count, day_start, day_count)
values (extensions.digest('60-abuse-roll', 'sha256'), date_trunc('hour', now() - interval '2 hours'), 0,
        (now() at time zone 'America/Los_Angeles')::date - 1, 0);
select is(private.submission_abuse_bump(extensions.digest('60-abuse-roll', 'sha256')), 'ok', 'abuse bump after rollover');
select ok(pg_temp.q(format($q$
  (select (hour_start = date_trunc('hour', now()) and day_start = (now() at time zone 'America/Los_Angeles')::date)::text
     from private.submission_abuse where ip_key = %L::bytea)$q$, extensions.digest('60-abuse-roll', 'sha256'))) = 'true',
  'abuse bump writes hour_start and day_start');

-- Notify rate_limited honors retry_after seconds
-- -------------------------------------------------------------------------
select set_config('os.nwob', pg_temp.q(format($q$
  (select id::text from private.submission_notify_outbox where submission_id = %L::uuid)$q$, current_setting('os.sid'))), true);
update private.submission_notify_outbox set status = 'attempting', attempts = 1,
  worker_token = '00000000-0000-4000-8000-000000000099'::uuid, lease_until = now() + interval '2 minutes'
where id = current_setting('os.nwob')::uuid;
select public.svc_submission_notify_mark(current_setting('os.nwob')::uuid,
  '00000000-0000-4000-8000-000000000099'::uuid, 'rate_limited', 'http_429', 45);
select is(pg_temp.q(format($q$
  (select status || '|' || round(extract(epoch from next_attempt_at - now()))::text from private.submission_notify_outbox where id = %L::uuid)$q$,
  current_setting('os.nwob'))), 'queued|45', 'notify mark rate_limited uses retry_after');

-- Approve fails closed when opt-out / suppression flags are set
-- -------------------------------------------------------------------------
select set_config('os.fl', pg_temp.v('service_role', format($q$
  (public.svc_submission_create(jsonb_build_object(
    'client_request_id', 'a1600000-0000-4000-8000-000000000005'::uuid,
    'ip_key', encode(%L::bytea, 'hex'),
    'kind', 'event',
    'title', 'Flagged Show',
    'description', 'An event blocked until staff clears host flags on the row.',
    'venue_name', 'Hall',
    'organizer', 'Org',
    'contact_email', 'flags@example.invalid',
    'start_date', ((now() at time zone 'America/Los_Angeles')::date + 21)::text,
    'start_time', '19:00',
    'all_day', false,
    'terms_version', %L
  )) ->> 'submission_id')$q$, extensions.digest('60-flags-ip', 'sha256'), current_setting('os.terms'))), true);
update private.organizer_submissions set opt_out_match = true where id = current_setting('os.fl')::uuid;
select is(pg_temp.j(format($q$public.svc_submission_approve(%L::uuid, jsonb_build_object(
  'summary', 'Blocked until staff reviews the matched host flag on this row.',
  'categories', array['community']::text[]
))$q$, current_setting('os.fl'))) ->> 'code', 'flags_pending', 'approve refuses flagged submission');

select is(public.svc_submission_create(jsonb_build_object(
  'client_request_id', gen_random_uuid(), 'refresh_uploads', true)) ->> 'code', 'not_found',
  'upload recovery is limited to a previously created request');

select * from finish();
rollback;