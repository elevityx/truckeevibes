-- Newsletter N3 issue sending (Spec_Newsletter r4.2 §7, §6.2 issue rows, §3.5 fences, §6.3 complaints/projection, §9; §10
-- AC-N3-01, -03..-12, -16..-19, -31 and AC-X-02), against 20261202000300_newsletter_send.sql. Every address is a synthetic
-- *@example.test (V10). The clock is `nl.now` (set_config, local), so each section names its own instant. RPCs run through
-- pg_temp.v (service_role, anon, authenticated, admin): a failing call is an assertion, not a dead file. The frozen views of the
-- weekly and monthly fixture issues are compared with the Deno template fixtures (hand-derived from the rows below), so the SQL view
-- and the golden emails describe the same issue. Deno halves (bytes on the wire, templates, gate, logs): supabase/functions/.
-- Concurrency halves: scripts/newsletter-concurrency.dbtest.mjs.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

\set v_weekly `cat fixtures/nl_view_weekly.json`
\set v_monthly `cat fixtures/nl_view_monthly.json`
\set v_expected `cat fixtures/nl_issue_expected.json`
select set_config('nl.vweekly', :'v_weekly', true);
select set_config('nl.vmonthly', :'v_monthly', true);
select set_config('nl.vexpected', :'v_expected', true);

-- ---------------------------------------------------------------------------------------------------------------------
-- Helpers (style of 44/45; pgTAP files cannot include).
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.ctx(p_ctx text) returns void language plpgsql as $$
begin
  if p_ctx in ('admin', 'user', 'authenticated') then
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
declare r text; v_msg text;
begin
  perform pg_temp.ctx(p_ctx);
  execute 'select (' || p_expr || ')::text' into r;
  perform set_config('role', 'postgres', true);
  return coalesce(r, '<null>');
exception when others then
  get stacked diagnostics v_msg = message_text;
  perform set_config('role', 'postgres', true);
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '');
end $$;
create function pg_temp.x(p_ctx text, p_sql text) returns text language plpgsql as $$
declare v_msg text;
begin
  perform pg_temp.ctx(p_ctx);
  execute p_sql;
  perform set_config('role', 'postgres', true);
  return 'OK';
exception when others then
  get stacked diagnostics v_msg = message_text;
  perform set_config('role', 'postgres', true);
  return 'ERR:' || sqlstate || '|' || coalesce(v_msg, '');
end $$;
create function pg_temp.jb(p_t text) returns jsonb language plpgsql as $$
begin return p_t::jsonb; exception when others then return null; end $$;
create function pg_temp.sv(p_expr text) returns text language sql as $$ select pg_temp.v('service_role', p_expr) $$;
create function pg_temp.svj(p_expr text) returns jsonb language sql as $$ select pg_temp.jb(pg_temp.v('service_role', p_expr)) $$;
create function pg_temp.clock(p_t text) returns void language sql as $$ select set_config('nl.now', p_t, true) $$;
create function pg_temp.eid(n int) returns uuid language sql as $$ select ('c3000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.iid(p_code text) returns uuid language sql as $$ select id from private.nl_issues where code = p_code $$;
create function pg_temp.sid(p_email text) returns uuid language sql as $$ select id from private.nl_subscribers where email = p_email $$;
create function pg_temp.pid(p_email text) returns uuid language sql as $$ select public_id from private.nl_subscribers where email = p_email $$;
-- the nl_sends row of (issue, address)
create function pg_temp.rid(p_code text, p_email text) returns uuid language sql as $$
  select x.id from private.nl_sends x join private.nl_subscribers s on s.id = x.subscriber_id
   where x.issue_id = pg_temp.iid(p_code) and s.email = p_email $$;
create function pg_temp.st(p_id uuid) returns text language sql as $$ select coalesce((select state from private.nl_sends where id = p_id), '<none>') $$;
create function pg_temp.payload(p_id uuid) returns text language sql as $$
  select '{"from":"TruckeeVibes <picks@mail.truckeevibes.com>","to":"x@example.test","subject":"Picks é ✓","html":"<p>é</p>","tags":[{"name":"nl_ref","value":"nl:'
         || p_id || '"}]}' $$;
create function pg_temp.h(p_text text) returns text language sql as $$
  select '''\x' || encode(extensions.digest(convert_to(p_text, 'UTF8'), 'sha256'), 'hex') || '''::bytea' $$;
create function pg_temp.store(p_id uuid, p_worker text, p_text text, p_hash text default null) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_store_payload(%L, %L::uuid, %L, %s)', 'nl:' || p_id, p_worker, p_text, coalesce(p_hash, pg_temp.h(p_text)))) $$;
-- prepare -> 'go' only for exactly {"go":true}; a refusal -> its code; anything else (an RPC error, a malformed answer) comes back
-- as the raw text, so a failing call can never pass as 'go' (Amendment N3a-1 #4)
create function pg_temp.prep(p_id uuid, p_worker text) returns text language sql as $$
  select case when pg_temp.jb(t) = '{"go":true}'::jsonb then 'go'
              when pg_temp.jb(t) ->> 'go' = 'false' and pg_temp.jb(t) ? 'code' then pg_temp.jb(t) ->> 'code'
              else 'RAW:' || t end
    from (select pg_temp.sv(format('public.svc_nl_prepare(%L, %L::uuid)', 'nl:' || p_id, p_worker)) t) z $$;
create function pg_temp.mark(p_id uuid, p_worker text, p_result text, p_retry int default null) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_mark(%L, %L::uuid, %L, %L, %L, %s)', 'nl:' || p_id, p_worker, p_result,
    case when p_result = 'sent' then 're-' || left(p_id::text, 8) end, case when p_result <> 'sent' then 'http_x' end,
    coalesce(p_retry::text, 'null'))) $$;
-- claim → the claimed ids (as a sorted jsonb array of text)
create function pg_temp.claim(p_code text, p_worker text, p_limit int default 100) returns jsonb language sql as $$
  select coalesce((select jsonb_agg(e -> 'id' order by e ->> 'id') from jsonb_array_elements(
    pg_temp.svj(format('(select coalesce(jsonb_agg(to_jsonb(c)), ''[]''::jsonb) from public.svc_nl_issue_claim(%L::uuid, %L::uuid, %s) c)',
                       pg_temp.iid(p_code), p_worker, p_limit))) e), '[]'::jsonb) $$;
-- materialize with the sender's site origin (SITE_URL; Amendment N3a-1 #4)
create function pg_temp.mat(p_code text, p_site text default 'https://truckeevibes.com') returns jsonb language sql as $$
  select pg_temp.svj(format('public.svc_nl_materialize(%L::uuid, %L)', pg_temp.iid(p_code), p_site)) $$;
create function pg_temp.fin(p_code text) returns jsonb language sql as $$
  select pg_temp.svj(format('public.svc_nl_issue_finalize(%L::uuid)', pg_temp.iid(p_code))) $$;
create function pg_temp.istat(p_code text) returns text language sql as $$
  select status || coalesce('|' || skip_reason, '') from private.nl_issues where code = p_code $$;
create function pg_temp.ids(variadic p uuid[]) returns jsonb language sql as $$
  select coalesce(jsonb_agg(to_jsonb(x::text) order by x::text), '[]'::jsonb) from unnest(p) x $$;

-- an active (or other status) subscriber with prefs, written directly (fixture)
create function pg_temp.mk_sub(p_email text, p_status text default 'active', p_weekly boolean default true, p_monthly boolean default true,
  p_rehearsal boolean default false, p_paused date default null, p_created timestamptz default '2026-11-01 00:00Z',
  p_last timestamptz default null, p_prefs boolean default true) returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into private.nl_subscribers (email, email_hash, status, source, token_version, wording_version, created_at, confirmed_at,
      rehearsal, paused_until, last_delivered_at)
    values (p_email, private.nl_hash(p_email), p_status, 'sheet', 1, 'privacy-2026-12', p_created, p_created, p_rehearsal, p_paused, p_last)
    returning id into v;
  if p_prefs then
    insert into private.nl_prefs (subscriber_id, weekly, monthly) values (v, p_weekly, p_monthly);
  end if;
  return v;
end $$;

create function pg_temp.mk_ev(n int, p_title text, p_starts timestamptz, p_day date, p_venue text, p_area text, p_org text,
  p_ticket text, p_all_day boolean default false, p_time_known boolean default true) returns uuid language plpgsql as $$
begin
  insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, all_day, start_date, end_date,
      time_known, start_day, venue_id, area, status, published_at, organizer_url, ticket_url)
  select pg_temp.eid(n), r.id, 'nl-send-' || lpad(n::text, 6, '0'), p_title, private.normalize_title(p_title),
         'Nl send fixture event.', p_starts, p_all_day, case when p_all_day then p_day end, case when p_all_day then p_day + 1 end,
         p_time_known, p_day, (select v.id from public.venues v where v.name = p_venue), p_area, 'published', '2026-12-01 12:00Z',
         p_org, p_ticket
    from public.regions r where r.slug = 'truckee';
  return pg_temp.eid(n);
end $$;

-- a locked ordinary (or rehearsal) issue with picks (letters by start, ranks given) and its lock snapshot
create function pg_temp.mk_issue(p_code text, p_kind text, p_ps date, p_pe date, p_send timestamptz, p_cut interval,
  p_fb_send timestamptz, p_fb_cut interval, p_events int[], p_ranks int[], p_lines text[], p_status text default 'locked')
returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into private.nl_issues (kind, code, rehearsal, period_start, period_end, draft_at, lock_at, send_at, cutoff_at,
      fb_lock_at, fb_send_at, fb_cutoff_at, status, revision, locked_at)
    values (p_kind, p_code, p_code ~ '-R\d+$', p_ps, p_pe, p_send - interval '37 hours 30 minutes', p_send - interval '1 hour', p_send,
            p_send + p_cut, p_fb_send - interval '30 minutes', p_fb_send, p_fb_send + p_fb_cut, p_status, 2,
            case when p_status = 'locked' then p_send - interval '1 hour' end)
    returning id into v;
  insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, headline, score, reason)
  select v, pg_temp.eid(e.n), chr(64 + (row_number() over (order by ev.start_day, ev.starts_at, ev.id))::int), e.rk, e.ln, 'sql',
         'editorial', 'sql', false, 10, 'base 10'
    from unnest(p_events, p_ranks, p_lines) e(n, rk, ln) join public.events ev on ev.id = pg_temp.eid(e.n);
  if p_status = 'locked' then
    insert into private.nl_lock_snapshots (issue_id, revision, picks, locked_at)
    select v, 2, jsonb_agg(jsonb_build_object('event_id', p.event_id, 'letter', p.letter, 'rank', p.rank, 'line', p.line,
                                              'headline', p.headline) order by p.letter), p_send - interval '1 hour'
      from private.nl_picks p where p.issue_id = v;
  end if;
  return v;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Fixture: venues, events, issues (inserted before any run_newsletter so nl_plan_issues never creates these codes).
-- ---------------------------------------------------------------------------------------------------------------------
delete from private.nl_sends; delete from private.nl_issues; delete from private.nl_outbox; delete from private.nl_challenges;
delete from private.nl_subscribers; delete from private.nl_suppressions; delete from private.nl_alerts;
delete from private.nl_mail_reservations; delete from private.nl_mail_budget; delete from private.nl_provider_events;
update private.nl_settings set enroll_open = false, send_on = false, rehearsal_hashes = '{}', limit_day = 1000, limit_month = 30000,
  confirm_cap_day = 15, other_senders_day = 0, other_senders_month = 0, budget_senders_confirmed = false,
  content_note_accepted_at = null, postal_address = null, commercial_content = false, require_owner_ok = false where id = 1;

insert into public.venues (id, name, normalized_name, town, address, area, lat, lng, geocoder, verified) values
  ('a3000000-0000-4000-8000-000000000001', 'Nl Send Hall', private.normalize_title('Nl Send Hall'), 'Truckee', '1 Nl Send Ave, Truckee',
   'truckee', 39.328, -120.183, 'admin', true),
  ('a3000000-0000-4000-8000-000000000002', 'Nl Send Lodge', private.normalize_title('Nl Send Lodge'), 'Kings Beach', '2 Nl Send Ave, Kings Beach',
   'kings_beach_north_shore', 39.237, -120.02, 'admin', true)
on conflict (id) do nothing;

-- weekly W-2026-12-07 (events 1-5) and monthly M-2027-01 (events 11-14): the rows behind the Deno fixture views
select pg_temp.mk_ev(1, 'Wooten Brothers live', '2026-12-10 04:00Z', '2026-12-09', 'Nl Send Hall', 'truckee', 'https://organizer.example.test/show', null);
select pg_temp.mk_ev(2, 'Snowplay Opening Day', '2026-12-11 20:15Z', '2026-12-11', 'Nl Send Hall', 'truckee', null, null);
select pg_temp.mk_ev(3, 'Pancake Breakfast at the Truckee Tahoe Airport Hangar', '2026-12-12 16:00Z', '2026-12-12', null, 'truckee', null,
                     'https://tickets.example.test/pancakes');
