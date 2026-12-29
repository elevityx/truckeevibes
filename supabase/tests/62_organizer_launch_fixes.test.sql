-- Organizer submissions, launch review fixes (F3, F4, F6, F7, F14, F15) and the staff-only deletion of one person's contact details.
-- Synthetic *@example.test only. The file rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'America/Los_Angeles')::date $$;
-- One synthetic entry; each call uses its own network key so the per-address limits never interfere.
create sequence pg_temp.n;
create function pg_temp.mk(p_extra jsonb) returns jsonb language sql as $$
  select public.svc_submission_create(jsonb_strip_nulls(jsonb_build_object(
    'client_request_id', gen_random_uuid(), 'ip_key', encode(extensions.digest('62-' || nextval('pg_temp.n'), 'sha256'), 'hex'),
    'kind', 'event', 'title', 'TEST entry', 'description', 'Synthetic entry for the launch tests.', 'venue_name', 'TEST Hall',
    'area', 'truckee', 'organizer', 'TEST Org', 'contact_email', 'person@example.test',
    'start_date', (pg_temp.today() + 7)::text, 'start_time', '19:00', 'end_time', '21:00',
    'terms_version', (select submission_terms_version from private.submission_settings)) || p_extra)) $$;
create function pg_temp.weekly(p_title text, p_extra jsonb default '{}') returns uuid language plpgsql as $$
declare v uuid;
begin
  v := (pg_temp.mk(jsonb_build_object('title', p_title, 'weekly', true,
         'weekdays', jsonb_build_array(extract(dow from pg_temp.today() + 7)::int)) || p_extra) ->> 'submission_id')::uuid;
  perform public.svc_submission_approve(v, '{"summary":"Synthetic weekly series for the launch tests."}');
  return v;
end $$;
create function pg_temp.live(p_sub uuid) returns int language sql as $$
  select count(*)::int from public.events e join public.series s on s.id = e.series_id
   where s.submission_id = p_sub and e.status = 'published' $$;
create function pg_temp.clock(p_days int) returns void language plpgsql as $$
begin
  execute format($f$create or replace function private.submission_now() returns timestamptz language sql stable security definer
    set search_path = '' as 'select now() + interval ''%s days'''$f$, p_days);
end $$;

-- F6 / F15: what the server refuses, and what it no longer refuses without a reason
select is(pg_temp.mk('{}') ->> 'ok', 'true', 'control: a plain entry is accepted');
select is(pg_temp.mk(jsonb_build_object('start_date', (pg_temp.today() - 1)::text)) ->> 'code', 'past_date', 'F15 yesterday is refused by name');
select is(pg_temp.mk(jsonb_build_object('start_date', pg_temp.today()::text)) ->> 'ok', 'true', 'F15 today is accepted');
select is(pg_temp.mk(jsonb_build_object('title', E'TEST line\nContact: forged@example.test')) ->> 'code', 'invalid_input', 'F15 line break in a title');
select is(pg_temp.mk(jsonb_build_object('title', 'TEST' || chr(8232) || 'line')) ->> 'code', 'invalid_input', 'F15 Unicode line separator in a title');
select is(pg_temp.mk(jsonb_build_object('venue_name', E'Hall\r\nX')) ->> 'code', 'invalid_input', 'F15 line break in a venue');
select is(pg_temp.mk(jsonb_build_object('organizer', E'Org\nX')) ->> 'code', 'invalid_input', 'F15 line break in an organizer');
select is(pg_temp.mk(jsonb_build_object('description', E'Two lines\nare fine here.')) ->> 'ok', 'true', 'a description may have line breaks');
create temp table cal as select (pg_temp.mk(jsonb_build_object('kind', 'calendar', 'title', null, 'description', 'RSS', 'organizer', 'XC',
  'calendar_url', 'https://example.test/c', 'calendar_permission', true)) ->> 'submission_id')::uuid id;