select pg_temp.mk_ev(4, 'Backcountry Film Festival', '2026-12-11 02:00Z', '2026-12-10', 'Nl Send Lodge', 'kings_beach_north_shore',
                     'https://films.example.test/tour?utm_source=truckeevibes', null);
select pg_temp.mk_ev(5, 'Craft Hour at the Library', '2026-12-13 08:00Z', '2026-12-13', 'Nl Send Hall', 'truckee',
                     'https://library.example.test/crafts', null, true, false);
update public.events set price_kind = 'free' where id = pg_temp.eid(5);
select pg_temp.mk_ev(11, 'Ullr Fest', '2027-01-30 00:00Z', '2027-01-29', 'Nl Send Hall', 'truckee', 'https://ullr.example.test/', null);
select pg_temp.mk_ev(12, 'Super Diamond tribute night', '2027-01-17 04:00Z', '2027-01-16', 'Nl Send Lodge', 'kings_beach_north_shore',
                     'https://organizer.example.test/diamond', null);
select pg_temp.mk_ev(13, 'Fun Fridays Apres DJ', '2027-01-01 23:00Z', '2027-01-01', 'Nl Send Lodge', 'kings_beach_north_shore',
                     'https://diamond.example.test/fridays', null);
update public.events set price_kind = 'free' where id = pg_temp.eid(13);
select pg_temp.mk_ev(14, 'Hands-On Cross Country Ski Wax Clinic', '2027-01-05 00:30Z', '2027-01-04', 'Nl Send Hall', 'truckee', null, null);
-- AC-N3-11 events (January)
select pg_temp.mk_ev(21, 'Cancelled Sleigh Ride', '2027-01-20 20:00Z', '2027-01-20', 'Nl Send Hall', 'truckee', 'https://sleigh.example.test/', null);
select pg_temp.mk_ev(22, 'Snowshoe Walk Duplicate', '2027-01-21 18:00Z', '2027-01-21', 'Nl Send Hall', 'truckee', 'https://walk.example.test/a', null);
select pg_temp.mk_ev(23, 'Snowshoe Walk', '2027-01-21 18:00Z', '2027-01-21', 'Nl Send Hall', 'truckee', 'https://walk.example.test/b', null);
select pg_temp.mk_ev(24, 'Ice Rink Night', '2027-01-22 03:00Z', '2027-01-21', 'Nl Send Lodge', 'kings_beach_north_shore', 'https://rink.example.test/', null);
select pg_temp.mk_ev(25, 'Library Puppet Show', '2027-01-23 18:00Z', '2027-01-23', 'Nl Send Hall', 'truckee', 'https://puppets.example.test/', null);

select pg_temp.mk_issue('W-2026-12-07', 'weekly', '2026-12-07', '2026-12-14', '2026-12-07 02:00Z', '4 hours', '2026-12-07 15:00Z', '4 hours',
  array[1, 2, 3, 4, 5], array[1, 2, 3, 4, 5],
  array['Bass legend Victor Wooten with his brothers.', 'The sledding hill opens for the season.',
        'Pancakes next to the planes, a family favorite.', 'The touring backcountry film night stops in Kings Beach.',
        'Kids build a cardboard reindeer at the library.']);
select pg_temp.mk_issue('M-2027-01', 'monthly', '2027-01-01', '2027-02-01', '2026-12-24 02:00Z', '5 hours', '2026-12-24 20:00Z', '4 hours',
  array[11, 12, 13, 14], array[2, 1, 3, 4],
  array['The snow-god festival during community weekend.', 'The Neil Diamond tribute band, seated.',
        'Start the year with an apres-ski DJ set at the base.', 'Learn to wax your own skis.']);
select pg_temp.mk_issue('W-2026-12-14', 'weekly', '2026-12-14', '2026-12-21', '2026-12-14 02:00Z', '4 hours', '2026-12-14 15:00Z', '4 hours',
  array[1, 2, 3], array[1, 2, 3], array['A weekly pick line one.', 'A weekly pick line two.', 'A weekly pick line three.']);
select pg_temp.mk_issue('W-2026-12-21', 'weekly', '2026-12-21', '2026-12-28', '2026-12-21 02:00Z', '4 hours', '2026-12-21 15:00Z', '4 hours',
  array[1, 2, 3], array[1, 2, 3], array['A weekly pick line one.', 'A weekly pick line two.', 'A weekly pick line three.']);
select pg_temp.mk_issue('W-2026-12-28', 'weekly', '2026-12-28', '2027-01-04', '2026-12-28 02:00Z', '4 hours', '2026-12-28 15:00Z', '4 hours',
  array[1, 2, 3], array[1, 2, 3], array['A weekly pick line one.', 'A weekly pick line two.', 'A weekly pick line three.']);
select pg_temp.mk_issue('W-2027-01-04', 'weekly', '2027-01-04', '2027-01-11', '2027-01-04 02:00Z', '4 hours', '2027-01-04 15:00Z', '4 hours',
  array[1, 2, 3], array[1, 2, 3], array['A weekly pick line one.', 'A weekly pick line two.', 'A weekly pick line three.']);
-- a long-window issue (fixture: 40 h cutoff) for the 23 h retry window
select pg_temp.mk_issue('W-2027-01-11', 'weekly', '2027-01-11', '2027-01-18', '2027-01-11 02:00Z', '40 hours', '2027-01-13 15:00Z', '4 hours',
  array[1, 2, 3], array[1, 2, 3], array['A weekly pick line one.', 'A weekly pick line two.', 'A weekly pick line three.']);
-- AC-N3-11: cancelled + merged pick (3 remain) and the thin variant (2 remain)
select pg_temp.mk_issue('W-2027-01-18', 'weekly', '2027-01-18', '2027-01-25', '2027-01-18 02:00Z', '4 hours', '2027-01-18 15:00Z', '4 hours',
  array[21, 22, 24, 25], array[1, 2, 3, 4],
  array['A sleigh ride through the meadow.', 'A guided snowshoe walk, original line.', 'Skate under the lights.', 'Puppets for the little ones.']);
select pg_temp.mk_issue('W-2027-01-25', 'weekly', '2027-01-25', '2027-02-01', '2027-01-25 02:00Z', '4 hours', '2027-01-25 15:00Z', '4 hours',
  array[21, 22, 23, 24], array[1, 2, 3, 4],
  array['A sleigh ride through the meadow.', 'A guided snowshoe walk, original line.', 'The snowshoe walk itself.', 'Skate under the lights.']);
-- an ordinary monthly planned issue whose pool holds events 1-5 (monthly repeat rule vs rehearsal, AC-N3-16)
insert into private.nl_issues (kind, code, rehearsal, period_start, period_end, draft_at, lock_at, send_at, cutoff_at, fb_lock_at, fb_send_at,
    fb_cutoff_at, status)
  values ('monthly', 'M-2026-12', false, '2026-12-01', '2027-01-01', '2027-02-01 00:00Z', '2027-02-01 01:00Z', '2027-02-01 02:00Z',
          '2027-02-01 06:00Z', '2027-02-02 01:30Z', '2027-02-02 02:00Z', '2027-02-02 06:00Z', 'planned');

-- ---------------------------------------------------------------------------------------------------------------------
-- §7.1 table, §9.1 manifest, AC-X-02 (N3 functions), AC-N3-09 ACL half
-- ---------------------------------------------------------------------------------------------------------------------
select is((select relrowsecurity and relforcerowsecurity from pg_class where oid = 'private.nl_sends'::regclass), true,
  '§7.1 nl_sends has RLS enabled and forced');
select is((select count(*)::int from (values ('anon'), ('authenticated'), ('service_role')) r(role)
            where has_table_privilege(r.role, 'private.nl_sends', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')), 0,
  '§7.1 no role holds a privilege on nl_sends');
select is((select array_agg(a.attname::text order by a.attnum) from pg_attribute a
            where a.attrelid = 'private.nl_sends'::regclass and a.attnum > 0 and not a.attisdropped),
  array['id','issue_id','subscriber_id','sub_version','state','ord','not_before','lease_until','worker_token','payload_text','gate_ok_hash',
        'provider_accepted_at','attempts','first_attempt_at','done_at','provider_id','error_code'], '§7.1 nl_sends columns');
select ok(pg_temp.x('postgres', $$insert into private.nl_sends (issue_id, subscriber_id, sub_version, ord, payload_text)
  values ((select id from private.nl_issues where code = 'W-2026-12-07'), null, 1, 1, '{}')$$) like 'ERR:23514|%',
  '§7.1 payload_text without gate_ok_hash violates the paired check');
select is((select count(*)::int from pg_indexes where schemaname = 'private' and indexname = 'nl_sends_claim_idx'
            and indexdef like '%(issue_id, state, ord)%'), 1, '§7.1 nl_sends_claim_idx (issue_id, state, ord)');
create temp table n3fn (sig text, call text);
insert into n3fn values
  ('svc_nl_issue_due()', 'public.svc_nl_issue_due()'),
  ('svc_nl_materialize(uuid, text)', $$public.svc_nl_materialize(gen_random_uuid(), 'https://truckeevibes.com')$$),
  ('svc_nl_issue_claim(uuid, uuid, integer)', 'public.svc_nl_issue_claim(gen_random_uuid(), gen_random_uuid(), 1)'),
  ('svc_nl_store_payload(text, uuid, text, bytea)', $$public.svc_nl_store_payload('nl:' || gen_random_uuid(), gen_random_uuid(), '{}', '\x00'::bytea)$$),
  ('svc_nl_issue_skip(uuid, text)', $$public.svc_nl_issue_skip(gen_random_uuid(), 'content_gate')$$),
  ('svc_nl_issue_finalize(uuid)', 'public.svc_nl_issue_finalize(gen_random_uuid())');
select is((select count(*)::int from n3fn f where to_regprocedure('public.' || f.sig) is not null), 6, '§9.1 the six N3 svc_nl_* RPCs exist');
select is((select string_agg(distinct r.rolname, ',' order by r.rolname) from n3fn f,
            lateral aclexplode((select p.proacl from pg_proc p where p.oid = to_regprocedure('public.' || f.sig))) a join pg_roles r on r.oid = a.grantee
            where a.privilege_type = 'EXECUTE' and r.rolname <> 'postgres'), 'service_role',
  'AC-X-02 the N3 RPCs grant EXECUTE to service_role only (no PUBLIC, anon or authenticated entry)');
select is((select count(*)::int from n3fn f where pg_temp.v('anon', f.call) like 'ERR:42501|%'), 6, 'AC-X-02 anon calling any N3 svc_nl_* -> 42501');
select is((select count(*)::int from n3fn f where pg_temp.v('user', f.call) like 'ERR:42501|%'), 6, 'AC-X-02 authenticated calling any N3 svc_nl_* -> 42501');
select is((select count(*)::int from n3fn f where pg_temp.v('service_role', f.call) like 'ERR:42501|%'), 0, 'AC-X-02 service_role may call each N3 RPC');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'svc\_nl\_%' and has_function_privilege('service_role', p.oid, 'EXECUTE')), 27,
  '§9.1 service_role executes 27 svc_nl_* (21 N1 + 6 N3)');
select is(pg_temp.v('service_role', '(select count(*) from private.nl_sent_snapshots)') like 'ERR:42501|%', true,
  'AC-N3-09 service_role select on private.nl_sent_snapshots -> 42501');
select is(pg_temp.v('anon', '(select count(*) from public.svc_nl_issue_due())') like 'ERR:42501|%', true, 'AC-N3-09 anon svc_nl_issue_due -> 42501');
select is(pg_temp.v('user', '(select count(*) from public.svc_nl_issue_due())') like 'ERR:42501|%', true, 'AC-N3-09 authenticated svc_nl_issue_due -> 42501');
select ok(pg_temp.x('postgres', $$select private.nl_make_rehearsal('weekly')$$) = 'OK' and pg_temp.v('service_role', $$private.nl_make_rehearsal('weekly')$$) like 'ERR:42501|%',
  '§9.1 nl_make_rehearsal: postgres only (service_role -> 42501)');
-- that probe created a rehearsal copy; remove it so the AC-N3-16 numbering starts at R1
delete from private.nl_issues where code like 'W-2026-12-07-R%';

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-10 (a) zero audience -> skipped no_audience (no subscriber exists yet)
-- ---------------------------------------------------------------------------------------------------------------------
update private.nl_settings set send_on = true where id = 1;
select pg_temp.clock('2026-12-28 02:00:30Z');
select is(pg_temp.mat('W-2026-12-28'), '{"rows":0,"view":null}'::jsonb, 'AC-N3-10 zero audience: materialize returns rows 0');
select is(pg_temp.istat('W-2026-12-28'), 'skipped|no_audience', 'AC-N3-10 zero audience -> skipped no_audience');
select is((select count(*)::int from private.nl_sends where issue_id = pg_temp.iid('W-2026-12-28')), 0, 'AC-N3-10 ... and no send rows');
update private.nl_settings set send_on = false where id = 1;

-- ---------------------------------------------------------------------------------------------------------------------
-- Subscribers for AC-N3-01: A active weekly on; B weekly off; C paused through the send's Pacific date (Sun 2026-12-06);
-- D suppressed; E rehearsal; F active with an earlier delivery (ord after the never-delivered ones).
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.mk_sub('a@example.test', p_created => '2026-11-01 00:00Z');
select pg_temp.mk_sub('b@example.test', p_weekly => false);
select pg_temp.mk_sub('c@example.test', p_paused => '2026-12-06');
select pg_temp.mk_sub('d@example.test');
insert into private.nl_suppressions (email_hash, reason) values (private.nl_hash('d@example.test'), 'manual');
select pg_temp.mk_sub('e@example.test', p_rehearsal => true, p_created => '2026-11-02 00:00Z');
select pg_temp.mk_sub('f@example.test', p_created => '2026-10-01 00:00Z', p_last => '2026-11-30 02:00Z');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-16 rehearsal issues (at 2026-12-07 01:30Z: W-2026-12-07 is locked, its send is 02:00Z)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.clock('2026-12-07 01:30:00Z');
update private.nl_issues set locked_at = null where code = 'M-2027-01';
select is(pg_temp.v('postgres', $$private.nl_make_rehearsal('monthly')$$)::jsonb, '{"ok":false,"code":"no_source"}'::jsonb,
  'AC-N3-16 no locked ordinary monthly -> no_source');
update private.nl_issues set locked_at = '2026-12-24 01:00Z' where code = 'M-2027-01';
select is(pg_temp.v('postgres', $$private.nl_make_rehearsal('daily')$$)::jsonb, '{"ok":false,"code":"bad_kind"}'::jsonb, 'AC-N3-16 bad kind');
create temp table proj0 as select private.nl_budget_projection() - 'generated_at' j;
create temp table r1 as select pg_temp.v('postgres', $$private.nl_make_rehearsal('weekly')$$)::jsonb j;
select is((select j from r1), '{"ok":true,"code":"W-2026-12-07-R1","send_at":"2026-12-07T01:32:00+00:00"}'::jsonb,
  'AC-N3-16 nl_make_rehearsal(weekly) -> W-2026-12-07-R1, send in 2 minutes');
select is((select format('%s|%s|%s|%s|%s|%s|%s|%s|%s|%s', rehearsal, status, stage, draft_at = lock_at, lock_at, send_at, cutoff_at,
                         fb_lock_at = lock_at and fb_send_at = send_at and fb_cutoff_at = cutoff_at, locked_at, revision)
             from private.nl_issues where code = 'W-2026-12-07-R1'),
  't|locked|primary|t|2026-12-07 01:30:00+00|2026-12-07 01:32:00+00|2026-12-07 03:30:00+00|t|2026-12-07 01:30:00+00|2',
  'AC-N3-16 born locked/primary with every instant, locked_at and the source snapshot revision');
select is((select jsonb_agg(jsonb_build_object('e', event_id, 'l', letter, 'r', rank, 'line', line, 'cc', content_class) order by letter)
             from private.nl_picks where issue_id = pg_temp.iid('W-2026-12-07-R1')),
          (select jsonb_agg(jsonb_build_object('e', event_id, 'l', letter, 'r', rank, 'line', line, 'cc', content_class) order by letter)
             from private.nl_picks where issue_id = pg_temp.iid('W-2026-12-07')), 'AC-N3-16 picks equal the source');
select is((select picks from private.nl_lock_snapshots where issue_id = pg_temp.iid('W-2026-12-07-R1')),
          (select picks from private.nl_lock_snapshots where issue_id = pg_temp.iid('W-2026-12-07')), 'AC-N3-16 lock snapshot equals the source');
select is((select op || '|' || by from private.nl_pick_journal where issue_id = pg_temp.iid('W-2026-12-07-R1')), 'rehearsal_copy|owner',
  'AC-N3-16 journal rehearsal_copy');
select is(pg_temp.v('postgres', $$private.nl_make_rehearsal('weekly')$$)::jsonb ->> 'code', 'W-2026-12-07-R2', 'AC-N3-16 a second call -> -R2');
select is(private.nl_budget_projection() - 'generated_at', (select j from proj0), 'AC-N3-16 the projection does not count rehearsal issues');
select is(public.public_nl_next_sends() ->> 'weekly', '2026-12-07T02:00:00+00:00', 'AC-N3-16 public_nl_next_sends ignores the rehearsal send');
delete from private.nl_issues where code = 'W-2026-12-07-R2';
create function pg_temp.istate(p_code text) returns text language sql as $$
  select md5(coalesce((select row_to_json(i)::text from private.nl_issues i where i.code = p_code), '-') || '|' ||
    coalesce((select string_agg(row_to_json(p)::text, '|' order by p.event_id) from private.nl_picks p where p.issue_id = pg_temp.iid(p_code)), '-') || '|' ||
    coalesce((select row_to_json(s)::text from private.nl_lock_snapshots s where s.issue_id = pg_temp.iid(p_code)), '-') || '|' ||
    (select count(*)::text from private.nl_pick_journal j where j.issue_id = pg_temp.iid(p_code))) $$;
create temp table r1s as select pg_temp.istate('W-2026-12-07-R1') s;
select is(pg_temp.x('postgres', 'select private.run_newsletter()'), 'OK', 'AC-N3-16 run_newsletter at the rehearsal lock instant');
select pg_temp.clock('2026-12-07 01:32:00Z');
select is(pg_temp.x('postgres', 'select private.run_newsletter()'), 'OK', 'AC-N3-16 run_newsletter at the rehearsal send instant');
select is(pg_temp.istate('W-2026-12-07-R1'), (select s from r1s), 'AC-N3-16 run_newsletter leaves the rehearsal untouched (no propose, rebase, stage change)');
select is((select string_agg(code || ':' || rehearsal::text, ',' order by code) from public.svc_nl_issue_due()), 'W-2026-12-07-R1:true',
  'AC-N3-16 with send_on false only the rehearsal issue is due');
select is((pg_temp.svj('public.svc_nl_wake_due()') ->> 'issues'), '1', '§7.2 svc_nl_wake_due counts the due issue');
-- Amendment N3a-1 #1: the rehearsal audience is the CURRENT allowlist. E is listed; E2 keeps its stored rehearsal flag, but its
-- hash was taken off rehearsal_hashes before materialization, so it gets no row.
update private.nl_settings set rehearsal_hashes = array[private.nl_hash('e@example.test')] where id = 1;
select pg_temp.mk_sub('e2@example.test', p_rehearsal => true, p_created => '2026-11-03 00:00Z');
-- Amendment N3a-1 #4: the site origin comes from the sender (SITE_URL); a malformed one is refused before anything changes
select is(pg_temp.v('service_role', format('public.svc_nl_materialize(%L::uuid, %L)', pg_temp.iid('W-2026-12-07-R1'), 'javascript:alert(1)'))
            like 'ERR:22023|%', true, 'Amendment N3a-1 #4 a malformed site origin -> invalid_input');
select is(pg_temp.istat('W-2026-12-07-R1'), 'locked', 'Amendment N3a-1 #4 ... and the issue is still locked');
-- Amendment N3a-2 #3: an origin new URL() rejects (port out of range, a non-IPv4 numeric host) is refused before any change too
select is(pg_temp.v('service_role', format('public.svc_nl_materialize(%L::uuid, %L)', pg_temp.iid('W-2026-12-07-R1'), o)) like 'ERR:22023|%', true,
  'Amendment N3a-2 #3 malformed site origin ' || o || ' -> invalid_input')
  from unnest(array['https://truckeevibes.com:99999', 'https://256.256.256.256', 'https://truckeevibes.com:65536', 'https://a..b',
                    'https://-x.example.test', 'https://1.2.3.999']) o;
select is(pg_temp.istat('W-2026-12-07-R1'), 'locked', 'Amendment N3a-2 #3 ... and the issue is still locked');
create temp table m_r1 as select pg_temp.mat('W-2026-12-07-R1', 'https://staging.truckeevibes.test') j;
select is((select string_agg(p ->> 'url', ',' order by p ->> 'letter') filter (where p ->> 'url_class' = 'site')
             from m_r1, jsonb_array_elements(j -> 'view' -> 'picks') p),
  'https://staging.truckeevibes.test/?e=nl-send-000002&utm_source=newsletter&utm_medium=email&utm_campaign=W-2026-12-07',
  'Amendment N3a-1 #4 / N3a-3 a site-class pick links to the configured site origin, utm-tagged with the issue code (no -R1)');