select ok((select id from cal) is not null, 'F6 a calendar with a two-letter organizer and a short note is accepted');
select is(public.svc_submission_notify_payload((select id from cal)) ->> 'title', 'XC', 'F6 the staff mail names a calendar by its organizer');
select is(pg_temp.mk(jsonb_build_object('kind', 'calendar', 'organizer', repeat('x', 90), 'calendar_url', 'https://example.test/c',
  'calendar_permission', true)) ->> 'ok', 'true', 'F6 a calendar with a 90-letter organizer is accepted');
select is(pg_temp.mk('{"description":"short"}') ->> 'code', 'invalid_input', 'an event description still needs 10 characters');

-- F7: the network fingerprint
select hasnt_column('private', 'organizer_submissions', 'ip_key', 'F7 an entry carries no network fingerprint');
delete from private.submission_abuse;
insert into private.submission_abuse (ip_key, hour_start, hour_count, day_start, day_count) values
  ('\x01', date_trunc('hour', now()), 1, pg_temp.today(), 1),
  ('\x02', date_trunc('hour', now() - interval '30 hours'), 1, pg_temp.today() - 1, 1);
select public.svc_submission_sweep();
select is((select string_agg(encode(ip_key, 'hex'), ',') from private.submission_abuse), '01', 'F7 only a fingerprint whose day still counts is kept');
select pg_temp.clock(1);
select public.svc_submission_sweep();
select is((select count(*)::int from private.submission_abuse), 0, 'F7 a day later it is gone');
select pg_temp.clock(0);

-- F3: takedowns of a weekly series hold. One series per case, then one sweep 8 days later.
create temp table w as select k, pg_temp.weekly('TEST ' || k) id from unnest(array['untouched', 'all hidden', 'one hidden', 'one moved', 'taken down', 'restored']) k;
create function pg_temp.sub(p_k text) returns uuid language sql as $$ select id from w where k = p_k $$;
create function pg_temp.dates(p_k text) returns uuid[] language sql as $$
  select array_agg(e.id order by e.start_day) from public.events e join public.series s on s.id = e.series_id where s.submission_id = pg_temp.sub(p_k) $$;
create temp table n0 as select pg_temp.live(pg_temp.sub('untouched')) n;
select cmp_ok((select n from n0), '>', 10, 'fixture: an ongoing series publishes its window');
update public.events set status = 'hidden', status_by_admin = true where id = any (pg_temp.dates('all hidden'));
update public.events set status = 'hidden', status_by_admin = true where id = (pg_temp.dates('one hidden'))[1];
update public.events set starts_at = starts_at - interval '1 day', ends_at = ends_at - interval '1 day' where id = (pg_temp.dates('one moved'))[(select n from n0)];
insert into private.takedown_requests (msg_key, received_at) values ('owner-' || repeat('a', 32), now()), ('owner-' || repeat('b', 32), now());
create function pg_temp.req(p text) returns bigint language sql as $$ select id from private.takedown_requests where msg_key = 'owner-' || repeat(p, 32) $$;
select is(private.takedown_hide(pg_temp.req('a'), array[(pg_temp.dates('taken down'))[1]], 'owner') ->> 'result', 'ok', 'fixture: a takedown hides one date');
select is(private.takedown_hide(pg_temp.req('b'), array[(pg_temp.dates('restored'))[1]], 'owner') ->> 'result', 'ok', 'fixture: a second takedown');
select private.takedown_undo(pg_temp.req('b'), 'owner');
select is(pg_temp.live(pg_temp.sub('restored')), (select n from n0), 'fixture: the second takedown is undone');
select public.svc_submission_sweep();
select is((select string_agg(k || ' ' || (pg_temp.live(id) - n), ', ' order by k) from w, n0 where k not in ('all hidden')),
  'one hidden -1, one moved 0, restored 0, taken down -1, untouched 0', 'F3 a sweep the same day brings back neither a hidden nor a moved date');
select pg_temp.clock(8);
select public.svc_submission_sweep();
select cmp_ok(pg_temp.live(pg_temp.sub('untouched')), '>', (select n from n0), 'control: an untouched series gets its next date after 8 days');
select is(pg_temp.live(pg_temp.sub('all hidden')), 0, 'F3 hide every date, then sweep 8 days later: nothing comes back');
select cmp_ok(pg_temp.live(pg_temp.sub('one hidden')), '>', (select n - 1 from n0), 'F3 hiding a single date does not end the series');
select is(pg_temp.live(pg_temp.sub('taken down')), (select n - 1 from n0), 'F3 a takedown of one date stops new dates');
select cmp_ok(pg_temp.live(pg_temp.sub('restored')), '>', (select n from n0), 'F3 undoing the takedown resumes the series');
select pg_temp.clock(0);