select is((select j #>> '{view,cta_url}' from m_r1),
  'https://staging.truckeevibes.test/?utm_source=newsletter&utm_medium=email&utm_campaign=W-2026-12-07',
  'AC-N3-32 the frozen see-all link: site origin + the three utm keys, campaign without the rehearsal suffix');
select is((select count(*)::int from m_r1, jsonb_array_elements(j -> 'view' -> 'picks') p
            where p ->> 'url_class' <> 'site' and p ->> 'url' ~* 'utm_(medium|campaign)|utm_source=newsletter'), 0,
  'AC-N3-32 organizer and ticket links are frozen without any added utm key');
select is((select (j ->> 'rows')::int from m_r1), 1, 'AC-N3-01/16 rehearsal issue (send_on false) -> one row');
select is((select string_agg(s.email, ',') from private.nl_sends x join private.nl_subscribers s on s.id = x.subscriber_id
            where x.issue_id = pg_temp.iid('W-2026-12-07-R1')), 'e@example.test', 'AC-N3-01/16 ... for the rehearsal subscriber E only');
select is((select j -> 'view' from m_r1), (select view from private.nl_sent_snapshots where issue_id = pg_temp.iid('W-2026-12-07-R1')),
  'AC-N3-01 the returned view equals the stored view (rehearsal)');
delete from private.nl_subscribers where email = 'e2@example.test';

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-01 ordinary materialization (send 2026-12-07 02:00Z = Sun 18:00 PST)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.clock('2026-12-07 01:59:59Z');
update private.nl_settings set send_on = true where id = 1;
select is(pg_temp.mat('W-2026-12-07'), '{"rows":0,"view":null}'::jsonb, 'AC-N3-01 one second before the send -> nothing');
select pg_temp.clock('2026-12-07 02:00:30Z');
update private.nl_settings set send_on = false where id = 1;
select is(pg_temp.mat('W-2026-12-07'), '{"rows":0,"view":null}'::jsonb, 'AC-N3-01 send_on false -> {"rows":0,"view":null}');
select is(pg_temp.istat('W-2026-12-07'), 'locked', 'AC-N3-01 ... the issue stays locked');
select is((select count(*)::int from private.nl_sends where issue_id = pg_temp.iid('W-2026-12-07')), 0, 'AC-N3-01 ... and has no rows');
select is((select count(*)::int from public.svc_nl_issue_due() where code = 'W-2026-12-07'), 0, 'AC-N3-01 ... nor is it due');
update private.nl_settings set send_on = true where id = 1;
select is((select string_agg(code || ':' || status || ':' || past_cutoff::text || ':' || (view is null)::text, ',' order by code) from public.svc_nl_issue_due()),
  'W-2026-12-07:locked:false:true,W-2026-12-07-R1:sending:false:false', '§7.2 svc_nl_issue_due: the locked issue (no view yet) and the sending rehearsal');
create temp table m_w as select pg_temp.mat('W-2026-12-07') j;
select is((select (j ->> 'rows')::int from m_w), 3, 'AC-N3-01 send_on true -> 3 rows (A, E, F)');
select is((select string_agg(s.email || '=' || x.ord || '/v' || x.sub_version || '/' || x.state, ',' order by x.ord)
             from private.nl_sends x join private.nl_subscribers s on s.id = x.subscriber_id where x.issue_id = pg_temp.iid('W-2026-12-07')),
  'a@example.test=1/v1/queued,e@example.test=2/v1/queued,f@example.test=3/v1/queued',
  'AC-N3-01 A and E (B weekly off, C paused, D suppressed excluded); ord = last_delivered_at nulls first, created_at, id');
select is((select j -> 'view' from m_w), (select view from private.nl_sent_snapshots where issue_id = pg_temp.iid('W-2026-12-07')),
  'AC-N3-01 the returned view equals the stored nl_sent_snapshots.view');
select is((select j -> 'view' from m_w), current_setting('nl.vweekly')::jsonb, 'AC-N3-13 the materialized weekly view equals the Deno fixture view');
select is((select count(*)::int from jsonb_array_elements((select j -> 'view' -> 'picks' from m_w)) p
            where coalesce((p ->> 'free')::boolean, false) <> (p ->> 'letter' = 'E')),
  0, 'AC-E1-12 weekly materialized free is true only for price_kind = free (letter E)');
select is((select j #>> '{view,subject}' from m_w), current_setting('nl.vexpected')::jsonb #>> '{subject,weekly}', 'AC-N3-13 subject = expected.subject.weekly');
select is(pg_temp.istat('W-2026-12-07') || '|' || (select materialized_at::text from private.nl_issues where code = 'W-2026-12-07'),
  'sending|2026-12-07 02:00:30+00', 'AC-N3-01 the issue is sending, materialized now');
select is(pg_temp.mat('W-2026-12-07'), '{"rows":0,"view":null}'::jsonb, 'AC-N3-01 a second materialize changes nothing');
select pg_temp.mk_sub('g@example.test', p_created => '2026-12-07 02:01Z');
select is((select count(*)::int from private.nl_sends where subscriber_id = pg_temp.sid('g@example.test')), 0,
  'AC-N3-01 a subscriber confirmed after materialization has no row');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-09 frozen view + the end-to-end path under real grants
-- ---------------------------------------------------------------------------------------------------------------------
update public.events set title = 'Wooten Brothers moved', starts_at = '2026-12-10 05:00Z',
  venue_id = 'a3000000-0000-4000-8000-000000000002', organizer_url = 'https://other.example.test/x' where id = pg_temp.eid(1);
select is((select view from public.svc_nl_issue_due() where code = 'W-2026-12-07'), current_setting('nl.vweekly')::jsonb,
  'AC-N3-09 after the event edit the view from svc_nl_issue_due still shows the old title, time, venue and link');
select is(pg_temp.svj($$(select view from public.svc_nl_issue_due() where code = 'W-2026-12-07')$$), current_setting('nl.vweekly')::jsonb,
  'AC-N3-09 service_role reads the frozen view through svc_nl_issue_due');
\set W1 '00000000-0000-4000-8000-0000000000a1'
\set W2 '00000000-0000-4000-8000-0000000000a2'
select set_config('nl.w1', :'W1', true);
select set_config('nl.w2', :'W2', true);
select is(pg_temp.claim('W-2026-12-07', current_setting('nl.w1'), 1), pg_temp.ids(pg_temp.rid('W-2026-12-07', 'a@example.test')),
  'AC-N3-09 claim as service_role returns the first row by ord');
select is(pg_temp.svj(format($$(select to_jsonb(c) - 'id' from public.svc_nl_issue_claim(%L::uuid, %L::uuid, 1) c)$$,
  pg_temp.iid('W-2026-12-07'), current_setting('nl.w2'))),
  jsonb_build_object('public_id', pg_temp.pid('e@example.test'), 'version', 1, 'masked', 'e•••@example.test', 'email', 'e@example.test',
                     'payload_text', null), '§7.2 claim row: public_id, version, masked, email, payload_text (null before the render)');
-- give E's claim back to the first worker's flow later: its lease belongs to W2 now

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-03 store before send; exact bytes; crash path; second worker
-- ---------------------------------------------------------------------------------------------------------------------
create temp table ra as select pg_temp.rid('W-2026-12-07', 'a@example.test') id;
select is(pg_temp.prep((select id from ra), current_setting('nl.w1')), 'lease', 'AC-N3-03 prepare before any stored payload -> lease, no change');
select is(pg_temp.store((select id from ra), current_setting('nl.w1'), pg_temp.payload((select id from ra)), pg_temp.h('other text')), 'false',
  'AC-N3-03 a hash that does not match the text -> false');
select is(pg_temp.store((select id from ra), current_setting('nl.w1'), '[1,2]'), 'false', 'AC-N3-03 a non-object payload -> false');
select is(pg_temp.store((select id from ra), current_setting('nl.w2'), pg_temp.payload((select id from ra))), 'false',
  'AC-N3-03 a worker without the lease cannot store');
select is((select payload_text is null and gate_ok_hash is null from private.nl_sends where id = (select id from ra)), true, 'AC-N3-03 ... nothing stored');
select is(pg_temp.store((select id from ra), current_setting('nl.w1'), pg_temp.payload((select id from ra))), 'true', 'AC-N3-03 store the exact text');
select is((select convert_to(payload_text, 'UTF8') = convert_to(pg_temp.payload((select id from ra)), 'UTF8')
              and gate_ok_hash = extensions.digest(convert_to(payload_text, 'UTF8'), 'sha256') from private.nl_sends where id = (select id from ra)),
  true, 'AC-N3-03 stored bytes equal the text and gate_ok_hash = sha256(UTF-8 bytes)');
select is(pg_temp.store((select id from ra), current_setting('nl.w1'), '{"x":1}'), 'false', 'AC-N3-03 a row with a payload -> false (immutable)');
select is(pg_temp.prep((select id from ra), current_setting('nl.w2')), 'lease', 'AC-N3-03 a second worker without the lease -> lease');
select is(pg_temp.prep((select id from ra), current_setting('nl.w1')), 'go', 'AC-N3-03 the lease holder -> go');
select is((select state || '|' || attempts || '|' || first_attempt_at from private.nl_sends where id = (select id from ra)),
  'attempting|1|2026-12-07 02:00:30+00', 'AC-N3-03 attempting, attempts 1');
select is((select first_attempt_at::text from private.nl_issues where code = 'W-2026-12-07'), '2026-12-07 02:00:30+00',
  '§6.2 the issue records its first attempt');
select is((select used from private.nl_mail_budget where period_kind = 'day' and period = '2026-12-07' and class = 'issue'), 1,
  '§6.2 one issue unit reserved');
-- crash: no mark; the lease (90 s) runs out; the next wake reclaims the row with the stored text and prepares again
select pg_temp.clock('2026-12-07 02:02:01Z');
select is(pg_temp.svj(format($$(select jsonb_agg(c.payload_text) from public.svc_nl_issue_claim(%L::uuid, %L::uuid, 1) c)$$,
  pg_temp.iid('W-2026-12-07'), current_setting('nl.w1'))) ->> 0, pg_temp.payload((select id from ra)),
  'AC-N3-03 a crash after attempting: the reclaim returns byte-identical stored text');
select is(pg_temp.prep((select id from ra), current_setting('nl.w1')), 'go', 'AC-N3-03 ... prepare again -> go (same key nl:<id>)');
select is((select used from private.nl_mail_budget where period_kind = 'day' and period = '2026-12-07' and class = 'issue'), 1,
  '§6.2 the retry reuses the reservation (still 1 unit)');
select is(pg_temp.mark((select id from ra), current_setting('nl.w2'), 'sent'), '', '§6.2 mark by a non-holder is a no-op');
select is(pg_temp.st((select id from ra)), 'attempting', '§6.2 ... still attempting');
select is(pg_temp.mark((select id from ra), current_setting('nl.w1'), 'sent'), '', '§6.2 mark sent by the holder');
select is((select x.state || '|' || x.provider_id || '|' || s.last_delivered_at from private.nl_sends x join private.nl_subscribers s on s.id = x.subscriber_id
            where x.id = (select id from ra)), 'sent|re-' || left((select id from ra)::text, 8) || '|2026-12-07 02:02:01+00',
  '§6.2 sent: provider id kept, subscriber last_delivered_at stamped');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-04 5xx -> ambiguous, never re-attempted; email.sent webhook -> sent; still ambiguous at finalize -> counted
-- ---------------------------------------------------------------------------------------------------------------------
create temp table re as select pg_temp.rid('W-2026-12-07', 'e@example.test') id;
create temp table rf as select pg_temp.rid('W-2026-12-07', 'f@example.test') id;
select pg_temp.clock('2026-12-07 02:03:40Z');     -- W2's lease on E ran out
select is(pg_temp.claim('W-2026-12-07', current_setting('nl.w1')), pg_temp.ids((select id from re), (select id from rf)), 'AC-N3-04 claim E and F');
select pg_temp.store((select id from re), current_setting('nl.w1'), pg_temp.payload((select id from re)));
select pg_temp.store((select id from rf), current_setting('nl.w1'), pg_temp.payload((select id from rf)));
select is(pg_temp.prep((select id from re), current_setting('nl.w1')) || pg_temp.prep((select id from rf), current_setting('nl.w1')), 'gogo', 'AC-N3-04 both go');
select pg_temp.mark((select id from re), current_setting('nl.w1'), 'ambiguous');
select pg_temp.mark((select id from rf), current_setting('nl.w1'), 'ambiguous');
select is(pg_temp.st((select id from re)) || '|' || pg_temp.st((select id from rf)), 'ambiguous|ambiguous', 'AC-N3-04 5xx -> ambiguous');
select pg_temp.clock('2026-12-07 02:10:00Z');
select is(pg_temp.claim('W-2026-12-07', current_setting('nl.w1')), '[]'::jsonb, 'AC-N3-04 an ambiguous row is never claimed again');
select is(pg_temp.sv(format($$public.svc_nl_provider_event('svx-n3-04', 'email.sent', null, '{}', 're-abc', %L)$$, 'nl:' || (select id from re))), 'new',
  'AC-N3-04 webhook email.sent with the row''s nl_ref');
select is((select state || '|' || (provider_accepted_at is not null)::text from private.nl_sends where id = (select id from re)), 'sent|true',
  'AC-N3-04 ... the ambiguous row becomes sent');
create temp table fin_w as select pg_temp.fin('W-2026-12-07') j;
select is((select j from fin_w), '{"ok":true,"status":"sent","counts":{"sent":2,"ambiguous":1}}'::jsonb,
  'AC-N3-04/10 finalize: still-ambiguous F counted as ambiguous; status sent');
select is((select counts - 'picks' from private.nl_issues where code = 'W-2026-12-07'), '{"sent":2,"ambiguous":1}'::jsonb, 'AC-N3-10 exact counts on the issue');
select is((select finalized_at::text from private.nl_sent_snapshots where issue_id = pg_temp.iid('W-2026-12-07')), '2026-12-07 02:10:00+00', '§7.2 finalized_at');
select is((select detail from private.nl_alerts where dedupe_key = 'issue_done:w-2026-12-07'), '{"sent":2,"ambiguous":1}'::jsonb, '§6.3 issue_done alert with counts');

-- the rehearsal R1: send E's row, finalize -> sent, and no issue_done alert for a rehearsal (AC-N3-16)
create temp table rr as select pg_temp.rid('W-2026-12-07-R1', 'e@example.test') id;
select is(pg_temp.claim('W-2026-12-07-R1', current_setting('nl.w1')), pg_temp.ids((select id from rr)), 'AC-N3-16 claim the rehearsal row');
select pg_temp.store((select id from rr), current_setting('nl.w1'), pg_temp.payload((select id from rr)));
update private.nl_settings set send_on = false where id = 1;
select is(pg_temp.prep((select id from rr), current_setting('nl.w1')), 'go', 'AC-N3-16 a rehearsal row prepares while send_on is false');
select pg_temp.mark((select id from rr), current_setting('nl.w1'), 'sent');
select is((pg_temp.fin('W-2026-12-07-R1')) ->> 'status', 'sent', 'AC-N3-16 rehearsal finalized sent');
select is((select count(*)::int from private.nl_alerts where dedupe_key like 'issue_done:w-2026-12-07-r%'), 0, 'AC-N3-16 no issue_done alert for a rehearsal');
-- Amendment N3a-1 #1: E's hash taken off the allowlist AFTER its payload was stored -> the next prepare revokes the row
create temp table r2 as select pg_temp.v('postgres', $$private.nl_make_rehearsal('weekly')$$)::jsonb j;
select is((select j ->> 'code' from r2), 'W-2026-12-07-R2', 'Amendment N3a-1 #1 a second rehearsal W-2026-12-07-R2');
select pg_temp.clock('2026-12-07 02:12:00Z');
select is((pg_temp.mat('W-2026-12-07-R2') ->> 'rows')::int, 1, 'Amendment N3a-1 #1 R2 materialized for the listed E');
create temp table rr2 as select pg_temp.rid('W-2026-12-07-R2', 'e@example.test') id;
select is(pg_temp.claim('W-2026-12-07-R2', current_setting('nl.w1')), pg_temp.ids((select id from rr2)), 'Amendment N3a-1 #1 claim E''s R2 row');
select is(pg_temp.store((select id from rr2), current_setting('nl.w1'), pg_temp.payload((select id from rr2))), 'true',
  'Amendment N3a-1 #1 E''s R2 payload stored');
update private.nl_settings set rehearsal_hashes = '{}' where id = 1;
select is(pg_temp.prep((select id from rr2), current_setting('nl.w1')), 'revoked',
  'Amendment N3a-1 #1 the hash left the allowlist after storage -> prepare revokes (stored flag alone is not enough)');
select is((select state || '|' || coalesce(payload_text, '<null>') || '|' || coalesce(encode(gate_ok_hash, 'hex'), '<null>')
             from private.nl_sends where id = (select id from rr2)), 'skipped_revoked|<null>|<null>', 'Amendment N3a-1 #1 ... payload erased');
update private.nl_settings set rehearsal_hashes = array[private.nl_hash('e@example.test')] where id = 1;
delete from private.nl_issues where code = 'W-2026-12-07-R2';
select pg_temp.clock('2026-12-07 02:10:00Z');
-- monthly repeat rule (§5.6): a sent rehearsal view never removes events from an ordinary monthly; the sent ordinary weekly does
update private.nl_issues set status = 'sending' where code = 'W-2026-12-07';
update private.nl_sent_snapshots set finalized_at = null where issue_id = pg_temp.iid('W-2026-12-07');
select count(*) from private.nl_select(pg_temp.iid('M-2026-12'));
select ok((select coalesce(s.excluded, 'none') from pg_temp.nl_sel s where s.event_id = pg_temp.eid(2)) = 'none',
  'AC-N3-16 with only the rehearsal sent, event 2 stays in the monthly pool (not excluded weekly_sent)');
update private.nl_issues set status = 'sent' where code = 'W-2026-12-07';
update private.nl_sent_snapshots set finalized_at = '2026-12-07 02:10Z' where issue_id = pg_temp.iid('W-2026-12-07');
select count(*) from private.nl_select(pg_temp.iid('M-2026-12'));
select ok((select s.excluded from pg_temp.nl_sel s where s.event_id = pg_temp.eid(2)) = 'weekly_sent',
  'AC-N3-16 the sent ordinary weekly removes event 2 from the monthly pool (excluded weekly_sent)');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-05 revocation after materialization; AC-N3-06 send_off mid-batch; AC-N3-07 cap; AC-N3-12 gate hash (W-2026-12-14)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.mk_sub(e, p_created => '2026-11-05 00:00Z') from unnest(array['u1@example.test','p1@example.test','s1@example.test',
  'u2@example.test','p2@example.test','s2@example.test','d1@example.test','ro@example.test','k1@example.test','k2@example.test',
  'k3@example.test','g1@example.test']) e;
update private.nl_settings set send_on = true, enroll_open = true, budget_senders_confirmed = true where id = 1;
select pg_temp.clock('2026-12-14 02:00:30Z');
select is((pg_temp.mat('W-2026-12-14') ->> 'rows')::int, 17, 'AC-N3-05 materialize W-2026-12-14: 17 rows (A, C (pause ended 12-06), E, F, G + the 12 above)');
-- (a) unsubscribe, pause and suppression before prepare
select is(pg_temp.sv(format('public.svc_nl_unsubscribe(%L::uuid, 1, null, false)', pg_temp.pid('u1@example.test'))) ::jsonb ->> 'ok', 'true', 'AC-N3-05(a) unsubscribe U1');
select is(pg_temp.sv(format($$public.svc_nl_pause(%L::uuid, 1, '2027-02-01 00:00Z', 4)$$, pg_temp.pid('p1@example.test')))::jsonb ->> 'ok', 'true', 'AC-N3-05(a) pause P1');
select is(pg_temp.sv(format($$public.svc_nl_suppress('\x%s'::bytea, 'manual')$$, encode(private.nl_hash('s1@example.test'), 'hex'))), '', 'AC-N3-05(a) suppress S1');
select is((select string_agg(pg_temp.st(pg_temp.rid('W-2026-12-14', e)), ',') from unnest(array['u1@example.test','p1@example.test','s1@example.test']) e),
  'skipped_revoked,skipped_revoked,skipped_revoked', 'AC-N3-05(a) the three rows are skipped_revoked before any prepare');
select is((select count(*)::int from private.nl_sends where id in (pg_temp.rid('W-2026-12-14', 'u1@example.test'), pg_temp.rid('W-2026-12-14', 'p1@example.test'),
  pg_temp.rid('W-2026-12-14', 's1@example.test')) and (payload_text is not null or gate_ok_hash is not null)), 0, 'AC-N3-05(a) ... with no payload');
-- (b) the same three on rows holding a stored payload, queued again after a 429
create temp table rb as select e as email, pg_temp.rid('W-2026-12-14', e) id from unnest(array['u2@example.test','p2@example.test','s2@example.test']) e;
select pg_temp.claim('W-2026-12-14', current_setting('nl.w1'));
select pg_temp.store(id, current_setting('nl.w1'), pg_temp.payload(id)) from rb;
select is((select string_agg(pg_temp.prep(id, current_setting('nl.w1')), ',' order by email) from rb), 'go,go,go', 'AC-N3-05(b) three rows go');
select pg_temp.mark(id, current_setting('nl.w1'), 'rate_limited', 3) from rb;
select is((select string_agg(state || ':' || (payload_text is not null and gate_ok_hash is not null)::text || ':' || not_before, ',' order by x.id)
             from private.nl_sends x where x.id in (select id from rb)),
  'queued:true:2026-12-14 02:00:33+00,queued:true:2026-12-14 02:00:33+00,queued:true:2026-12-14 02:00:33+00', 'AC-N3-05(b) 429 -> queued with payload, not_before +3 s');
select is(pg_temp.sv(format('public.svc_nl_unsubscribe(%L::uuid, 1, null, false)', pg_temp.pid('u2@example.test')))::jsonb ->> 'ok', 'true', 'AC-N3-05(b) unsubscribe commits');
select is(pg_temp.sv(format($$public.svc_nl_pause(%L::uuid, 1, '2027-02-01 00:00Z', 4)$$, pg_temp.pid('p2@example.test')))::jsonb ->> 'ok', 'true', 'AC-N3-05(b) pause commits');
select is(pg_temp.sv(format($$public.svc_nl_suppress('\x%s'::bytea, 'complaint')$$, encode(private.nl_hash('s2@example.test'), 'hex'))), '', 'AC-N3-05(b) suppression commits');
select is((select string_agg(s.status || '/' || coalesce(s.paused_until::text, '-'), ',' order by s.email) from private.nl_subscribers s
            where s.email in (select email from rb)), 'active/2027-01-10,suppressed/-,unsubscribed/-', 'AC-N3-05(b) status written (pause, suppress, unsubscribe)');
select is((select string_agg(c.action, ',' order by c.action) from private.nl_consent_log c
            where c.email_hash in (select private.nl_hash(email) from rb)), 'pause,revoke,suppress', 'AC-N3-05(b) consent rows written');
select is((select string_agg(state || ':' || (payload_text is null and gate_ok_hash is null)::text, ',') from private.nl_sends where id in (select id from rb)),
  'skipped_revoked:true,skipped_revoked:true,skipped_revoked:true', 'AC-N3-05(b) rows skipped_revoked with both payload columns null');
select pg_temp.clock('2026-12-14 02:00:40Z');
select is((select count(*)::int from jsonb_array_elements_text(pg_temp.claim('W-2026-12-14', current_setting('nl.w2'), 100)) c(id)
            where c.id::uuid in (select id from rb)), 0, 'AC-N3-05(b) no later claim returns them');
select is((select string_agg(pg_temp.prep(id, current_setting('nl.w1')), ',') from rb), 'lease,lease,lease', 'AC-N3-05(b) no later prepare authorizes them');
select pg_temp.x('postgres', format('select public.svc_nl_release(%L::uuid)', current_setting('nl.w2')));
-- (c) delete: a queued row gone, a sent and an attempting row kept with subscriber_id and payload null
create temp table rd as select pg_temp.rid('W-2026-12-14', 'd1@example.test') id;
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, payload_text, gate_ok_hash, done_at)
  select pg_temp.iid('W-2026-12-07'), pg_temp.sid('d1@example.test'), 1, 'sent', 99, '{"a":1}', extensions.digest(convert_to('{"a":1}', 'UTF8'), 'sha256'), '2026-12-07 03:00Z';
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord)
  select pg_temp.iid('W-2026-12-21'), pg_temp.sid('d1@example.test'), 1, 'queued', 1;
select is(pg_temp.claim('W-2026-12-14', current_setting('nl.w1'), 100) ? (select id::text from rd), true, 'AC-N3-05(c) D1 row claimed');
select pg_temp.store((select id from rd), current_setting('nl.w1'), pg_temp.payload((select id from rd)));
select is(pg_temp.prep((select id from rd), current_setting('nl.w1')), 'go', 'AC-N3-05(c) D1 row attempting');
select pg_temp.x('postgres', format('select public.svc_nl_release(%L::uuid)', current_setting('nl.w1')));
create temp table d1pid as select pg_temp.pid('d1@example.test') pid, private.nl_hash('d1@example.test') h, pg_temp.sid('d1@example.test') sid;
select is(pg_temp.sv(format($$public.svc_nl_delete(%L::uuid, 1, '2027-02-01 00:00Z')$$, (select pid from d1pid)))::jsonb, '{"ok":true}'::jsonb, 'AC-N3-05(c) delete');
select is((select count(*)::int from private.nl_sends where issue_id = pg_temp.iid('W-2026-12-21') and ord = 1 and subscriber_id is null), 0,
  'AC-N3-05(c) the subscriber''s queued row is gone');
select is((select string_agg(state || ':' || (subscriber_id is null)::text || ':' || (payload_text is null and gate_ok_hash is null)::text, ',' order by state)
             from private.nl_sends where id = (select id from rd) or (issue_id = pg_temp.iid('W-2026-12-07') and ord = 99)),
  'attempting:true:true,sent:true:true', 'AC-N3-05(c) surviving sent/attempting rows: subscriber_id null, both payload columns null');
select is((select count(*)::int from private.nl_consent_log where email_hash = (select h from d1pid) and action = 'delete'), 1, 'AC-N3-05(c) delete consent row');
select is(pg_temp.prep((select id from rd), current_setting('nl.w1')), 'revoked', 'AC-N3-05(c) no later prepare authorizes the attempting row');
-- (d) re-opt-in bumps the version; a version-1 row is refused by prepare
select is(pg_temp.sv(format('public.svc_nl_unsubscribe(%L::uuid, 1, null, false)', pg_temp.pid('ro@example.test')))::jsonb ->> 'ok', 'true', 'AC-N3-05(d) RO unsubscribes');
select is(pg_temp.st(pg_temp.rid('W-2026-12-14', 'ro@example.test')), 'skipped_revoked', 'AC-N3-05(d) its queued row is fenced');
select is(pg_temp.sv(format($$public.svc_nl_subscribe('ro@example.test', '{}'::jsonb, 'sheet', null, '\x%s'::bytea)$$,
  encode(extensions.digest('ro-secret', 'sha256'), 'hex')))::jsonb ->> 'act', 'confirm', 'AC-N3-05(d) RO re-subscribes');
select is(pg_temp.sv(format($$public.svc_nl_confirm('\x%s'::bytea)$$, encode(extensions.digest('ro-secret', 'sha256'), 'hex')))::jsonb ->> 'version', '2',
  'AC-N3-05(d) confirm -> token_version 2');
select is((select action from private.nl_consent_log where email_hash = private.nl_hash('ro@example.test') order by id desc limit 1), 'regrant', 'AC-N3-05(d) consent regrant');
delete from private.nl_sends where id = pg_temp.rid('W-2026-12-14', 'ro@example.test');
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, not_before)
  values (pg_temp.iid('W-2026-12-14'), pg_temp.sid('ro@example.test'), 1, 'queued', 50, current_setting('nl.now')::timestamptz);