-- F3: "Stop series" with removal, and the photos
create temp table w2 as select pg_temp.weekly('TEST stop and remove') id;
create temp table ev as select e.id, e.series_id, e.start_day from public.events e join public.series s on s.id = e.series_id
  where s.submission_id = (select id from w2);
insert into public.event_media (event_id, series_id, public_path, width, height)
  select id, series_id, 'v1/a1600000-0000-4000-8000-000000000062.jpg', 1200, 800 from ev order by start_day limit 1;
select pg_temp.clock(15);
select is(public.svc_submission_stop_series((select id from w2), false) ->> 'removed', '0', 'stop alone removes no date');
select is(pg_temp.live((select id from w2)), (select count(*)::int from ev), 'stop alone leaves the dates');
select is((public.svc_submission_stop_series((select id from w2), true) ->> 'removed')::int,
  (select count(*)::int from ev where start_day >= pg_temp.today() + 15), 'F3 stop and remove takes down every date from today on');
select is(pg_temp.live((select id from w2)), (select count(*)::int from ev where start_day < pg_temp.today() + 15), 'F3 past dates stay');
select is((select status from public.event_media where public_path like '%000000000062.jpg'), 'removed', 'F3 past dates do not keep the photos public');
select is((select count(*)::int from public.event_changes c join ev on ev.id = c.event_id where c.decided_by = 'rule:submission_stop'),
  (select count(*)::int from ev where start_day >= pg_temp.today() + 15), 'F3 each removed date is journaled');
select public.svc_submission_sweep();
select is(pg_temp.live((select id from w2)), (select count(*)::int from ev where start_day < pg_temp.today() + 15), 'F3 a stopped series gets no new date');
select pg_temp.clock(0);

-- F4: the exact response the staff screen reads (same keys as src/lib/data/fixtures/submission-detail.json)
insert into auth.users (id, email) values ('e6200000-0000-4000-a000-000000000001', 'staff62@example.test');
insert into public.admins (user_id) values ('e6200000-0000-4000-a000-000000000001');
create function pg_temp.staff(p_expr text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', 'e6200000-0000-4000-a000-000000000001', 'role', 'authenticated',
    'is_anonymous', false, 'aal', 'aal2', 'amr', '[{"method":"totp"},{"method":"password"}]'::jsonb)::text, true);
  perform set_config('role', 'authenticated', true);
  execute 'select ' || p_expr into r;
  perform set_config('role', 'postgres', true);
  return r;
end $$;
create temp table d as select pg_temp.staff(format('public.admin_submission_detail(%L)', (select id from w2))) j;
select is((select array_agg(k order by k) from d, jsonb_object_keys(j) k),
  array['calendar_disposition', 'contact_erased', 'id', 'kind', 'media', 'notify_status', 'payload', 'series', 'status', 'warnings'], 'F4 detail keys');
select is((select array_agg(k order by k) from d, jsonb_object_keys(j -> 'payload') k),
  array['all_day', 'area', 'contact_email', 'description', 'end_next_day', 'ends_at', 'excluded_dates', 'organizer', 'site_rights', 'social_rights',
        'start_date', 'starts_at', 'title', 'venue_name', 'weekdays', 'weekly'], 'F4 payload keys');