create temp table rro as select pg_temp.rid('W-2026-12-14', 'ro@example.test') id;
select is(pg_temp.claim('W-2026-12-14', current_setting('nl.w1')) ? (select id::text from rro), true, 'AC-N3-05(d) the version-1 row is claimed');
select pg_temp.store((select id from rro), current_setting('nl.w1'), pg_temp.payload((select id from rro)));
select is(pg_temp.prep((select id from rro), current_setting('nl.w1')), 'revoked', 'AC-N3-05(d) prepare refuses the old-version row (revoked)');
-- AC-N3-12 a payload changed after storage -> prepare gate + alert gate_hash:<code>
create temp table rg as select pg_temp.rid('W-2026-12-14', 'g1@example.test') id;
-- (AC-N3-32: the stored payload carries the frozen utm-tagged see-all link; changing only its campaign is refused the same way)
create temp table rg_text as select jsonb_build_object('subject', 'Picks', 'html',
  '<a href="' || replace((select view ->> 'cta_url' from private.nl_sent_snapshots where issue_id = pg_temp.iid('W-2026-12-14')), '&', '&amp;') || '">x</a>',
  'tags', jsonb_build_array(jsonb_build_object('name', 'nl_ref', 'value', 'nl:' || (select id from rg))))::text t;
select is((select t from rg_text) ~ 'utm_campaign=W-2026-12-14[^-0-9]', true, 'AC-N3-32 the payload holds the frozen campaign W-2026-12-14');
select is(pg_temp.store((select id from rg), current_setting('nl.w1'), (select t from rg_text)), 'true', 'AC-N3-32 ... stored');
update private.nl_sends set payload_text = replace(payload_text, 'utm_campaign=W-2026-12-14', 'utm_campaign=W-2026-12-21') where id = (select id from rg);
select is((select payload_text <> (select t from rg_text) from private.nl_sends where id = (select id from rg)), true, 'AC-N3-32 ... campaign changed after storage');
select is(pg_temp.prep((select id from rg), current_setting('nl.w1')), 'gate', 'AC-N3-12/32 a payload changed after storage (utm campaign) -> gate');
select is((select state || ':' || (payload_text is null and gate_ok_hash is null)::text from private.nl_sends where id = (select id from rg)),
  'skipped_revoked:true', 'AC-N3-12 ... row skipped_revoked, payload erased');
select is((select kind from private.nl_alerts where dedupe_key = 'gate_hash:w-2026-12-14'), 'gate_hash', 'AC-N3-12 ... alert gate_hash:w-2026-12-14');
select is((select error_code from private.nl_sends where id = (select id from rg)), 'gate_hash', 'AC-N3-32 ... error_code gate_hash');
-- AC-N3-06 send_on false mid-batch: the row stays queued; unsubscribe still works
create temp table rk as select pg_temp.rid('W-2026-12-14', 'k1@example.test') k1, pg_temp.rid('W-2026-12-14', 'k2@example.test') k2,
  pg_temp.rid('W-2026-12-14', 'k3@example.test') k3;