select is((select ((j #>> '{payload,starts_at}')::timestamptz at time zone 'America/Los_Angeles')::time from d), '19:00'::time, 'F4 the start time is in the response');
select is((select j #>> '{series,stopped}' from d), 'true', 'the screen knows the series is stopped');

-- F14 and the summary refusal carry their own code
create temp table fl as select (pg_temp.mk('{"title":"TEST flagged"}') ->> 'submission_id')::uuid id;
select is(public.svc_submission_approve((select id from fl), '{"summary":"Has <markup> in the text."}') ->> 'code', 'bad_summary', 'a refused summary says so');
update private.organizer_submissions set suppression_match = true where id = (select id from fl);
select is(public.svc_submission_approve((select id from fl), '{"summary":"A fine summary here."}') ->> 'code', 'flags_pending', 'F14 a flagged entry names the reason');

-- Deleting one person's contact details
create temp table other as select (pg_temp.mk('{"title":"TEST other person","contact_email":"other@example.test"}') ->> 'submission_id')::uuid id;
create temp table mine as select (pg_temp.mk(jsonb_build_object('title', 'TEST with photo', 'contact_email', 'Person@Example.test', 'site_rights', true,
  'media', jsonb_build_array(jsonb_build_object('slot', 1, 'name', 'jane-phone.jpg', 'mime', 'image/jpeg', 'bytes', 1024)))) ->> 'submission_id')::uuid id;
create temp table one as select (pg_temp.mk('{"title":"TEST published once"}') ->> 'submission_id')::uuid id;
select public.svc_submission_approve((select id from one), '{"summary":"Synthetic published event."}');
create temp table mineall as select id, status from private.organizer_submissions where lower(submitter_email) = 'person@example.test';
create temp table live0 as select count(*)::int n from public.events where origin = 'community' and status = 'published';
select ok(not has_function_privilege('anon', 'private.submission_erase_contact(text, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'private.submission_erase_contact(text, boolean)', 'execute')
  and not has_function_privilege('service_role', 'private.submission_erase_contact(text, boolean)', 'execute'), 'the deletion is staff-only: no API role may run it');
select throws_ok($$select private.submission_erase_contact('  ')$$, '22023', 'invalid_input', 'an empty address is refused');
create temp table dry as select private.submission_erase_contact('person@example.test') j;
select is((select (j ->> 'entries')::int from dry), (select count(*)::int from mineall), 'the dry run counts every entry of the person, in any letter case');
select is((select j ->> 'applied' from dry), 'false', 'the dry run says it changed nothing');
select is((select count(*)::int from private.organizer_submissions where lower(submitter_email) = 'person@example.test'), (select count(*)::int from mineall), 'the dry run changed nothing');
select is((select private.submission_erase_contact(' PERSON@example.test ', true) ->> 'uploads_deleted'), '1', 'apply reports the private upload');
select is((select count(*)::int from private.organizer_submissions s join mineall using (id) where s.submitter_email is not null
  or s.organization_name is not null or s.description is not null or s.resolution_note is not null or s.contact_erased_at is null), 0, 'contact fields and free text are gone');
select is((select count(*)::int from private.organizer_submissions s join mineall using (id) where s.status in ('uploading', 'pending')), 0, 'undecided entries are closed');
select is((select count(*)::int from public.events where origin = 'community' and status = 'published'), (select n from live0), 'every published event stays');
select is((select count(*)::int from private.submission_notify_outbox o join mineall m on m.id = o.submission_id), 0, 'no mail is left to send');
select is((select count(*)::int from private.submission_storage_jobs j join private.submission_media m on m.storage_path = j.object_path
  where m.submission_id = (select id from mine) and j.reason = 'person_request' and j.next_attempt_at > now() + interval '2 hours'), 1,
  'the upload is queued for deletion after its signed link has expired');
select is((select declared_name from private.submission_media where submission_id = (select id from mine)), 'erased', 'the file name is gone');
select is(public.svc_submission_notify_payload((select id from one)), null, 'a mail already being prepared gets no contact details');
select is((select submitter_email || '|' || status from private.organizer_submissions where id = (select id from other)), 'other@example.test|pending', 'another person is untouched');
select is((private.submission_erase_contact('person@example.test', true) ->> 'entries')::int, 0, 'a second run finds nothing');
select is(jsonb_array_length(pg_temp.staff('public.admin_submissions_list()')), (select count(*)::int from private.organizer_submissions), 'the staff list still loads');
select is(pg_temp.staff(format('public.admin_submission_detail(%L)', (select id from one))) ->> 'contact_erased', 'true', 'the staff detail says the details were deleted');

select * from finish();
rollback;