select pg_temp.store((select k1 from rk), current_setting('nl.w1'), pg_temp.payload((select k1 from rk)));
select pg_temp.store((select k2 from rk), current_setting('nl.w1'), pg_temp.payload((select k2 from rk)));
select pg_temp.store((select k3 from rk), current_setting('nl.w1'), pg_temp.payload((select k3 from rk)));
update private.nl_settings set send_on = false where id = 1;
select is(pg_temp.prep((select k1 from rk), current_setting('nl.w1')), 'send_off', 'AC-N3-06 send_on false mid-batch -> send_off');
select is(pg_temp.st((select k1 from rk)), 'queued', 'AC-N3-06 ... the row stays queued');
select is(pg_temp.sv(format('public.svc_nl_unsubscribe(%L::uuid, 1, null, false)', pg_temp.pid('u1@example.test')))::jsonb ->> 'ok', 'true',
  'AC-N3-06 unsubscribe still works with send_on false');
update private.nl_settings set send_on = true where id = 1;
-- AC-N3-07 budget exhausted -> skipped_cap (terminal); settings row missing -> skipped_cap
update private.nl_settings set other_senders_day = limit_day where id = 1;
select is(pg_temp.prep((select k2 from rk), current_setting('nl.w1')), 'cap', 'AC-N3-07 budget exhausted -> cap');
select is(pg_temp.st((select k2 from rk)), 'skipped_cap', 'AC-N3-07 ... skipped_cap');
select is(pg_temp.prep((select k2 from rk), current_setting('nl.w1')), 'lease', 'AC-N3-07 ... terminal (no later go)');
update private.nl_settings set other_senders_day = 0 where id = 1;
create temp table settings_copy as select * from private.nl_settings;
delete from private.nl_settings;
select is(pg_temp.prep((select k3 from rk), current_setting('nl.w1')), 'cap', 'AC-N3-07 settings row missing -> cap');
select is(pg_temp.st((select k3 from rk)), 'skipped_cap', 'AC-N3-07 ... skipped_cap');
insert into private.nl_settings select * from settings_copy;
-- finalize before the cutoff while rows are queued -> pending; at the cutoff -> skipped_late and counts (AC-N3-06, -10 mixed)
select is(pg_temp.fin('W-2026-12-14'), '{"ok":false,"code":"pending"}'::jsonb, '§7.2 finalize before the cutoff with queued rows -> pending');
update private.nl_settings set send_on = false where id = 1;
select pg_temp.clock('2026-12-14 06:00:00Z');   -- Sun 22:00 PST, the weekly primary cutoff
select is(pg_temp.prep((select k1 from rk), current_setting('nl.w1')), 'lease', 'AC-N3-08 at the cutoff a stale lease cannot prepare');
select pg_temp.claim('W-2026-12-14', current_setting('nl.w1'));
select is(pg_temp.prep((select k1 from rk), current_setting('nl.w1')), 'late', 'AC-N3-06/08 Sun 22:00: no attempt at the weekly primary cutoff -> late');
select is(pg_temp.st((select k1 from rk)), 'skipped_late', 'AC-N3-06 the send_off row becomes skipped_late at the cutoff');
create temp table fin14 as select pg_temp.fin('W-2026-12-14') j;
select is((select j from fin14), '{"ok":true,"status":"skipped","counts":{"skipped_cap":2,"skipped_late":6,"skipped_revoked":9}}'::jsonb,
  'AC-N3-10 finalize at the cutoff: exact per-state counts; nothing delivered -> skipped');
select is(pg_temp.istat('W-2026-12-14'), 'skipped|none_delivered', 'AC-N3-10 no sent or ambiguous row -> skipped none_delivered');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-08 time guards: monthly 23:00 (Wed), monthly fallback 16:00 (Thu), weekly fallback 11:00 (Mon); 23 h retry; two days late
-- ---------------------------------------------------------------------------------------------------------------------
update private.nl_settings set send_on = true where id = 1;
select pg_temp.clock('2026-12-24 07:00:00Z');   -- Wed 23:00 PST
select is(pg_temp.mat('M-2027-01'), '{"rows":0,"view":null}'::jsonb, 'AC-N3-08 Wed 23:00: no monthly materialization at its cutoff');
update private.nl_issues set stage = 'fallback' where code = 'M-2027-01';
select pg_temp.clock('2026-12-25 00:00:00Z');   -- Thu 16:00 PST
select is(pg_temp.mat('M-2027-01'), '{"rows":0,"view":null}'::jsonb, 'AC-N3-08 Thu 16:00: none at the monthly fallback cutoff');
update private.nl_issues set stage = 'fallback' where code = 'W-2027-01-04';
select pg_temp.clock('2027-01-04 19:00:00Z');   -- Mon 11:00 PST
select is(pg_temp.mat('W-2027-01-04'), '{"rows":0,"view":null}'::jsonb, 'AC-N3-08 Mon 11:00: none at the weekly fallback cutoff');
update private.nl_issues set stage = 'primary' where code in ('W-2027-01-04', 'M-2027-01');
select is((select string_agg(code || '=' || private.nl_issue_effective_cutoff(i), ',' order by code) from private.nl_issues i
            where code in ('M-2027-01', 'W-2026-12-14')), 'M-2027-01=2026-12-24 07:00:00+00,W-2026-12-14=2026-12-14 06:00:00+00',
  'AC-N3-08 effective cutoffs (Wed 23:00 PST, Sun 22:00 PST)');
-- AC-N3-14 the monthly (materialized in its window)
select pg_temp.clock('2026-12-24 02:00:30Z');
create temp table m_m as select pg_temp.mat('M-2027-01') j;
select is((select j -> 'view' from m_m), current_setting('nl.vmonthly')::jsonb, 'AC-N3-14 the materialized monthly view equals the Deno fixture view');
select is((select count(*)::int from jsonb_array_elements((select j -> 'view' -> 'picks' from m_m)) p
            where coalesce((p ->> 'free')::boolean, false) <> (p ->> 'letter' = 'A')),
  0, 'AC-E1-12 monthly materialized free is true only for price_kind = free (letter A)');
select is((select j #>> '{view,subject}' from m_m), current_setting('nl.vexpected')::jsonb #>> '{subject,monthly}', 'AC-N3-14 subject = expected.subject.monthly');
-- 23 h retry window (W-2027-01-11 has a 40 h fixture cutoff)
select pg_temp.clock('2027-01-11 02:00:30Z');
select is((pg_temp.mat('W-2027-01-11') ->> 'rows')::int > 0, true, 'AC-N3-08 W-2027-01-11 materialized');
create temp table r23 as select pg_temp.rid('W-2027-01-11', 'a@example.test') id;
select pg_temp.claim('W-2027-01-11', current_setting('nl.w1'), 100);
select pg_temp.store((select id from r23), current_setting('nl.w1'), pg_temp.payload((select id from r23)));
select is(pg_temp.prep((select id from r23), current_setting('nl.w1')), 'go', 'AC-N3-08 first attempt');
select pg_temp.mark((select id from r23), current_setting('nl.w1'), 'rate_limited', 60);
select pg_temp.clock('2027-01-12 01:00:30Z');   -- first_attempt_at + 23 h
select pg_temp.claim('W-2027-01-11', current_setting('nl.w1'), 100);
select is(pg_temp.prep((select id from r23), current_setting('nl.w1')), 'late', 'AC-N3-08 a retry at first_attempt_at + 23 h -> late');
select is(pg_temp.st((select id from r23)), 'skipped_late', 'AC-N3-08 ... skipped_late');
-- a cron restored two days later sends nothing
select pg_temp.clock('2026-12-21 02:00:30Z');
select is((pg_temp.mat('W-2026-12-21') ->> 'rows')::int > 0, true, 'AC-N3-08 W-2026-12-21 materialized at its send');
select pg_temp.clock('2026-12-23 02:00:30Z');
select is((select past_cutoff from public.svc_nl_issue_due() where code = 'W-2026-12-21'), true, 'AC-N3-08 two days later the issue is due only to be finalized');
create temp table r2d as select pg_temp.rid('W-2026-12-21', 'a@example.test') id;
select pg_temp.claim('W-2026-12-21', current_setting('nl.w1'), 100);
select pg_temp.store((select id from r2d), current_setting('nl.w1'), pg_temp.payload((select id from r2d)));
select is(pg_temp.prep((select id from r2d), current_setting('nl.w1')), 'late', 'AC-N3-08 two days late: prepare -> late');
select is((pg_temp.fin('W-2026-12-21')) ->> 'status', 'skipped', 'AC-N3-08 ... finalize sends nothing (skipped none_delivered)');
select is((select count(*)::int from private.nl_sends where issue_id = pg_temp.iid('W-2026-12-21') and state in ('sent', 'attempting', 'queued')), 0,
  'AC-N3-08 ... no row sent, attempting or queued');

-- AC-N3-10 all skipped_cap -> skipped none_delivered (W-2027-01-04)
select pg_temp.clock('2027-01-04 02:00:30Z');
update private.nl_settings set other_senders_day = limit_day where id = 1;
select is((pg_temp.mat('W-2027-01-04') ->> 'rows')::int > 0, true, 'AC-N3-10 W-2027-01-04 materialized');
create temp table rcap as select x.id from private.nl_sends x where x.issue_id = pg_temp.iid('W-2027-01-04');
select pg_temp.claim('W-2027-01-04', current_setting('nl.w1'), 100);
select pg_temp.store(id, current_setting('nl.w1'), pg_temp.payload(id)) from rcap;
select is((select count(*)::int from rcap where pg_temp.prep(id, current_setting('nl.w1')) = 'cap'), (select count(*)::int from rcap), 'AC-N3-10 every row -> cap');
select is(pg_temp.fin('W-2027-01-04'), jsonb_build_object('ok', true, 'status', 'skipped', 'counts', jsonb_build_object('skipped_cap', (select count(*) from rcap))),
  'AC-N3-10 all skipped_cap -> finalize before the cutoff');
select is(pg_temp.istat('W-2027-01-04'), 'skipped|none_delivered', 'AC-N3-10 ... skipped none_delivered');
update private.nl_settings set other_senders_day = 0 where id = 1;

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-11 cancelled / merged / thin
-- ---------------------------------------------------------------------------------------------------------------------
update public.events set status = 'cancelled' where id = pg_temp.eid(21);
update public.events set merged_into = pg_temp.eid(23), status = 'hidden' where id = pg_temp.eid(22);
select pg_temp.clock('2027-01-18 02:00:30Z');
create temp table m11 as select pg_temp.mat('W-2027-01-18') j;
select is((select jsonb_agg(jsonb_build_object('e', p ->> 'event_id', 'line', p ->> 'line', 'letter', p ->> 'letter') order by p ->> 'letter')
             from m11, jsonb_array_elements(j #> '{view,picks}') p),
  jsonb_build_array(
    jsonb_build_object('e', pg_temp.eid(23), 'line', 'A guided snowshoe walk, original line.', 'letter', 'B'),
    jsonb_build_object('e', pg_temp.eid(24), 'line', 'Skate under the lights.', 'letter', 'C'),
    jsonb_build_object('e', pg_temp.eid(25), 'line', 'Puppets for the little ones.', 'letter', 'D')),
  'AC-N3-11 the merged pick appears once as its survivor with the original line; the cancelled one is gone');
select is((select removed from private.nl_sent_snapshots where issue_id = pg_temp.iid('W-2027-01-18')),
  jsonb_build_array(jsonb_build_object('event_id', pg_temp.eid(21), 'reason', 'cancelled')), 'AC-N3-11 removed: cancelled');
select is((select count(*)::int from m11, jsonb_array_elements(j #> '{view,picks}') p where p ->> 'event_id' = pg_temp.eid(21)::text), 0,
  'AC-N3-11 the cancelled event is in no view (hence no payload)');
select pg_temp.clock('2027-01-25 02:00:30Z');
select is(pg_temp.mat('W-2027-01-25'), '{"rows":0,"view":null}'::jsonb, 'AC-N3-11 removals leaving 2 picks -> rows 0');
select is(pg_temp.istat('W-2027-01-25'), 'skipped|thin', 'AC-N3-11 ... skipped thin');
select is((select jsonb_agg(r order by r ->> 'event_id') from private.nl_sent_snapshots, jsonb_array_elements(removed) r where issue_id = pg_temp.iid('W-2027-01-25')),
  (select jsonb_agg(r order by r ->> 'event_id') from (values (jsonb_build_object('event_id', pg_temp.eid(21), 'reason', 'cancelled')),
     (jsonb_build_object('event_id', pg_temp.eid(22), 'reason', 'merged_dup'))) v(r)),
  'AC-N3-11 a merged pick whose survivor is already listed -> merged_dup');
select is((select count(*)::int from private.nl_sends where issue_id = pg_temp.iid('W-2027-01-25')), 0, 'AC-N3-11 thin: no send rows');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-12 (SQL half): a whitespace-only postal address is rejected by the check constraint
-- ---------------------------------------------------------------------------------------------------------------------
select ok(pg_temp.x('postgres', $$update private.nl_settings set postal_address = '              ' where id = 1$$) like 'ERR:23514|%',
  'AC-N3-12 a whitespace-only postal address violates the check');
select is(private.nl_set_settings('{"postal_address":"              "}'::jsonb, 'owner'), '{"ok":false,"code":"bad_setting"}'::jsonb,
  'AC-N3-12 ... and nl_set_settings refuses it');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-17 complaint rate (30-day window at 2027-06-01)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.clock('2027-06-01 12:00:00Z');
update private.nl_settings set send_on = true where id = 1;
insert into private.nl_issues (kind, code, period_start, period_end, draft_at, lock_at, send_at, cutoff_at, fb_lock_at, fb_send_at, fb_cutoff_at, status)
  values ('weekly', 'W-2027-05-31', '2027-05-31', '2027-06-07', '2027-05-28Z', '2027-05-30Z', '2027-05-31 01:00Z', '2027-05-31 05:00Z',
          '2027-05-31 13:30Z', '2027-05-31 14:00Z', '2027-05-31 18:00Z', 'sent');
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, done_at)
  select pg_temp.iid('W-2027-05-31'), null, 1, 'sent', g, '2027-05-31 02:00Z' from generate_series(1, 299) g;
select is(pg_temp.sv($$public.svc_nl_provider_event('svx-cmp-1', 'email.complained', null, array['\x00ff'::bytea], null, null)$$), 'new', 'AC-N3-17 a complaint arrives');
select is((select count(*)::int from private.nl_alerts where kind in ('complaints_stop', 'complaints_warn')), 0, 'AC-N3-17 299 sends and 1 complaint -> no alert');
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, done_at)
  select pg_temp.iid('W-2027-05-31'), null, 1, 'sent', 1000 + g, '2027-05-31 02:00Z' from generate_series(1, 1) g;
select is(pg_temp.x('postgres', 'select private.nl_complaint_check()'), 'OK', 'AC-N3-17 the check runs');
select is((select string_agg(dedupe_key, ',') from private.nl_alerts where kind in ('complaints_stop', 'complaints_warn')), 'complaints_stop:2027-06-01',
  'AC-N3-17 300 sends and 1 complaint (0.33%) -> complaints_stop');
select is((select send_on from private.nl_settings where id = 1), false, 'AC-N3-17 ... and send_on false');
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, done_at)
  select pg_temp.iid('W-2027-05-31'), null, 1, 'sent', 2000 + g, '2027-05-31 02:00Z' from generate_series(1, 700) g;
select pg_temp.clock('2027-06-01 12:01:00Z');   -- the owner reopens after the stop (Amendment N3a-2 #2)
update private.nl_settings set send_on = true where id = 1;
select is((pg_temp.fin('W-2027-05-31')) ->> 'code', 'not_sending', '§7.2 finalize of a sent issue -> not_sending (no double close)');
select pg_temp.x('postgres', 'select private.nl_complaint_check()');
select is((select string_agg(dedupe_key, ',' order by dedupe_key) from private.nl_alerts where kind in ('complaints_stop', 'complaints_warn')),
  'complaints_stop:2027-06-01,complaints_warn:2027-w22', 'AC-N3-17 1,000 sends and 1 complaint -> complaints_warn:<ISO week>');
select is((select send_on from private.nl_settings where id = 1), true, 'AC-N3-17 ... a warning leaves send_on alone');

-- Amendment N3a-1 #3: 299 sends + 1 complaint (no alert), then the next issue's sends cross 300. The stop is caught at the next
-- authorization (no further ordinary send), recorded once, and finalize applies send_on := false with the count at that moment.
select pg_temp.clock('2028-03-01 12:00:00Z');
create temp table cross_s as select other_senders_day from private.nl_settings where id = 1;
update private.nl_settings set send_on = true, other_senders_day = 0 where id = 1;
insert into private.nl_issues (kind, code, period_start, period_end, draft_at, lock_at, send_at, cutoff_at, fb_lock_at, fb_send_at, fb_cutoff_at, status)
  values ('weekly', 'W-2028-02-21', '2028-02-21', '2028-02-28', '2028-02-18Z', '2028-02-20Z', '2028-02-21 02:00Z', '2028-02-21 06:00Z',
          '2028-02-21 14:30Z', '2028-02-21 15:00Z', '2028-02-21 19:00Z', 'sent'),
         ('weekly', 'W-2028-02-28', '2028-02-28', '2028-03-06', '2028-02-26Z', '2028-03-01 11:00Z', '2028-03-01 11:59Z', '2028-03-01 16:00Z',
          '2028-03-02 11:30Z', '2028-03-02 12:00Z', '2028-03-02 16:00Z', 'sending');
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, done_at)
  select pg_temp.iid('W-2028-02-21'), null, 1, 'sent', g, '2028-02-21 03:00Z' from generate_series(1, 299) g;
select is(pg_temp.sv($$public.svc_nl_provider_event('svx-cross-1', 'email.complained', null, array['\x00fe'::bytea], null, null)$$), 'new',
  'Amendment N3a-1 #3 a complaint at 299 sends');
select is((select count(*)::int from private.nl_alerts where kind in ('complaints_stop', 'complaints_warn') and dedupe_key like '%2028%'), 0,
  'Amendment N3a-1 #3 ... 1/299 is below the 300-send floor: no alert');
select pg_temp.mk_sub('x1@example.test'); select pg_temp.mk_sub('x2@example.test'); select pg_temp.mk_sub('x3@example.test');
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, not_before)
  select pg_temp.iid('W-2028-02-28'), pg_temp.sid('x' || g || '@example.test'), 1, 'queued', g, '2028-03-01 11:59Z' from generate_series(1, 3) g;
create temp table rx as select pg_temp.rid('W-2028-02-28', 'x1@example.test') x1, pg_temp.rid('W-2028-02-28', 'x2@example.test') x2,
  pg_temp.rid('W-2028-02-28', 'x3@example.test') x3;
select is(jsonb_array_length(pg_temp.claim('W-2028-02-28', current_setting('nl.w1'))), 3, 'Amendment N3a-1 #3 claim three rows');
select pg_temp.store(x1, current_setting('nl.w1'), pg_temp.payload(x1)) || pg_temp.store(x2, current_setting('nl.w1'), pg_temp.payload(x2))
       || pg_temp.store(x3, current_setting('nl.w1'), pg_temp.payload(x3)) from rx;
select is(pg_temp.prep((select x1 from rx), current_setting('nl.w1')), 'go', 'Amendment N3a-1 #3 the 300th send is authorized (1/299 before it)');
select pg_temp.mark((select x1 from rx), current_setting('nl.w1'), 'sent');
select is((select count(*)::int from private.nl_sends where state = 'sent' and done_at > '2028-02-01Z'), 300, 'Amendment N3a-1 #3 ... 300 sends now');
select is(pg_temp.prep((select x2 from rx), current_setting('nl.w1')), 'send_off',
  'Amendment N3a-1 #3 the next authorization sees 1/300 (0.33%) -> refused like send_off; no complaint event in between');
select is((select st from (select pg_temp.st(x2) st from rx) z), 'queued', 'Amendment N3a-1 #3 ... the row waits queued');
select is((select string_agg(dedupe_key, ',') from private.nl_alerts where kind = 'complaints_stop' and dedupe_key like '%2028%'),
  'complaints_stop:2028-03-01', 'Amendment N3a-1 #3 ... the stop decision is recorded as complaints_stop:<date>');
select is(pg_temp.fin('W-2028-02-28'), '{"ok":false,"code":"pending"}'::jsonb, 'Amendment N3a-1 #3 finalize (rows still queued) -> pending');
select is((select send_on from private.nl_settings where id = 1), false, 'Amendment N3a-1 #3 ... and finalize applied send_on := false');
select is(pg_temp.prep((select x3 from rx), current_setting('nl.w1')), 'send_off', 'Amendment N3a-1 #3 no later ordinary send');
select is((select count(*)::int from private.nl_alerts where kind = 'complaints_stop' and dedupe_key like '%2028%'), 1,
  'Amendment N3a-1 #3 one alert (idempotent)');
delete from private.nl_issues where code in ('W-2028-02-21', 'W-2028-02-28');
delete from private.nl_subscribers where email in ('x1@example.test', 'x2@example.test', 'x3@example.test');
delete from private.nl_provider_events where svix_id = 'svx-cross-1';
select pg_temp.clock('2028-03-01 12:01:00Z');   -- the owner reopens after the stop (Amendment N3a-2 #2)
update private.nl_settings set send_on = true, other_senders_day = (select other_senders_day from cross_s) where id = 1;

-- Amendment N3a-2 #2: a complaint stop, once decided by a prepare, is persistent. 1 complaint at 299 sends (below the floor), then
-- 333 sends: the prepare decides the stop and refuses; the worker dies before finalize; an ambiguous row reconciles to sent (334:
-- 1/334 is now below 0.3%). The next invocation still sends nothing, the complaint check does not re-decide against the stop, and
-- the next cron tick turns send_on off. Only the owner's reopen (send_on false -> true) clears it; a stop decided again the same
-- UTC day re-arms the alert.
select pg_temp.clock('2028-05-01 12:00:00Z');
create temp table stop_s as select other_senders_day from private.nl_settings where id = 1;
update private.nl_settings set send_on = true, other_senders_day = 0 where id = 1;
insert into private.nl_worker (id, retention_day) values (1, '2028-05-01') on conflict (id) do update set retention_day = excluded.retention_day;
insert into private.nl_issues (kind, code, period_start, period_end, draft_at, lock_at, send_at, cutoff_at, fb_lock_at, fb_send_at, fb_cutoff_at, status)
  values ('weekly', 'W-2028-04-24', '2028-04-24', '2028-05-01', '2028-04-21Z', '2028-04-23Z', '2028-04-24 02:00Z', '2028-04-24 06:00Z',
          '2028-04-24 14:30Z', '2028-04-24 15:00Z', '2028-04-24 19:00Z', 'sent'),
         ('weekly', 'W-2028-05-01', '2028-05-01', '2028-05-08', '2028-04-28Z', '2028-05-01 11:00Z', '2028-05-01 11:59Z', '2028-05-01 16:00Z',
          '2028-05-02 11:30Z', '2028-05-02 12:00Z', '2028-05-02 16:00Z', 'sending');
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, done_at)
  select pg_temp.iid('W-2028-04-24'), null, 1, 'sent', g, '2028-04-24 03:00Z' from generate_series(1, 299) g;
select is(pg_temp.sv($$public.svc_nl_provider_event('svx-stop-1', 'email.complained', null, array['\x00fd'::bytea], null, null)$$), 'new',
  'Amendment N3a-2 #2 a complaint at 299 sends (below the floor)');
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, done_at)
  select pg_temp.iid('W-2028-04-24'), null, 1, 'sent', 1000 + g, '2028-04-24 03:00Z' from generate_series(1, 34) g;
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, done_at, provider_id)
  values (pg_temp.iid('W-2028-04-24'), null, 1, 'ambiguous', 2000, '2028-04-24 03:00Z', 'prov-stop-amb');
select pg_temp.mk_sub('y' || g || '@example.test') from generate_series(1, 4) g;
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, not_before)
  select pg_temp.iid('W-2028-05-01'), pg_temp.sid('y' || g || '@example.test'), 1, 'queued', g, '2028-05-01 11:59Z' from generate_series(1, 4) g;
create temp table ry as select pg_temp.rid('W-2028-05-01', 'y1@example.test') y1, pg_temp.rid('W-2028-05-01', 'y2@example.test') y2,
  pg_temp.rid('W-2028-05-01', 'y3@example.test') y3, pg_temp.rid('W-2028-05-01', 'y4@example.test') y4;
select is(jsonb_array_length(pg_temp.claim('W-2028-05-01', current_setting('nl.w1'))), 4, 'Amendment N3a-2 #2 claim four rows');
select pg_temp.store(y1, current_setting('nl.w1'), pg_temp.payload(y1)) || pg_temp.store(y2, current_setting('nl.w1'), pg_temp.payload(y2))
       || pg_temp.store(y3, current_setting('nl.w1'), pg_temp.payload(y3)) || pg_temp.store(y4, current_setting('nl.w1'), pg_temp.payload(y4)) from ry;
select is(pg_temp.prep((select y1 from ry), current_setting('nl.w1')), 'send_off', 'Amendment N3a-2 #2 1/333 (0.30%): the prepare decides the stop');
select is((select count(*)::int from private.nl_alerts where dedupe_key = 'complaints_stop:2028-05-01'), 1, 'Amendment N3a-2 #2 ... recorded');
select is((select send_on from private.nl_settings where id = 1), true, 'Amendment N3a-2 #2 ... send_on not yet applied (the worker dies here)');
-- the webhook reconciles the ambiguous row: 334 sends, 1/334 < 0.3%
select is(pg_temp.sv($$public.svc_nl_provider_event('svx-stop-2', 'email.delivered', null, '{}'::bytea[], 'prov-stop-amb', null)$$), 'new',
  'Amendment N3a-2 #2 a delivery webhook arrives');
update private.nl_sends set state = 'sent' where provider_id = 'prov-stop-amb';
select is((select count(*)::int from private.nl_sends where state = 'sent' and done_at > '2028-04-01Z'), 334, 'Amendment N3a-2 #2 ... 334 sends now');
select pg_temp.clock('2028-05-01 12:00:20Z');
select is(pg_temp.prep((select y2 from ry), current_setting('nl.w1')), 'send_off',
  'Amendment N3a-2 #2 the next invocation (1/334 now) still honors the recorded stop: no ordinary send');
select is((select st from (select pg_temp.st(y2) st from ry) z), 'queued', 'Amendment N3a-2 #2 ... the row waits queued');
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'Amendment N3a-2 #2 the next cron tick runs');
select is((select send_on from private.nl_settings where id = 1), false, 'Amendment N3a-2 #2 ... and applies send_on := false (no finalize needed)');
select is(pg_temp.prep((select y3 from ry), current_setting('nl.w1')), 'send_off', 'Amendment N3a-2 #2 ... still no ordinary send');
select is(pg_temp.x('postgres', 'select private.nl_complaint_check()'), 'OK', 'Amendment N3a-2 #2 the complaint check runs at 1/334');
select is((select count(*)::int || '|' || (select send_on from private.nl_settings where id = 1)::text from private.nl_alerts
            where dedupe_key = 'complaints_stop:2028-05-01'), '1|false', 'Amendment N3a-2 #2 ... and never clears the stop');
-- the owner reopens: the stop is cleared; 1/334 is below the stop rate, so sending resumes
select pg_temp.clock('2028-05-01 12:00:40Z');
update private.nl_settings set send_on = true where id = 1;
select is(pg_temp.v('postgres', '(select send_reopened_at from private.nl_settings where id = 1)'), ('2028-05-01 12:00:40Z'::timestamptz)::text,
  'Amendment N3a-2 #2 the owner''s reopen (send_on false -> true) is stamped');
select is(pg_temp.prep((select y3 from ry), current_setting('nl.w1')), 'go', 'Amendment N3a-2 #2 after the reopen the next row goes');
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'Amendment N3a-2 #2 a cron tick after the reopen');
select is((select send_on from private.nl_settings where id = 1), true, 'Amendment N3a-2 #2 ... leaves send_on on');
-- a second complaint the same UTC day: 2/334 -> the stop is decided again and its alert re-armed (new instant, unsent markers)
update private.nl_alerts set emailed_at = '2028-05-01 12:00:30Z', queued_at = '2028-05-01 12:00:30Z' where dedupe_key = 'complaints_stop:2028-05-01';
insert into private.nl_provider_events (svix_id, type, email_hashes, received_at, applied_at)
  values ('svx-stop-3', 'email.complained', array['\x00fc'::bytea], '2028-05-01 12:00:40Z', '2028-05-01 12:00:40Z');
select pg_temp.clock('2028-05-01 12:00:50Z');
select is(pg_temp.prep((select y4 from ry), current_setting('nl.w1')), 'send_off', 'Amendment N3a-2 #2 2/334 the same day -> stop decided again');
select is((select created_at::text || '|' || (emailed_at is null)::text || '|' || (queued_at is null)::text from private.nl_alerts
            where dedupe_key = 'complaints_stop:2028-05-01'), (('2028-05-01 12:00:50Z'::timestamptz)::text || '|true|true'),
  'Amendment N3a-2 #2 ... the same-day alert is re-armed (both channels notify again)');
delete from private.nl_issues where code in ('W-2028-04-24', 'W-2028-05-01');
delete from private.nl_subscribers where email like 'y_@example.test';
delete from private.nl_provider_events where svix_id like 'svx-stop-%';
select pg_temp.clock('2028-05-01 12:01:00Z');
update private.nl_settings set send_on = false where id = 1;
update private.nl_settings set send_on = true, other_senders_day = (select other_senders_day from stop_s) where id = 1;

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-19 retention of nl_sends (at 2027-04-15)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.clock('2027-04-15 12:00:00Z');
insert into private.nl_issues (kind, code, period_start, period_end, draft_at, lock_at, send_at, cutoff_at, fb_lock_at, fb_send_at, fb_cutoff_at, status)
  values ('weekly', 'W-2027-04-05', '2027-04-05', '2027-04-12', '2027-04-02Z', '2027-04-04Z', '2027-04-05 01:00Z', '2027-04-05 05:00Z',
          '2027-04-05 13:30Z', '2027-04-05 14:00Z', '2027-04-05 18:00Z', 'sent'),
         ('weekly', 'W-2027-01-12', '2027-01-12', '2027-01-19', '2027-01-09Z', '2027-01-11Z', '2027-01-15 11:59Z', '2027-01-15 15:00Z',
          '2027-01-16 13:30Z', '2027-01-16 14:00Z', '2027-01-16 18:00Z', 'sent'),
         ('weekly', 'W-2027-01-19', '2027-01-19', '2027-01-26', '2027-01-16Z', '2027-01-18Z', '2027-01-15 12:01Z', '2027-01-15 15:00Z',
          '2027-01-16 13:30Z', '2027-01-16 14:00Z', '2027-01-16 18:00Z', 'sent');
-- W-2027-01-12/19 periods are fixtures only (codes need a Monday-shaped label, not a real Monday)
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, payload_text, gate_ok_hash, done_at) values
  (pg_temp.iid('W-2027-04-05'), null, 1, 'sent', 1, '{"r":1}', '\x01', '2027-04-08 11:59Z'),          -- done 7 d + 1 min ago
  (pg_temp.iid('W-2027-04-05'), null, 1, 'sent', 2, '{"r":2}', '\x02', '2027-04-08 12:01Z'),          -- done 7 d − 1 min ago
  (pg_temp.iid('W-2027-04-05'), null, 1, 'queued', 3, '{"r":3}', '\x03', null),                       -- never finished, cutoff 10 d ago
  (pg_temp.iid('W-2027-01-12'), null, 1, 'sent', 1, null, null, '2027-01-15 12:00Z'),                 -- issue sent 90 d + 1 min ago
  (pg_temp.iid('W-2027-01-19'), null, 1, 'sent', 1, null, null, '2027-01-15 12:02Z');                 -- issue sent 90 d − 1 min ago
create temp table snaps19 as select count(*)::int n, coalesce(md5(string_agg(row_to_json(s)::text, '|' order by s.issue_id)), '-') h from private.nl_sent_snapshots s;
create temp table jour19 as select count(*)::int n from private.nl_pick_journal;
select is(pg_temp.x('postgres', 'select private.nl_retention_issues()'), 'OK', 'AC-N3-19 nl_retention_issues runs');
select is((select string_agg(ord || ':' || (payload_text is null)::text || (gate_ok_hash is null)::text, ',' order by ord) from private.nl_sends
            where issue_id = pg_temp.iid('W-2027-04-05')), '1:truetrue,2:falsefalse,3:truetrue',
  'AC-N3-19 payload (and hash) nulled 7 days after done_at, and 7 days after the cutoff for a row never finished');
select is((select count(*)::int from private.nl_sends where issue_id = pg_temp.iid('W-2027-01-12')), 0, 'AC-N3-19 rows deleted 90 days after the issue''s send');
select is((select count(*)::int from private.nl_sends where issue_id = pg_temp.iid('W-2027-01-19')), 1, 'AC-N3-19 ... and kept just before');
select is((select count(*)::int || '|' || coalesce(md5(string_agg(row_to_json(s)::text, '|' order by s.issue_id)), '-') from private.nl_sent_snapshots s),
  (select n || '|' || h from snaps19), 'AC-N3-19 sent snapshots kept unchanged');
select is((select count(*)::int from private.nl_pick_journal), (select n from jour19), 'AC-N3-19 the pick journal is kept');
select is(current_setting('nl.retention', true), 'off', 'AC-N3-19 the retention flag is off again');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-18 projection and supabase_pro (isolated at 2027-08-24: fresh subscribers only)
-- ---------------------------------------------------------------------------------------------------------------------
select pg_temp.clock('2027-08-24 12:00:00Z');
delete from private.nl_sends; delete from private.nl_outbox; delete from private.nl_challenges; delete from private.nl_subscribers;
delete from private.nl_alerts where kind = 'supabase_pro';
update private.nl_settings set limit_day = 100, limit_month = 3000, confirm_cap_day = 15, other_senders_day = 3, other_senders_month = 90 where id = 1;
delete from private.nl_mail_budget where class = 'report';
select pg_temp.mk_sub('m' || g || '@example.test', p_weekly => false, p_monthly => true) from generate_series(1, 62) g;
select pg_temp.mk_sub('w' || g || '@example.test', p_weekly => true, p_monthly => false) from generate_series(1, 61) g;
-- M-2027-09: send Wed 2027-08-25 18:00 PDT = Thu 2027-08-26 01:00Z; fallback Thu 19:00Z: both windows on the Thursday UTC date
select pg_temp.mk_issue('M-2027-09', 'monthly', '2027-09-01', '2027-10-01', '2027-08-26 01:00Z', '5 hours', '2027-08-26 19:00Z', '4 hours',
  array[1, 2, 3], array[1, 2, 3], array['A monthly pick line one.', 'A monthly pick line two.', 'A monthly pick line three.']);
-- W-2027-08-30: send Sun 2027-08-29 18:00 PDT = Mon 2027-08-30 01:00Z; fallback Mon 14:00Z
select pg_temp.mk_issue('W-2027-08-30', 'weekly', '2027-08-30', '2027-09-06', '2027-08-30 01:00Z', '4 hours', '2027-08-30 14:00Z', '4 hours',
  array[1, 2, 3], array[1, 2, 3], array['A weekly pick line one.', 'A weekly pick line two.', 'A weekly pick line three.']);
select pg_temp.mk_issue('W-2027-08-30-R1', 'weekly', '2027-08-30', '2027-09-06', '2027-08-30 01:00Z', '4 hours', '2027-08-30 01:00Z', '4 hours',
  array[1, 2, 3], array[1, 2, 3], array['A weekly pick line one.', 'A weekly pick line two.', 'A weekly pick line three.']);
create temp table bp as select private.nl_budget_projection() j;
select is((select d -> 'demand' from bp, jsonb_array_elements(j -> 'days') d where d ->> 'date' = '2027-08-26'), '80'::jsonb,
  'AC-N3-18 monthly audience 62 on the Thursday UTC date: 62 + 15 + 3 + 0 = 80 (primary and fallback counted once)');
select is((select d -> 'demand' from bp, jsonb_array_elements(j -> 'days') d where d ->> 'date' = '2027-08-30'), '79'::jsonb,
  'AC-N3-18 weekly audience 61 on the Monday UTC date -> 79 (the rehearsal copy is not counted)');
select is((select jsonb_agg(a ->> 'key' order by a ->> 'key') from bp, jsonb_array_elements(j -> 'alerts') a where a ->> 'kind' = 'budget'),
  '["budget:2027-08-26"]'::jsonb, 'AC-N3-18 alert budget:2027-08-26 only (Monday 79 < 80)');
select pg_temp.mk_sub('z' || g || '@example.test', p_prefs => false) from generate_series(1, 126) g;
select is((select count(*)::int from private.nl_subscribers where status = 'active'), 249, 'AC-N3-18 249 active');
select pg_temp.x('service_role', $$select public.svc_nl_subscribe('pro250@example.test', '{}'::jsonb, 'sheet', null, '\xa250'::bytea)$$);
select pg_temp.x('service_role', $$select public.svc_nl_confirm('\xa250'::bytea)$$);
select is((select count(*)::int from private.nl_alerts where kind = 'supabase_pro'), 1, 'AC-N3-18 249 -> 250 raises supabase_pro');
select pg_temp.x('service_role', $$select public.svc_nl_subscribe('pro251@example.test', '{}'::jsonb, 'sheet', null, '\xa251'::bytea)$$);
select pg_temp.x('service_role', $$select public.svc_nl_confirm('\xa251'::bytea)$$);
select is((select count(*)::int from private.nl_alerts where kind = 'supabase_pro'), 1, 'AC-N3-18 ... once');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N3-31 switch-on guards (SQL side of `newsletter open`)
-- ---------------------------------------------------------------------------------------------------------------------
update private.nl_settings set enroll_open = false, send_on = false, budget_senders_confirmed = false, content_note_accepted_at = null where id = 1;
select is(private.nl_set_switches(true, true, 'owner'), '{"ok":false,"code":"budget_unconfirmed"}'::jsonb, 'AC-N3-31 refused while budget_senders_confirmed is false');
select is(private.nl_set_settings('{"budget_senders_confirmed":true}'::jsonb, 'owner') ->> 'ok', 'true', 'AC-N3-31 budget senders confirmed');
select is(private.nl_set_switches(true, true, 'owner'), '{"ok":false,"code":"content_note"}'::jsonb, 'AC-N3-31 refused while the content note is not accepted');
select is((select enroll_open or send_on from private.nl_settings where id = 1), false, 'AC-N3-31 ... a refusal changes nothing');
select is(private.nl_set_settings('{"content_note_accepted_at":"2026-12-20"}'::jsonb, 'owner') ->> 'ok', 'true', 'AC-N3-31 content note accepted');
select is(private.nl_set_switches(true, true, 'owner'), '{"ok":true,"enroll_open":true,"send_on":true}'::jsonb, 'AC-N3-31 succeeds after both');

select * from finish();
rollback;
