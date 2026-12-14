-- Newsletter admin tab (#255, Spec_Newsletter_Admin §1.3). AC-NA-01..05 and AC-NA-11..35.
-- Synthetic *@example.test only. The file rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

-- Helpers copied from 44_newsletter.test.sql and extended for the staff-gate matrix.
create function pg_temp.ctx(p_ctx text) returns void language plpgsql as $$
declare v_claims jsonb;
begin
  if p_ctx = 'user' then
    v_claims := jsonb_build_object('sub', 'e1500000-0000-4000-a000-000000000002', 'role', 'authenticated',
      'is_anonymous', false, 'aal', 'aal2',
      'amr', '[{"method":"totp","timestamp":1791564301},{"method":"password","timestamp":1791564300}]'::jsonb);
  elsif p_ctx = 'admin' then
    v_claims := jsonb_build_object('sub', 'e1500000-0000-4000-a000-000000000001', 'role', 'authenticated',
      'is_anonymous', false, 'aal', 'aal2',
      'amr', '[{"method":"totp","timestamp":1791564301},{"method":"password","timestamp":1791564300}]'::jsonb);
  elsif p_ctx = 'admin_pw' then
    v_claims := jsonb_build_object('sub', 'e1500000-0000-4000-a000-000000000001', 'role', 'authenticated',
      'is_anonymous', false, 'aal', 'aal1', 'amr', '[{"method":"password","timestamp":1791564300}]'::jsonb);
  elsif p_ctx = 'admin_nototp' then
    v_claims := jsonb_build_object('sub', 'e1500000-0000-4000-a000-000000000001', 'role', 'authenticated',
      'is_anonymous', false, 'aal', 'aal2', 'amr', '[{"method":"password","timestamp":1791564300}]'::jsonb);
  elsif p_ctx = 'admin_otptotp' then
    v_claims := jsonb_build_object('sub', 'e1500000-0000-4000-a000-000000000001', 'role', 'authenticated',
      'is_anonymous', false, 'aal', 'aal2',
      'amr', '[{"method":"otp","timestamp":1791564301},{"method":"totp","timestamp":1791564300}]'::jsonb);
  elsif p_ctx = 'admin_stramr' then
    v_claims := jsonb_build_object('sub', 'e1500000-0000-4000-a000-000000000001', 'role', 'authenticated',
      'is_anonymous', false, 'aal', 'aal2', 'amr', '["password","totp"]'::jsonb);
  elsif p_ctx = 'admin_noanon' then
    v_claims := jsonb_build_object('sub', 'e1500000-0000-4000-a000-000000000001', 'role', 'authenticated',
      'is_anonymous', false, 'aal', 'aal2',
      'amr', '[{"method":"totp","timestamp":1791564301},{"method":"password","timestamp":1791564300}]'::jsonb) - 'is_anonymous';
  elsif p_ctx = 'admin_anon' then
    v_claims := jsonb_build_object('sub', 'e1500000-0000-4000-a000-000000000001', 'role', 'authenticated',
      'is_anonymous', true, 'aal', 'aal2',
      'amr', '[{"method":"totp","timestamp":1791564301},{"method":"password","timestamp":1791564300}]'::jsonb);
  elsif p_ctx in ('anon', 'service_role') then
    perform set_config('request.jwt.claims', jsonb_build_object('role', p_ctx)::text, true);
    perform set_config('role', p_ctx, true);
    return;
  else
    return;
  end if;
  perform set_config('request.jwt.claims', v_claims::text, true);
  perform set_config('role', 'authenticated', true);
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
create function pg_temp.t(p_expr text, p_desc text) returns text language sql as $$
  select is(pg_temp.q(p_expr), 'true', p_desc) $$;
create function pg_temp.jb(p_t text) returns jsonb language plpgsql as $$
begin return p_t::jsonb; exception when others then return null; end $$;
create function pg_temp.mk_admin() returns void language plpgsql as $$
begin
  insert into auth.users (id, aud, role, email)
    select ('e1500000-0000-4000-a000-00000000000' || n)::uuid, 'authenticated', 'authenticated', 'm1fx' || n || '@example.test'
      from generate_series(1, 2) n on conflict do nothing;
  insert into public.admins (user_id, note) values ('e1500000-0000-4000-a000-000000000001', 'm1 test') on conflict do nothing;
end $$;
create function pg_temp.fn_grantees(p_oid oid) returns text language sql as $$
  select coalesce(string_agg(g, ',' order by g), '') from (
    select distinct case when a.grantee = 0 then 'public' else a.grantee::regrole::text end as g
      from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     where p.oid = p_oid and a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner) s $$;
create function pg_temp.vm(p_ctx text, p_method text, p_expr text) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.method', coalesce(p_method, ''), true);
  r := pg_temp.v(p_ctx, p_expr);
  perform set_config('request.method', '', true);
  return r;
end $$;

-- Fixture. Clock is Sunday 2031-06-15 12:00 PDT.
set local nl.now = '2031-06-15 19:00:00+00';
set local nl.retention = 'on';
delete from private.nl_provider_events;
delete from private.nl_alerts;
delete from private.nl_outbox;
delete from private.nl_challenges;
delete from private.nl_issues;
delete from private.nl_subscribers;
delete from private.nl_suppressions;
delete from private.nl_consent_log;
delete from private.nl_mail_budget;
set local nl.retention = 'off';
update private.nl_settings
   set rehearsal_hashes = array[extensions.digest('na-rh@example.test', 'sha256')],
       enroll_open = true, send_on = true
 where id = 1;
insert into private.nl_worker (id) values (1) on conflict (id) do nothing;
select pg_temp.mk_admin();

insert into public.venues (id, name, normalized_name, town, address, area, lat, lng, geocoder, verified)
values ('a1590000-0000-4000-8000-000000000001', 'Na Test Hall', private.normalize_title('Na Test Hall'),
        'Truckee', '1 Na Test Ave, Truckee', 'truckee', 39.328, -120.183, 'admin', true)
on conflict (id) do nothing;

insert into public.events (id, region_id, slug, title, normalized_title, summary, starts_at, all_day, start_date, end_date,
  time_known, start_day, venue_id, area, status, published_at, price_kind, organizer_url, ticket_url)
select v.id, r.id, v.slug, v.title, private.normalize_title(v.title), 'Na fixture event ' || v.letter || '.',
       v.starts_at, v.all_day, v.start_date, v.end_date, v.time_known, v.start_day,
       'a1590000-0000-4000-8000-000000000001', 'truckee', 'published', '2031-06-01 12:00:00+00',
       v.price_kind, v.organizer_url, v.ticket_url
  from public.regions r
  cross join (values
    ('a1590000-0000-4000-8000-00000000000a'::uuid, 'na-ev-00000a', 'Na Test Event A', 'A', '2031-06-20 18:00:00+00'::timestamptz, false, null::date, null::date, true, '2031-06-20'::date, 'paid', 'https://example.test/na-a', null::text),
    ('a1590000-0000-4000-8000-00000000000b', 'na-ev-00000b', 'Na Test Event B', 'B', '2031-06-21 18:00:00+00', false, null, null, true, '2031-06-21', 'free', null, null),
    ('a1590000-0000-4000-8000-00000000000c', 'na-ev-00000c', 'Na Test Event C', 'C', '2031-06-22 00:00:00+00', true, '2031-06-22', '2031-06-23', false, '2031-06-22', 'paid', null, null),
    ('a1590000-0000-4000-8000-00000000000d', 'na-ev-00000d', 'Na Test Event D', 'D', '2031-06-23 18:00:00+00', false, null, null, true, '2031-06-23', 'paid', null, 'https://example.test/na-d')
  ) as v(id, slug, title, letter, starts_at, all_day, start_date, end_date, time_known, start_day, price_kind, organizer_url, ticket_url)
 where r.slug = 'truckee'
on conflict (id) do nothing;

insert into private.nl_subscribers (public_id, email, email_hash, status, token_version, wording_version, source, created_at,
  paused_until, last_delivered_at, rehearsal)
select v.public_id, v.email, extensions.digest(v.email, 'sha256'), v.status, 1, 'privacy-2026-12', 'sheet', v.created_at,
       v.paused_until, v.last_delivered_at, v.rehearsal
  from (values
    ('a1590000-0000-4000-a000-000000000001'::uuid, 'na-a1@example.test', 'active', '2031-06-01 12:00:00+00'::timestamptz, null::date, '2031-06-09 01:00:05+00'::timestamptz, false),
    ('a1590000-0000-4000-a000-000000000002', 'na-a2@example.test', 'active', '2031-06-02 12:00:00+00', '2031-06-14', null, false),
    ('a1590000-0000-4000-a000-000000000003', 'na-a3@example.test', 'active', '2031-06-03 12:00:00+00', null, null, false),
    ('a1590000-0000-4000-a000-000000000004', 'na-p1@example.test', 'active', '2031-06-04 12:00:00+00', '2031-06-15', null, false),
    ('a1590000-0000-4000-a000-000000000005', 'na-p2@example.test', 'active', '2031-06-05 12:00:00+00', '2031-07-01', null, false),
    ('a1590000-0000-4000-a000-000000000006', 'na_x1@example.test', 'pending', '2031-06-06 12:00:00+00', null, null, false),
    ('a1590000-0000-4000-a000-000000000007', 'na-u1@example.test', 'unsubscribed', '2031-06-07 12:00:00+00', null, null, false),
    ('a1590000-0000-4000-a000-000000000008', 'na-s1@example.test', 'suppressed', '2031-06-08 12:00:00+00', null, null, false),
    ('a1590000-0000-4000-a000-000000000009', 'na-t1@example.test', 'active', '2031-06-09 12:00:00+00', null, null, true),
    ('a1590000-0000-4000-a000-00000000000a', 'na-rh@example.test', 'active', '2031-06-10 12:00:00+00', null, null, false),
    ('a1590000-0000-4000-a000-00000000000b', 'naxx1@example.test', 'active', '2031-06-11 12:00:00+00', null, null, false),
    ('a1590000-0000-4000-a000-00000000000c', 'na-tie1@example.test', 'unsubscribed', '2031-05-01 12:00:00+00', null, null, false),
    ('a1590000-0000-4000-a000-00000000000d', 'na-tie2@example.test', 'unsubscribed', '2031-05-01 12:00:00+00', null, null, false)
  ) as v(public_id, email, status, created_at, paused_until, last_delivered_at, rehearsal);
insert into private.nl_subscribers (public_id, email, email_hash, status, token_version, wording_version, source, created_at, rehearsal)
values ('a1590000-0000-4000-a000-00000000000e', $em$na\b1@example.test$em$, extensions.digest($em$na\b1@example.test$em$, 'sha256'),
        'unsubscribed', 1, 'privacy-2026-12', 'sheet', '2031-04-01 12:00:00+00', true);

insert into private.nl_prefs (subscriber_id, weekly, monthly)
select s.id, v.weekly, v.monthly
  from (values
    ('na-a1@example.test', true, true),
    ('na-a2@example.test', true, false),
    ('na-p1@example.test', false, true),
    ('na-p2@example.test', false, false),
    ('na-u1@example.test', true, true),
    ('na-s1@example.test', true, true),
    ('na-t1@example.test', true, true),
    ('na-rh@example.test', true, true),
    ('naxx1@example.test', true, true),
    ('na-tie1@example.test', true, true),
    ('na-tie2@example.test', true, true),
    ($em$na\b1@example.test$em$, true, true)
  ) as v(email, weekly, monthly)
  join private.nl_subscribers s on s.email = v.email;

insert into private.nl_challenges (secret_hash, email_hash, intent, expires_at)
select extensions.digest('na-x1-secret', 'sha256'), extensions.digest('na_x1@example.test', 'sha256'),
       '{"kind":"subscribe","prefs":{"weekly":true,"monthly":false}}'::jsonb, '2031-06-20 12:00:00+00';
insert into private.nl_suppressions (email_hash, reason)
select extensions.digest('na-s1@example.test', 'sha256'), 'bounce';

insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
select extensions.digest(v.label || '@example.test', 'sha256'), v.action, 'privacy-2026-12', 'sheet', v.at
  from (values
    ('na-c1', 'grant', '2031-06-09 06:00:00+00'::timestamptz),
    ('na-c2', 'grant', '2031-06-09 08:00:00+00'),
    ('na-c3', 'regrant', '2031-06-10 12:00:00+00'),
    ('na-rh', 'grant', '2031-06-10 12:00:00+00'),
    ('na-c5', 'grant', '2031-03-01 12:00:00+00'),
    ('na-h1', 'revoke', '2031-06-03 12:00:00+00'),
    ('na-h1', 'revoke', '2031-06-04 12:00:00+00'),
    ('na-h2', 'revoke', '2031-06-03 12:00:00+00'),
    ('na-h2', 'undo', '2031-06-04 12:00:00+00'),
    ('na-h3', 'revoke', '2031-06-05 12:00:00+00'),
    ('na-h3', 'delete', '2031-06-05 13:00:00+00'),
    ('na-h5', 'revoke', '2031-06-03 12:00:00+00'),
    ('na-h5', 'regrant', '2031-06-06 12:00:00+00'),
    ('na-rh', 'revoke', '2031-06-03 12:00:00+00'),
    ('na-h4', 'revoke', '2031-06-10 12:00:00+00'),
    ('na-h6', 'revoke', '2031-06-12 01:00:00+00'),
    ('na-h7', 'revoke', '2031-06-08 12:00:00+00'),
    ('na-h7', 'undo', '2031-06-10 12:00:00+00')
  ) as v(label, action, at);

create function pg_temp.na_issue(p_code text, p_kind text, p_status text, p_stage text, p_skip text,
  p_start date, p_eff timestamptz, p_send timestamptz, p_fb timestamptz, p_draft timestamptz, p_mat timestamptz)
returns uuid language plpgsql as $$
declare v_id uuid; v_send timestamptz; v_fb timestamptz; v_end date;
begin
  v_send := coalesce(p_send, p_eff);
  v_fb := coalesce(p_fb, v_send + interval '13 hours');
  v_end := case when p_kind = 'monthly' then (p_start + interval '1 month')::date else p_start + 7 end;
  insert into private.nl_issues (kind, code, rehearsal, period_start, period_end, draft_at, stage,
    lock_at, send_at, cutoff_at, fb_lock_at, fb_send_at, fb_cutoff_at, status, skip_reason, materialized_at)
  values (p_kind, p_code, p_code ~ '-R', p_start, v_end, coalesce(p_draft, (p_start - 3)::timestamptz), p_stage,
    v_send - interval '1 hour', v_send, v_send + interval '4 hours',
    v_fb - interval '30 minutes', v_fb, v_fb + interval '4 hours', p_status, p_skip, p_mat)
  returning id into v_id;
  return v_id;
end $$;
select pg_temp.na_issue('M-2031-06', 'monthly', 'sending', 'primary', null, '2031-06-01', '2031-06-12 01:00:00+00', null, '2031-06-12 14:00:00+00', null, '2031-06-12 01:00:00+00');
select pg_temp.na_issue('W-2031-06-09', 'weekly', 'sent', 'primary', null, '2031-06-09', '2031-06-09 01:00:00+00', null, null, null, '2031-06-09 01:00:00+00');
select pg_temp.na_issue('W-2031-06-02', 'weekly', 'sent', 'primary', null, '2031-06-02', '2031-06-02 01:00:00+00', null, null, null, '2031-06-02 01:00:00+00');
select pg_temp.na_issue('M-2031-05', 'monthly', 'sent', 'primary', null, '2031-05-01', '2031-06-02 01:00:00+00', null, null, null, '2031-06-02 01:00:00+00');
select pg_temp.na_issue('W-2031-05-26', 'weekly', 'skipped', 'primary', 'content_gate', '2031-05-26', '2031-05-26 01:00:00+00', null, null, null, '2031-05-26 01:00:00+00');
select pg_temp.na_issue('W-2031-05-19', 'weekly', 'skipped', 'primary', 'thin', '2031-05-19', '2031-05-19 01:00:00+00', null, null, null, '2031-05-19 01:00:00+00');
select pg_temp.na_issue('W-2031-05-12', 'weekly', 'skipped', 'fallback', 'no_sweep', '2031-05-12', '2031-05-12 14:00:00+00', '2031-05-12 01:00:00+00', '2031-05-12 14:00:00+00', null, null);
select pg_temp.na_issue('W-2031-04-28', 'weekly', 'sent', 'primary', null, '2031-04-28', '2031-04-28 01:00:00+00', null, null, null, '2031-04-28 01:00:00+00');
select pg_temp.na_issue('W-2031-04-21', 'weekly', 'sent', 'primary', null, '2031-04-21', '2031-04-21 01:00:00+00', null, null, null, '2031-04-21 01:00:00+00');
select pg_temp.na_issue('W-2031-03-17', 'weekly', 'sent', 'primary', null, '2031-03-17', '2031-03-17 19:00:00+00', null, null, null, '2031-03-17 19:00:00+00');
select pg_temp.na_issue('W-2031-03-16', 'weekly', 'sent', 'primary', null, '2031-03-16', '2031-03-17 18:59:59+00', null, null, null, '2031-03-17 18:59:59+00');
select pg_temp.na_issue('W-2031-03-03', 'weekly', 'sent', 'primary', null, '2031-03-03', '2031-03-03 01:00:00+00', null, null, null, '2031-03-03 01:00:00+00');
select pg_temp.na_issue('W-2031-02-24', 'weekly', 'skipped', 'primary', 'thin', '2031-02-24', '2031-02-24 01:00:00+00', null, null, null, '2031-02-24 01:00:00+00');
select pg_temp.na_issue('W-2031-06-09-R1', 'weekly', 'sent', 'primary', null, '2031-06-09', '2031-06-09 00:30:00+00', null, null, null, '2031-06-09 00:30:00+00');
select pg_temp.na_issue('W-2031-06-16', 'weekly', 'planned', 'primary', null, '2031-06-16', '2031-06-16 01:00:00+00', null, '2031-06-16 14:00:00+00', '2031-06-14 11:30:00+00', null);
select pg_temp.na_issue('M-2031-07', 'monthly', 'proposed', 'fallback', null, '2031-07-01', '2031-07-02 19:00:00+00', '2031-07-02 01:00:00+00', '2031-07-02 19:00:00+00', null, null);
select pg_temp.na_issue('W-2031-06-23', 'weekly', 'locked', 'primary', null, '2031-06-23', '2031-06-23 01:00:00+00', null, null, null, null);

create temp table na_sid (label text primary key, id uuid);
create function pg_temp.na_send(p_label text, p_code text, p_email text, p_state text, p_err text, p_done timestamptz, p_ord int) returns void
language plpgsql as $$
declare v_sub uuid; v_id uuid;
begin
  if p_email is not null then select s.id into v_sub from private.nl_subscribers s where s.email = p_email; end if;
  insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, error_code, done_at)
  select i.id, v_sub, 1, p_state, p_ord, p_err, p_done from private.nl_issues i where i.code = p_code
  returning id into v_id;
  insert into na_sid values (p_label, v_id);
end $$;
select pg_temp.na_send('i14a', 'M-2031-06', 'na-a1@example.test', 'sent', null, null, 1);
select pg_temp.na_send('i14b', 'M-2031-06', 'na-a2@example.test', 'queued', null, null, 2);
select pg_temp.na_send('i1a', 'W-2031-06-09', 'na-a1@example.test', 'sent', null, null, 1);
select pg_temp.na_send('i1b', 'W-2031-06-09', 'na-a2@example.test', 'sent', null, null, 2);
select pg_temp.na_send('i1c', 'W-2031-06-09', 'na-a3@example.test', 'sent', null, null, 3);
select pg_temp.na_send('i1u', 'W-2031-06-09', 'naxx1@example.test', 'ambiguous', 'timeout', '2031-06-09 01:01:00+00', 4);
select pg_temp.na_send('i1f', 'W-2031-06-09', null, 'failed', 'http_500', '2031-06-09 01:01:00+00', 5);
select pg_temp.na_send('i1cap', 'W-2031-06-09', null, 'skipped_cap', null, null, 6);
select pg_temp.na_send('i1late', 'W-2031-06-09', null, 'skipped_late', null, null, 7);
select pg_temp.na_send('i2a', 'W-2031-06-02', 'na-u1@example.test', 'sent', null, null, 1);
select pg_temp.na_send('i2b', 'W-2031-06-02', 'na-p1@example.test', 'sent', null, null, 2);
select pg_temp.na_send('i15', 'M-2031-05', 'na-a3@example.test', 'sent', null, null, 1);
select pg_temp.na_send('i5a', 'W-2031-05-26', null, 'skipped_revoked', null, null, 1);
select pg_temp.na_send('i5b', 'W-2031-05-26', null, 'skipped_revoked', null, null, 2);
select pg_temp.na_send('i11', 'W-2031-04-28', 'na-p2@example.test', 'sent', null, null, 1);
select pg_temp.na_send('i12a', 'W-2031-04-21', null, 'ambiguous', 'timeout', '2031-04-21 01:01:00+00', 1);
select pg_temp.na_send('i12b', 'W-2031-04-21', null, 'ambiguous', 'timeout', '2031-04-21 01:01:00+00', 2);
select pg_temp.na_send('i8', 'W-2031-03-17', 'na-a1@example.test', 'sent', null, null, 1);
select pg_temp.na_send('i9', 'W-2031-03-16', 'na-a2@example.test', 'sent', null, null, 1);
select pg_temp.na_send('r1', 'W-2031-06-09-R1', 'na-t1@example.test', 'sent', null, null, 1);

insert into private.nl_provider_events (svix_id, type, bounce_kind, email_hashes, send_ref, received_at)
select v.svix, v.type, v.bounce, '{}'::bytea[], v.ref, v.at
  from (values
    ('na-i1-d1a', 'email.delivered', null::text, 'nl:' || (select id::text from na_sid where label = 'i1a'), '2031-06-09 01:02:00+00'::timestamptz),
    ('na-i1-d1b', 'email.delivered', null, 'nl:' || (select id::text from na_sid where label = 'i1a'), '2031-06-09 01:03:00+00'),
    ('na-i1-d2', 'email.delivered', null, 'nl:' || (select id::text from na_sid where label = 'i1b'), '2031-06-09 01:04:00+00'),
    ('na-i1-b3', 'email.bounced', 'permanent', 'nl:' || (select id::text from na_sid where label = 'i1c'), '2031-06-09 01:05:00+00'),
    ('na-i1-c2', 'email.complained', null, 'nl:' || (select id::text from na_sid where label = 'i1b'), '2031-06-09 01:06:00+00'),
    ('na-i1-ob', 'email.sent', null, 'ob:' || gen_random_uuid()::text, '2031-06-09 01:07:00+00'),
    ('na-i15-d', 'email.delivered', null, 'nl:' || (select id::text from na_sid where label = 'i15'), '2031-06-02 02:00:00+00'),
    ('na-i9-d', 'email.delivered', null, 'nl:' || (select id::text from na_sid where label = 'i9'), '2031-03-17 19:00:00+00')
  ) as v(svix, type, bounce, ref, at);

insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, score, reason)
select i.id, v.event_id, v.letter, v.rank, v.line, v.chosen_by, 'editorial', 10, 'Na fixture reason'
  from private.nl_issues i
  join (values
    ('W-2031-06-09', 'A', 1, 'a1590000-0000-4000-8000-00000000000a'::uuid, 'sql', 'Na sent pick line A.'),
    ('W-2031-06-09', 'B', 2, 'a1590000-0000-4000-8000-00000000000b', 'owner', 'Na sent pick line B.'),
    ('W-2031-06-09', 'C', 3, 'a1590000-0000-4000-8000-00000000000c', 'autopilot', 'Na sent pick line C.'),
    ('M-2031-07', 'A', 1, 'a1590000-0000-4000-8000-00000000000a', 'sql', 'Na live pick line A.'),
    ('M-2031-07', 'B', 2, 'a1590000-0000-4000-8000-00000000000b', 'owner', 'Na live pick line B.'),
    ('M-2031-07', 'C', 3, 'a1590000-0000-4000-8000-00000000000c', 'sql', 'Na live pick line C.')
  ) as v(code, letter, rank, event_id, chosen_by, line) on v.code = i.code;

insert into private.nl_sent_snapshots (issue_id, view, removed, materialized_at)
select i.id, jsonb_build_object('code', 'W-2031-06-09', 'picks', jsonb_build_array(
         jsonb_build_object('letter', 'A', 'title', 'Na Sent A', 'event_id', 'a1590000-0000-4000-8000-00000000000a',
           'free', false, 'headline', true, 'content_class', 'editorial', 'starts_at', '2031-06-20T18:00:00Z',
           'start_day', '2031-06-20', 'all_day', false, 'time_known', true, 'venue_name', 'Na Test Hall',
           'area_label', 'Truckee', 'url_class', 'organizer'),
         jsonb_build_object('letter', 'B', 'title', 'Na Sent B', 'event_id', 'a1590000-0000-4000-8000-00000000000d',
           'free', true, 'headline', false, 'content_class', 'editorial', 'starts_at', '2031-06-23T18:00:00Z',
           'start_day', '2031-06-23', 'all_day', false, 'time_known', true, 'venue_name', 'Na Test Hall',
           'area_label', 'Truckee', 'url_class', 'ticket'),
         jsonb_build_object('letter', 'C', 'title', 'Na Sent C', 'event_id', 'a1590000-0000-4000-8000-00000000000c',
           'free', false, 'headline', false, 'content_class', 'editorial', 'starts_at', '2031-06-22T00:00:00Z',
           'start_day', '2031-06-22', 'all_day', true, 'time_known', false, 'venue_name', 'Na Test Hall',
           'area_label', 'Truckee', 'url_class', 'site'))),
       '[]'::jsonb, '2031-06-09 01:00:00+00'
  from private.nl_issues i where i.code = 'W-2031-06-09';
insert into private.nl_lock_snapshots (issue_id, revision, picks, locked_at)
select i.id, 1, jsonb_build_array(
         jsonb_build_object('letter', 'A', 'event_id', 'a1590000-0000-4000-8000-00000000000a', 'headline', false),
         jsonb_build_object('letter', 'B', 'event_id', 'a1590000-0000-4000-8000-00000000000b', 'headline', false),
         jsonb_build_object('letter', 'C', 'event_id', 'a1590000-0000-4000-8000-00000000000c', 'headline', false),
         jsonb_build_object('letter', 'D', 'event_id', 'a1590000-0000-4000-8000-00000000000d', 'headline', false)),
       '2031-06-22 12:00:00+00'
  from private.nl_issues i where i.code = 'W-2031-06-23';

insert into private.nl_outbox (kind, state, error_code, done_at)
select v.kind, v.state, v.err, v.done
  from (values
    ('confirm', 'failed', 'http_422_validation_error', '2031-06-10 12:00:00+00'::timestamptz),
    ('confirm', 'failed', 'http_422_validation_error', '2031-06-12 08:41:00+00'),
    ('confirm', 'ambiguous', 'timeout', '2031-06-11 12:00:00+00'),
    ('confirm', 'failed', 'http_403', '2031-05-01 12:00:00+00')
  ) as v(kind, state, err, done);
insert into private.nl_provider_events (svix_id, type, email_hashes, send_ref, received_at, apply_error)
values ('na-apply-1', 'email.bounced', '{}', null, '2031-06-14 12:00:00+00', 'apply_failed');
insert into private.nl_provider_events (svix_id, type, email_hashes, send_ref, received_at)
select v.svix, 'email.sent', '{}', null, v.at
  from (values
    ('na-mail-d1', '2031-06-15 01:00:00+00'::timestamptz),
    ('na-mail-d2', '2031-06-15 02:00:00+00'),
    ('na-mail-m1', '2031-06-03 12:00:00+00'),
    ('na-mail-old', '2031-05-31 12:00:00+00')
  ) as v(svix, at);

insert into private.nl_alerts (dedupe_key, kind, detail, created_at)
select 'na-fill-' || lpad(g::text, 2, '0'), 'no_sweep', '{"code":"W-2031-06-02"}'::jsonb, '2031-06-01 12:00:00+00'
  from generate_series(1, 29) g;
insert into private.nl_alerts (dedupe_key, kind, detail, created_at)
values
  ('no_sweep:w-2031-05-12', 'no_sweep', '{"code":"W-2031-05-12","email":"x@example.test","to":"y@example.test","text":"free text","sqlstate":"23505"}'::jsonb, '2031-06-14 12:00:00+00'),
  ('issue_error:w-2031-06-09', 'issue_error', '{"step":"lock","sqlstate":"P0001","code":"na@example.test"}'::jsonb, '2031-06-14 13:00:00+00'),
  ('issue_done:w-2031-06-09', 'issue_done', '{"sent":3,"failed":{"nested":"z@example.test"},"ambiguous":1}'::jsonb, '2031-06-14 14:00:00+00'),
  ('budget:2031-06-16', 'budget', '{"text":"mail a@example.test","demand":90,"limit":100}'::jsonb, '2031-06-15 12:00:00+00'),
  ('odd:2031-06-15', 'Weird Kind!', '[1,2]'::jsonb, '2031-06-15 13:00:00+00');
update private.nl_worker
   set lease_until = '2031-06-15 19:02:00+00', retention_day = '2031-06-15', issues_retention_day = '2031-06-14'
 where id = 1;

select is((select count(*)::int from private.nl_subscribers), 14, 'AC-NA-11 fixture subscriber rows loaded');

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Catalog and gate (AC-NA-01..05)
-- ---------------------------------------------------------------------------------------------------------------------
select is(
  case when p.oid is null then 'missing function ' || s.sig
       when not p.prosecdef then 'not security definer'
       when p.provolatile::text is distinct from s.vol then 'volatility ' || p.provolatile::text
       when p.proconfig is distinct from (select q.proconfig from pg_proc q join pg_namespace ns on ns.oid = q.pronamespace
            where ns.nspname = 'public' and q.proname = 'admin_nl_stats') then 'proconfig ' || coalesce(p.proconfig::text, 'null')
       when l.lanname is distinct from 'plpgsql' then 'language ' || l.lanname
       when pg_get_userbyid(p.proowner) is distinct from 'postgres' then 'owner ' || pg_get_userbyid(p.proowner)
       when s.method and position('request.method' in p.prosrc) = 0 then 'missing request.method'
       when not s.method and position('request.method' in p.prosrc) > 0 then 'unexpected request.method'
       else 'ok' end,
  'ok', 'AC-NA-01 ' || s.sig)
  from (values
    ('public.admin_nl_overview(boolean)', 's', false),
    ('public.admin_nl_subscribers(text, text, boolean, text, integer)', 's', true),
    ('public.admin_nl_remove(uuid)', 'v', true),
    ('public.admin_nl_issues(boolean, text, integer)', 's', false),
    ('public.admin_nl_issue(text)', 's', false),
    ('public.admin_nl_health()', 's', false)
  ) as s(sig, vol, method)
  left join pg_proc p on p.oid = to_regprocedure(s.sig)
  left join pg_language l on l.oid = p.prolang;

select is(
  case when to_regprocedure(s.sig) is null then 'missing function ' || s.sig
       else pg_temp.fn_grantees(to_regprocedure(s.sig)) end,
  'authenticated', 'AC-NA-02 ' || s.sig || ' grantees are authenticated')
  from (values
    ('public.admin_nl_overview(boolean)'),
    ('public.admin_nl_subscribers(text, text, boolean, text, integer)'),
    ('public.admin_nl_remove(uuid)'),
    ('public.admin_nl_issues(boolean, text, integer)'),
    ('public.admin_nl_issue(text)'),
    ('public.admin_nl_health()')
  ) as s(sig);
select is(
  case when to_regprocedure(s.sig) is null then 'missing function ' || s.sig
       when has_function_privilege('anon', to_regprocedure(s.sig), 'EXECUTE')
         or has_function_privilege('public', to_regprocedure(s.sig), 'EXECUTE')
         or has_function_privilege('service_role', to_regprocedure(s.sig), 'EXECUTE') then 'granted'
       else 'ok' end,
  'ok', 'AC-NA-02 ' || s.sig || ' is not granted to anon, public or service_role')
  from (values
    ('public.admin_nl_overview(boolean)'),
    ('public.admin_nl_subscribers(text, text, boolean, text, integer)'),
    ('public.admin_nl_remove(uuid)'),
    ('public.admin_nl_issues(boolean, text, integer)'),
    ('public.admin_nl_issue(text)'),
    ('public.admin_nl_health()')
  ) as s(sig);

create function pg_temp.gate(p_sig text, p_ctx text, p_call text) returns text language plpgsql as $$
declare r text;
begin
  if to_regprocedure(p_sig) is null then return 'missing function ' || p_sig; end if;
  r := pg_temp.vm(p_ctx, 'POST', p_call);
  if p_ctx in ('anon', 'service_role') then
    if r like 'ERR:42501|%' then return 'ERR:42501'; end if;
    return r;
  elsif p_ctx = 'admin' then
    if r like 'ERR:%' then return r; end if;
    return 'ok';
  else
    if r like 'ERR:42501|forbidden%' then return 'ERR:42501|forbidden'; end if;
    return r;
  end if;
end $$;
select is(pg_temp.gate(s.sig, c.ctx, s.call), c.want, 'AC-NA-03 ' || s.name || ' as ' || c.ctx)
  from (values
    ('overview', 'public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)'),
    ('subscribers', 'public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)'),
    ('remove', 'public.admin_nl_remove(uuid)', $$public.admin_nl_remove('00000000-0000-4000-8000-000000000000'::uuid)$$),
    ('issues', 'public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 10)'),
    ('issue', 'public.admin_nl_issue(text)', $$public.admin_nl_issue('W-2031-06-09')$$),
    ('health', 'public.admin_nl_health()', 'public.admin_nl_health()')
  ) as s(name, sig, call)
  cross join (values
    ('anon', 'ERR:42501'),
    ('service_role', 'ERR:42501'),
    ('user', 'ERR:42501|forbidden'),
    ('admin_pw', 'ERR:42501|forbidden'),
    ('admin_nototp', 'ERR:42501|forbidden'),
    ('admin_otptotp', 'ERR:42501|forbidden'),
    ('admin_stramr', 'ERR:42501|forbidden'),
    ('admin_noanon', 'ERR:42501|forbidden'),
    ('admin_anon', 'ERR:42501|forbidden'),
    ('admin', 'ok')
  ) as c(ctx, want);

select is(
  case when to_regprocedure('public.admin_nl_remove(uuid)') is null then 'missing function public.admin_nl_remove(uuid)'
       when pg_temp.vm('user', 'POST', $$public.admin_nl_remove('a1590000-0000-4000-a000-000000000001'::uuid)$$) like 'ERR:42501|%' then 'ERR:42501'
       else pg_temp.vm('user', 'POST', $$public.admin_nl_remove('a1590000-0000-4000-a000-000000000001'::uuid)$$) end,
  'ERR:42501', 'AC-NA-04 user remove is 42501');
select is((select count(*)::int from private.nl_subscribers where email = 'na-a1@example.test'), 1, 'AC-NA-04 na-a1 still exists');
select is((select count(*)::int from private.nl_consent_log where action = 'delete'), 1, 'AC-NA-04 consent delete count unchanged');
select is(
  case when to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null
       then 'missing function public.admin_nl_subscribers(text, text, boolean, text, integer)'
       else pg_temp.vm('user', 'GET', 'public.admin_nl_subscribers(null, null, false, null, 25)') end,
  'ERR:42501|forbidden|', 'AC-NA-04 user GET subscribers is forbidden before the method check');
select is(
  case when to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null
       then 'missing function public.admin_nl_subscribers(text, text, boolean, text, integer)'
       else pg_temp.vm('user', 'POST', format('public.admin_nl_subscribers(%L, null, false, null, 25)', repeat('q', 300))) end,
  'ERR:42501|forbidden|', 'AC-NA-04 user 300-character query is forbidden');
select is(
  case when to_regprocedure('public.admin_nl_issues(boolean, text, integer)') is null
       then 'missing function public.admin_nl_issues(boolean, text, integer)'
       else pg_temp.vm('user', 'POST', $$public.admin_nl_issues(false, 'nope', 10)$$) end,
  'ERR:42501|forbidden|', 'AC-NA-04 user bad issues cursor is forbidden');

select is(
  case when to_regprocedure(s.sig) is null then 'missing function ' || s.sig
       else pg_temp.vm('admin', s.method, s.call) end,
  s.want, 'AC-NA-05 ' || s.label)
  from (values
    ('subscribers GET', 'public.admin_nl_subscribers(text, text, boolean, text, integer)', 'GET', 'public.admin_nl_subscribers(null, null, false, null, 25)', 'ERR:42501|post_only|'),
    ('subscribers HEAD', 'public.admin_nl_subscribers(text, text, boolean, text, integer)', 'HEAD', 'public.admin_nl_subscribers(null, null, false, null, 25)', 'ERR:42501|post_only|'),
    ('remove GET', 'public.admin_nl_remove(uuid)', 'GET', $$public.admin_nl_remove('a1590000-0000-4000-a000-000000000001'::uuid)$$, 'ERR:42501|post_only|'),
    ('remove HEAD', 'public.admin_nl_remove(uuid)', 'HEAD', $$public.admin_nl_remove('a1590000-0000-4000-a000-000000000001'::uuid)$$, 'ERR:42501|post_only|')
  ) as s(label, sig, method, call, want);
select is((select count(*)::int from private.nl_subscribers where email = 'na-a1@example.test'), 1, 'AC-NA-05 na-a1 still exists after GET and HEAD');
select ok(
  case when to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null then false
       else pg_temp.vm('admin', 'POST', 'public.admin_nl_subscribers(null, null, false, null, 25)') not like 'ERR:%'
        and pg_temp.vm('admin', '', 'public.admin_nl_subscribers(null, null, false, null, 25)') not like 'ERR:%' end,
  'AC-NA-05 POST and an unset method answer subscribers');
select ok(
  case when to_regprocedure('public.admin_nl_overview(boolean)') is null then false
       else pg_temp.vm('admin', 'GET', 'public.admin_nl_overview(false)') not like 'ERR:%'
        and pg_temp.vm('admin', 'GET', 'public.admin_nl_issues(false, null, 10)') not like 'ERR:%'
        and pg_temp.vm('admin', 'GET', $$public.admin_nl_issue('W-2031-06-09')$$) not like 'ERR:%'
        and pg_temp.vm('admin', 'GET', 'public.admin_nl_health()') not like 'ERR:%' end,
  'AC-NA-05 the four unguarded functions answer under GET');

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Read-only fixture assertions
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.adm(p_sig text, p_expr text) returns text language plpgsql as $$
begin
  if to_regprocedure(p_sig) is null then return 'missing function ' || p_sig; end if;
  return pg_temp.vm('admin', 'POST', p_expr);
end $$;
create function pg_temp.j(p_sig text, p_expr text, p_path text[]) returns text language plpgsql as $$
declare r text;
begin
  r := pg_temp.adm(p_sig, p_expr);
  if r like 'missing function %' or r like 'ERR:%' then return r; end if;
  return coalesce(r::jsonb #>> p_path, '<null>');
end $$;
create function pg_temp.alen(p_sig text, p_expr text, p_path text) returns text language plpgsql as $$
declare r text;
begin
  r := pg_temp.adm(p_sig, p_expr);
  if r not like '{%' then return r; end if;
  return jsonb_array_length(r::jsonb -> p_path)::text;
end $$;

select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['counts','active']), '4', 'AC-NA-11 counts.active is 4');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['counts','paused']), '2', 'AC-NA-11 counts.paused is 2');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['counts','pending']), '1', 'AC-NA-11 counts.pending is 1');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['counts','unsubscribed']), '3', 'AC-NA-11 counts.unsubscribed is 3');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['counts','suppressed']), '1', 'AC-NA-11 counts.suppressed is 1');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(true)', array['counts','active']), '6', 'AC-NA-11 include_tests active is 6');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(true)', array['counts','unsubscribed']), '4', 'AC-NA-11 include_tests unsubscribed is 4');
select pg_temp.t($$(select (select sum(v::int) from jsonb_each_text(pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)')::jsonb -> 'counts') t(k, v)) = 11)$$,
  'AC-NA-11 the five non-test counts sum to 11');

select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['cadence','both']), '3', 'AC-NA-12 cadence.both is 3');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['cadence','weekly_only']), '1', 'AC-NA-12 cadence.weekly_only is 1');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['cadence','monthly_only']), '1', 'AC-NA-12 cadence.monthly_only is 1');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['cadence','neither']), '1', 'AC-NA-12 cadence.neither is 1');

select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['weekly_signups','0','week_start']), '2031-03-24', 'AC-NA-13 first week is 2031-03-24');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['weekly_signups','11','week_start']), '2031-06-09', 'AC-NA-13 last week is 2031-06-09');
select is((select coalesce(sum((w ->> 'n')::int), -1)::text from jsonb_array_elements(
            case when pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)') like '{%'
                 then pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)')::jsonb -> 'weekly_signups'
                 else '[]'::jsonb end) w),
  '4', 'AC-NA-13 signup rows outside the two named weeks are zero');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_overview(boolean)') is null then false else (
    select count(*) = 12 and bool_and(extract(isodow from (w ->> 'week_start')::date) = 1)
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)')::jsonb -> 'weekly_signups') w
  ) end)$$, 'AC-NA-13 twelve Monday weeks');
select is((select coalesce((w ->> 'n')::int, -1) from jsonb_array_elements(
            case when pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)') like '{%'
                 then pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)')::jsonb -> 'weekly_signups'
                 else '[]'::jsonb end) w where w ->> 'week_start' = '2031-06-02'),
  2, 'AC-NA-13 week 2031-06-02 n is 2');
select is((select coalesce((w ->> 'n')::int, -1) from jsonb_array_elements(
            case when pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)') like '{%'
                 then pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)')::jsonb -> 'weekly_signups'
                 else '[]'::jsonb end) w where w ->> 'week_start' = '2031-06-09'),
  2, 'AC-NA-13 week 2031-06-09 n is 2');
select is((select coalesce((w ->> 'n')::int, -1) from jsonb_array_elements(
            case when pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(true)') like '{%'
                 then pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(true)')::jsonb -> 'weekly_signups'
                 else '[]'::jsonb end) w where w ->> 'week_start' = '2031-06-09'),
  3, 'AC-NA-13 include_tests week 2031-06-09 n is 3');

select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['switches','enroll_open']), 'true', 'AC-NA-14 enroll_open is true');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['switches','send_on']), 'true', 'AC-NA-14 send_on is true');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['next','code']), 'W-2031-06-16', 'AC-NA-14 next code is W-2031-06-16');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['next','kind']), 'weekly', 'AC-NA-14 next kind is weekly');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['next','send_at']), '2031-06-16T01:00:00Z', 'AC-NA-14 next send_at ignores the sending issue');

select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','0','email']), 'naxx1@example.test', 'AC-NA-15 first row is naxx1');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null then false else (
    select string_agg(r ->> 'email', ',' order by ord) = 'naxx1@example.test,na-s1@example.test,na-u1@example.test,na_x1@example.test,na-p2@example.test,na-p1@example.test,na-a3@example.test,na-a2@example.test,na-a1@example.test,na-tie2@example.test,na-tie1@example.test'
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)')::jsonb -> 'rows') with ordinality t(r, ord)
  ) end)$$, 'AC-NA-15 non-test order is newest first');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','4','status']), 'paused', 'AC-NA-15 na-p2 is paused');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','5','status']), 'paused', 'AC-NA-15 na-p1 is paused');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','5','paused_until']), '2031-06-15', 'AC-NA-15 na-p1 paused_until is 2031-06-15');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','7','status']), 'active', 'AC-NA-15 na-a2 is active');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','6','weekly']), 'true', 'AC-NA-15 na-a3 weekly defaults true');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','6','monthly']), 'true', 'AC-NA-15 na-a3 monthly defaults true');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','4','weekly']), 'false', 'AC-NA-15 na-p2 weekly is false');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','4','monthly']), 'false', 'AC-NA-15 na-p2 monthly is false');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','3','weekly']), 'true', 'AC-NA-15 na_x1 weekly comes from the challenge');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','3','monthly']), 'false', 'AC-NA-15 na_x1 monthly comes from the challenge');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','1','block_reason']), 'bounce', 'AC-NA-15 na-s1 block_reason is bounce');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)', array['rows','8','last_accepted_at']), '2031-06-09T01:00:05Z', 'AC-NA-15 na-a1 last_accepted_at');
select pg_temp.t($$(select (select jsonb_agg(k order by k) from jsonb_object_keys(pg_temp.adm('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)')::jsonb) k)
    = '["as_of","counts","next_cursor","rows"]'::jsonb)$$,
  'AC-NA-15 subscriber page keys are exact');
select pg_temp.t($$(select bool_and((select jsonb_agg(k order by k) from jsonb_object_keys(r) k)
      = '["block_reason","confirmed_at","email","last_accepted_at","monthly","paused_until","public_id","signed_up_at","source","status","test","weekly"]'::jsonb)
    from jsonb_array_elements(pg_temp.adm('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)')::jsonb -> 'rows') r)$$,
  'AC-NA-15 every subscriber row has the exact 12 keys');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null then false else (
    select bool_and((r ->> 'test')::boolean) from jsonb_array_elements(pg_temp.adm('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, true, null, 25)')::jsonb -> 'rows') r
     where r ->> 'email' in ('na-t1@example.test', 'na-rh@example.test')
  ) end)$$, 'AC-NA-15 na-t1 and na-rh are test rows');

select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', $$public.admin_nl_subscribers('na_x', null, false, null, 25)$$, array['rows','0','email']), 'na_x1@example.test', 'AC-NA-16 query na_x finds na_x1');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', $$public.admin_nl_subscribers('na_x', null, false, null, 25)$$, array['rows','1','email']), '<null>', 'AC-NA-16 query na_x is one row');
select pg_temp.t($t$(select case when to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null then false else (
    select string_agg(r ->> 'email', ',' order by r ->> 'email') = 'na-a1@example.test,na-a2@example.test,na-a3@example.test'
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_subscribers(text, text, boolean, text, integer)', $$public.admin_nl_subscribers('NA-A', null, false, null, 25)$$)::jsonb -> 'rows') r
  ) end)$t$, 'AC-NA-16 query NA-A finds the three na-a rows');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', $$public.admin_nl_subscribers('%', null, false, null, 25)$$, array['rows','0','email']), '<null>', 'AC-NA-16 a percent query matches nothing');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', $$public.admin_nl_subscribers('a\b', null, true, null, 25)$$, array['rows','0','email']), $em$na\b1@example.test$em$, 'AC-NA-16 a backslash query finds the literal address');
select is(pg_temp.alen('public.admin_nl_subscribers(text, text, boolean, text, integer)', $$public.admin_nl_subscribers('  ', null, false, null, 25)$$, 'rows'),
  '11', 'AC-NA-16 a blank query is unfiltered');
select ok(case when to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null then false
  else pg_temp.vm('admin', 'POST', format('public.admin_nl_subscribers(%L, null, false, null, 25)', repeat('a', 254))) not like 'ERR:%' end,
  'AC-NA-16 254 characters is accepted');
select ok(case when to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null then false
  else pg_temp.vm('admin', 'POST', format('public.admin_nl_subscribers(%L, null, false, null, 25)', '  ' || repeat('b', 254))) not like 'ERR:%' end,
  'AC-NA-16 254 characters after trimming is accepted');
select is(case when to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null
  then 'missing function public.admin_nl_subscribers(text, text, boolean, text, integer)'
  else pg_temp.vm('admin', 'POST', format('public.admin_nl_subscribers(%L, null, false, null, 25)', repeat('c', 255))) end,
  'ERR:22023|invalid_input|query', 'AC-NA-16 255 characters is invalid_input query');
select ok(case when to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null then false else
  position(repeat('c', 255) in pg_temp.vm('admin', 'POST', format('public.admin_nl_subscribers(%L, null, false, null, 25)', repeat('c', 255)))) = 0 end,
  'AC-NA-16 the query error does not contain the query');

select is(pg_temp.alen('public.admin_nl_subscribers(text, text, boolean, text, integer)', $$public.admin_nl_subscribers(null, 'active', false, null, 25)$$, 'rows'),
  '4', 'AC-NA-17 status active is 4 rows');
select is(pg_temp.alen('public.admin_nl_subscribers(text, text, boolean, text, integer)', $$public.admin_nl_subscribers(null, 'paused', false, null, 25)$$, 'rows'),
  '2', 'AC-NA-17 status paused is 2 rows');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', $$public.admin_nl_subscribers(null, 'pending', false, null, 25)$$, array['rows','0','email']), 'na_x1@example.test', 'AC-NA-17 status pending is na_x1');
select is(pg_temp.alen('public.admin_nl_subscribers(text, text, boolean, text, integer)', $$public.admin_nl_subscribers(null, 'unsubscribed', false, null, 25)$$, 'rows'),
  '3', 'AC-NA-17 status unsubscribed is 3 rows');
select is(pg_temp.j('public.admin_nl_subscribers(text, text, boolean, text, integer)', $$public.admin_nl_subscribers(null, 'suppressed', false, null, 25)$$, array['rows','0','email']), 'na-s1@example.test', 'AC-NA-17 status suppressed is na-s1');
select is(pg_temp.vm('admin', 'POST', $$public.admin_nl_subscribers(null, 'bogus', false, null, 25)$$),
  'ERR:22023|invalid_input|status',
  'AC-NA-17 bogus status is invalid_input');

create function pg_temp.walk_subs(p_limit int) returns text language plpgsql as $$
declare cur text; r text; emails text := ''; n int := 0; piece text;
begin
  if to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null then
    return 'missing function public.admin_nl_subscribers(text, text, boolean, text, integer)';
  end if;
  loop
    r := pg_temp.vm('admin', 'POST', format('public.admin_nl_subscribers(null, null, false, %L, %s)', cur, p_limit));
    if r like 'ERR:%' or r like 'missing function %' then return r; end if;
    select string_agg(x ->> 'email', ',' order by ord) into piece from jsonb_array_elements(r::jsonb -> 'rows') with ordinality t(x, ord);
    emails := emails || case when emails = '' or piece is null then coalesce(piece, '') else ',' || piece end;
    cur := r::jsonb ->> 'next_cursor';
    n := n + 1;
    exit when cur is null or n > 20;
  end loop;
  return emails;
end $$;
select is(pg_temp.walk_subs(2),
  'naxx1@example.test,na-s1@example.test,na-u1@example.test,na_x1@example.test,na-p2@example.test,na-p1@example.test,na-a3@example.test,na-a2@example.test,na-a1@example.test,na-tie2@example.test,na-tie1@example.test',
  'AC-NA-18 limit 2 pages every non-test row once');
select is(pg_temp.alen('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 0)', 'rows'),
  '1', 'AC-NA-18 limit 0 clamps to 1');
select is(pg_temp.alen('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 500)', 'rows'),
  '11', 'AC-NA-18 limit 500 clamps to the 11 non-test rows');
select is(pg_temp.alen('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, null)', 'rows'),
  '11', 'AC-NA-18 a null limit uses the default page');
select is(pg_temp.vm('admin', 'POST', $$public.admin_nl_subscribers(null, null, false, 'nope', 25)$$),
  'ERR:22023|invalid_input|cursor',
  'AC-NA-18 cursor nope is invalid_input');
select is(pg_temp.vm('admin', 'POST', $$public.admin_nl_subscribers(null, null, false, '2031-02-30T00:00:00.000000Z|a1590000-0000-4000-a000-000000000001', 25)$$),
  'ERR:22023|invalid_input|cursor',
  'AC-NA-18 an impossible cursor date is invalid_input');

select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null
  or to_regprocedure('public.admin_nl_overview(boolean)') is null then false else (
    with s as (select pg_temp.adm('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)')::jsonb c),
         o as (select pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)')::jsonb c),
         st as (select pg_temp.adm('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, true, null, 25)')::jsonb c),
         ot as (select pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(true)')::jsonb c)
    select (s.c -> 'counts' ->> 'all')::int = 11
       and ((s.c -> 'counts') - 'all') = (o.c -> 'counts')
       and (st.c -> 'counts' ->> 'all')::int = (select sum(v::int) from jsonb_each_text(ot.c -> 'counts') t(k, v))
       and ((st.c -> 'counts') - 'all') = (ot.c -> 'counts')
      from s, o, st, ot) end)$$, 'AC-NA-19 subscriber counts match the overview for both test settings and all is their sum');

select is((select string_agg(u ->> 'code', ',' order by ord) from jsonb_array_elements(
    case when pg_temp.adm('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)') like '{%'
         then pg_temp.adm('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)')::jsonb -> 'upcoming' else '[]'::jsonb end) with ordinality t(u, ord)),
  'W-2031-06-16,W-2031-06-23,M-2031-07',
  'AC-NA-24 upcoming order is U1, U3, U2');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['upcoming','0','fb_send_at']), '2031-06-16T14:00:00Z', 'AC-NA-24 U1 fb_send_at');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['upcoming','0','picks_count']), '0', 'AC-NA-24 U1 picks_count is 0');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['upcoming','2','stage']), 'fallback', 'AC-NA-24 U2 stage is fallback');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['upcoming','2','send_at']), '2031-07-02T19:00:00Z', 'AC-NA-24 U2 send_at is the fallback send');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['upcoming','2','fb_send_at']), '<null>', 'AC-NA-24 U2 fb_send_at is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['upcoming','2','picks_count']), '3', 'AC-NA-24 U2 picks_count is 3');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['upcoming','1','status']), 'locked', 'AC-NA-24 U3 is locked');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['upcoming','1','picks_count']), '4', 'AC-NA-24 U3 picks_count is 4');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_issues(boolean, text, integer)') is null then false else (
    select bool_and((select count(*) from jsonb_object_keys(u)) = 12)
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)')::jsonb -> 'upcoming') u
  ) end)$$, 'AC-NA-24 each upcoming element has 12 keys');

select is((select string_agg(h ->> 'code', ',' order by ord) from jsonb_array_elements(
    case when pg_temp.adm('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)') like '{%'
         then pg_temp.adm('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)')::jsonb -> 'history' else '[]'::jsonb end) with ordinality t(h, ord)),
  'M-2031-06,W-2031-06-09,W-2031-06-02,M-2031-05,W-2031-05-26,W-2031-05-19,W-2031-05-12,W-2031-04-28,W-2031-04-21,W-2031-03-17,W-2031-03-16,W-2031-03-03,W-2031-02-24',
  'AC-NA-25 history order');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_issues(boolean, text, integer)') is null then false else
    position('W-2031-06-09-R1' in pg_temp.adm('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)')) = 0
    and position('W-2031-06-09-R1' in pg_temp.adm('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(true, null, 20)')) > 0 end)$$,
  'AC-NA-25 R1 appears only when tests are included');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','0','outcome','accepted']), '1', 'AC-NA-25 I14 accepted is 1');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','0','outcome','in_flight']), '1', 'AC-NA-25 I14 in_flight is 1');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','1','outcome','accepted']), '3', 'AC-NA-25 I1 accepted is 3');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','1','outcome','unknown']), '1', 'AC-NA-25 I1 unknown is 1');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','1','outcome','failed']), '1', 'AC-NA-25 I1 failed is 1');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','1','outcome','skipped']), '2', 'AC-NA-25 I1 skipped is 2');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','4','outcome','skipped']), '2', 'AC-NA-25 I5 skipped is 2');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','8','outcome','unknown']), '2', 'AC-NA-25 I12 unknown is 2');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','5','in_horizon']), 'true', 'AC-NA-25 I6 is in horizon');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','5','outcome']), '<null>', 'AC-NA-25 I6 outcome is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','5','delivery']), '<null>', 'AC-NA-25 I6 delivery is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','5','unsub_estimate']), '<null>', 'AC-NA-25 I6 unsub_estimate is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','6','outcome']), '<null>', 'AC-NA-25 I7 outcome is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','6','delivery']), '<null>', 'AC-NA-25 I7 delivery is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','6','unsub_estimate']), '<null>', 'AC-NA-25 I7 unsub_estimate is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','4','unsub_estimate']), '<null>', 'AC-NA-25 I5 skipped unsub_estimate is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','6','send_at']), '2031-05-12T14:00:00Z', 'AC-NA-25 I7 send_at is the fallback send');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','9','in_horizon']), 'true', 'AC-NA-25 I8 is in horizon');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','10','in_horizon']), 'false', 'AC-NA-25 I9 is outside the horizon');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','10','outcome']), '<null>', 'AC-NA-25 I9 outcome is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','10','delivery']), '<null>', 'AC-NA-25 I9 delivery is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','10','unsub_estimate']), '<null>', 'AC-NA-25 I9 unsub_estimate is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','11','outcome']), '<null>', 'AC-NA-25 I10 outcome is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','11','delivery']), '<null>', 'AC-NA-25 I10 delivery is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','11','unsub_estimate']), '<null>', 'AC-NA-25 I10 unsub_estimate is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','12','outcome']), '<null>', 'AC-NA-25 I13 outcome is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','12','delivery']), '<null>', 'AC-NA-25 I13 delivery is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','12','unsub_estimate']), '<null>', 'AC-NA-25 I13 unsub_estimate is null');

select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','1','delivery','delivered']), '2', 'AC-NA-26 I1 delivered is 2');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','1','delivery','bounced']), '1', 'AC-NA-26 I1 bounced is 1');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','1','delivery','complained']), '1', 'AC-NA-26 I1 complained is 1');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','1','delivery','reports']), 'some', 'AC-NA-26 I1 reports some');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','3','delivery','delivered']), '1', 'AC-NA-26 I15 delivered is 1');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','3','delivery','reports']), 'some', 'AC-NA-26 I15 reports some');

select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','2','delivery','reports']), 'none_yet', 'AC-NA-27 I2 reports none_yet');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','7','delivery','reports']), 'none_yet', 'AC-NA-27 I11 reports none_yet');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','0','delivery','reports']), 'none_yet', 'AC-NA-27 I14 reports none_yet');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','8','delivery','reports']), 'none_yet', 'AC-NA-27 I12 reports none_yet');

select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','2','unsub_estimate','n']), '3', 'AC-NA-28 I2 unsub n is 3');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','2','unsub_estimate','until_code']), 'W-2031-06-09', 'AC-NA-28 I2 until_code');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','3','unsub_estimate','n']), '0', 'AC-NA-28 I15 unsub n is 0');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','3','unsub_estimate','until_code']), 'W-2031-06-02', 'AC-NA-28 I15 until_code');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','1','unsub_estimate','n']), '1', 'AC-NA-28 I1 unsub n is 1');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','1','unsub_estimate','until_code']), 'M-2031-06', 'AC-NA-28 I1 until_code');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','8','unsub_estimate','n']), '0', 'AC-NA-28 I12 unsub n is 0');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','8','unsub_estimate','until_code']), 'W-2031-04-28', 'AC-NA-28 I12 until_code');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','0','unsub_estimate']), '<null>', 'AC-NA-28 I14 unsub_estimate is null');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(true, null, 20)', array['history','2','unsub_estimate']), '<null>', 'AC-NA-28 R1 unsub_estimate is null');

create function pg_temp.walk_issues() returns text language plpgsql as $$
declare cur text; r text; codes text := ''; n int := 0; piece text;
begin
  if to_regprocedure('public.admin_nl_issues(boolean, text, integer)') is null then
    return 'missing function public.admin_nl_issues(boolean, text, integer)';
  end if;
  loop
    r := pg_temp.vm('admin', 'POST', format('public.admin_nl_issues(false, %L, 3)', cur));
    if r like 'ERR:%' then return r; end if;
    select string_agg(x ->> 'code', ',' order by ord) into piece from jsonb_array_elements(r::jsonb -> 'history') with ordinality t(x, ord);
    codes := codes || case when codes = '' or piece is null then coalesce(piece, '') else ',' || piece end;
    cur := r::jsonb ->> 'next_cursor';
    n := n + 1;
    exit when cur is null or n > 20;
  end loop;
  return codes;
end $$;
select is(pg_temp.walk_issues(),
  'M-2031-06,W-2031-06-09,W-2031-06-02,M-2031-05,W-2031-05-26,W-2031-05-19,W-2031-05-12,W-2031-04-28,W-2031-04-21,W-2031-03-17,W-2031-03-16,W-2031-03-03,W-2031-02-24',
  'AC-NA-29 limit 3 pages the 13 history issues once');
select is(pg_temp.alen('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 0)', 'history'),
  '1', 'AC-NA-29 limit 0 clamps to 1');
select ok(case when to_regprocedure('public.admin_nl_issues(boolean, text, integer)') is null then false else
  jsonb_array_length(pg_temp.adm('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 99)')::jsonb -> 'history') <= 20 end,
  'AC-NA-29 limit 99 clamps to at most 20');
select is(pg_temp.vm('admin', 'POST', $$public.admin_nl_issues(false, 'x', 10)$$),
  'ERR:22023|invalid_input|cursor',
  'AC-NA-29 cursor x is invalid_input');

select is(pg_temp.j('public.admin_nl_issue(text)', $$public.admin_nl_issue('W-2031-06-09')$$, array['picks','0','title']), 'Na Sent A', 'AC-NA-30 I1 pick A is the frozen title');
select is(pg_temp.j('public.admin_nl_issue(text)', $$public.admin_nl_issue('W-2031-06-09')$$, array['picks','0','headline']), 'true', 'AC-NA-30 I1 pick A headline is true');
select is(pg_temp.j('public.admin_nl_issue(text)', $$public.admin_nl_issue('W-2031-06-09')$$, array['picks','0','chosen_by']), 'sql', 'AC-NA-30 I1 pick A chosen_by is sql');
select is(pg_temp.j('public.admin_nl_issue(text)', $$public.admin_nl_issue('W-2031-06-09')$$, array['picks','1','free']), 'true', 'AC-NA-30 I1 pick B free is true');
select is(pg_temp.j('public.admin_nl_issue(text)', $$public.admin_nl_issue('W-2031-06-09')$$, array['picks','1','chosen_by']), 'owner', 'AC-NA-30 I1 pick B chosen_by is owner');
select is(pg_temp.j('public.admin_nl_issue(text)', $$public.admin_nl_issue('W-2031-06-09')$$, array['picks','2','chosen_by']), 'autopilot', 'AC-NA-30 I1 pick C chosen_by is autopilot');
select is((select (ss.view -> 'picks' -> 1 ->> 'event_id') is distinct from pk.event_id::text
            from private.nl_sent_snapshots ss
            join private.nl_issues i on i.id = ss.issue_id and i.code = 'W-2031-06-09'
            join private.nl_picks pk on pk.issue_id = i.id and pk.letter = 'B')::text,
  'true', 'AC-NA-30 frozen pick B event differs from the live pick');
select is(pg_temp.alen('public.admin_nl_issue(text)', $$public.admin_nl_issue('W-2031-06-23')$$, 'picks'),
  '4', 'AC-NA-30 U3 has 4 lock-snapshot picks');
select is(pg_temp.j('public.admin_nl_issue(text)', $$public.admin_nl_issue('M-2031-07')$$, array['picks','0','chosen_by']), 'sql', 'AC-NA-30 U2 pick A chosen_by is sql');
select is(pg_temp.j('public.admin_nl_issue(text)', $$public.admin_nl_issue('M-2031-07')$$, array['picks','1','chosen_by']), 'owner', 'AC-NA-30 U2 pick B chosen_by is owner');
select is(pg_temp.j('public.admin_nl_issue(text)', $$public.admin_nl_issue('M-2031-07')$$, array['picks','2','chosen_by']), 'sql', 'AC-NA-30 U2 pick C chosen_by is sql');
select is(pg_temp.j('public.admin_nl_issue(text)', $$public.admin_nl_issue('W-2031-06-09')$$, array['clicks','state']), 'off', 'AC-NA-30 clicks are off');
select is(pg_temp.vm('admin', 'POST', $$public.admin_nl_issue('W-2099-01-05')$$),
  'ERR:P0002|not_found|',
  'AC-NA-30 an unknown code is not_found');
select is(pg_temp.vm('admin', 'POST', $$public.admin_nl_issue('bad')$$),
  'ERR:22023|invalid_input|code',
  'AC-NA-30 a bad code is invalid_input');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_issue(text)') is null then false else (
    select bool_and((select jsonb_agg(k order by k) from jsonb_object_keys(p) k)
      = '["all_day","area_label","chosen_by","content_class","free","headline","letter","start_day","starts_at","time_known","title","url_class","venue_name"]'::jsonb)
      from private.nl_issues i
      cross join lateral jsonb_array_elements(pg_temp.adm('public.admin_nl_issue(text)', format('public.admin_nl_issue(%L)', i.code))::jsonb -> 'picks') p
  ) end)$$, 'AC-NA-30 every pick has the named keys');

select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_issue(text)') is null then false else (
    select bool_and((d -> 'clicks') = '{"state":"off"}'::jsonb and position('click' in (d - 'clicks')::text) = 0)
      from private.nl_issues i
      cross join lateral (select pg_temp.adm('public.admin_nl_issue(text)', format('public.admin_nl_issue(%L)', i.code))::jsonb d) z
  ) end)$$, 'AC-NA-31 clicks stay off and no other key contains click');

select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['failures_30d','0','path']), 'confirm', 'AC-NA-32 first failure path is confirm');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['failures_30d','0','error_code']), 'http_422_validation_error', 'AC-NA-32 first failure code');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['failures_30d','0','n']), '2', 'AC-NA-32 first failure n is 2');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['failures_30d','0','last_at']), '2031-06-12T08:41:00Z', 'AC-NA-32 first failure last_at');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['failures_30d','1','error_code']), 'timeout', 'AC-NA-32 second failure is timeout');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['failures_30d','2','path']), 'issue', 'AC-NA-32 third failure path is issue');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['failures_30d','2','error_code']), 'http_500', 'AC-NA-32 third failure is http_500');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['failures_30d','3','state']), 'ambiguous', 'AC-NA-32 fourth failure is ambiguous');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['apply_errors_30d','0','code']), 'apply_failed', 'AC-NA-32 apply error code');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['apply_errors_30d','0','n']), '1', 'AC-NA-32 apply error n is 1');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['other_mail_seen','utc_day']), '2', 'AC-NA-32 other mail today is 2');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['other_mail_seen','month']), '3', 'AC-NA-32 other mail this month is 3');

select is(pg_temp.alen('public.admin_nl_health()', 'public.admin_nl_health()', 'alerts'),
  '30', 'AC-NA-33 alerts keeps the newest 30');
select pg_temp.t($$(select (
    with a as (
      select ord, (el ->> 'created_at')::timestamptz as created_at, el ->> 'key' as k
        from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') with ordinality t(el, ord)
    ),
    expected as (
      select row_number() over (order by x.created_at desc, x.dedupe_key) as ord, x.dedupe_key as k
        from private.nl_alerts x
       order by x.created_at desc, x.dedupe_key
       limit 30
    )
    select count(*) = 30 and bool_and(a.k = expected.k) from a join expected using (ord)))$$,
  'AC-NA-33 alerts are ordered newest first with dedupe_key tiebreak');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select (a -> 'detail')::text from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'no_sweep:w-2031-05-12') = '{"code": "W-2031-05-12"}' end)$$, 'AC-NA-33 no_sweep detail keeps only the code');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select (a -> 'detail') = '{"sqlstate":"P0001","step":"lock"}'::jsonb
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'issue_error:w-2031-06-09') end)$$, 'AC-NA-33 issue_error detail keeps step and sqlstate');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select (a -> 'detail') = '{"ambiguous":1,"sent":3}'::jsonb
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'issue_done:w-2031-06-09') end)$$, 'AC-NA-33 issue_done detail keeps sent and ambiguous');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select (a -> 'detail') = '{"demand":90,"limit":100}'::jsonb
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'budget:2031-06-16') end)$$, 'AC-NA-33 budget detail keeps demand and limit');
select ok(case when to_regprocedure('public.admin_nl_health()') is null then false else exists (
    select 1 from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'budget:2031-06-16' and a ->> 'kind' = 'budget') end,
  'AC-NA-33 alerts include budget:2031-06-16');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select a ->> 'kind' = 'other' and a -> 'detail' = '{}'::jsonb
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'odd:2031-06-15') end)$$, 'AC-NA-33 an odd kind becomes other with an empty detail');
select ok(case when to_regprocedure('public.admin_nl_health()') is null then false else position('@' in pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')) = 0 end,
  'AC-NA-33 health text contains no at-sign');

-- Every object key in the health document. owner_emailed_at is the only key allowed to contain "email".
create function pg_temp.na_bad_email_key(p_doc jsonb) returns boolean language sql as $$
  with recursive walk(doc) as (
    select p_doc
    union all
    select c.v from walk w
    cross join lateral (
      select e.value as v from jsonb_each(case when jsonb_typeof(w.doc) = 'object' then w.doc else '{}'::jsonb end) e
      union all
      select a.value from jsonb_array_elements(case when jsonb_typeof(w.doc) = 'array' then w.doc else '[]'::jsonb end) a
    ) c
  )
  select exists (
    select 1 from walk w
    cross join lateral jsonb_each(case when jsonb_typeof(w.doc) = 'object' then w.doc else '{}'::jsonb end) e
    where position('email' in e.key) > 0 and e.key is distinct from 'owner_emailed_at')
$$;
select ok(case when to_regprocedure('public.admin_nl_health()') is null then false
               when left(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()'), 1) <> '{' then false
               else not pg_temp.na_bad_email_key(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb) end,
  'AC-NA-33 no key contains email except owner_emailed_at');

-- Rolled-back detail variants (AC-NA-33): wrong-kind keys and out-of-range counts are omitted; 0 and 2147483647 stay;
-- a lowercase unknown kind keeps none of its otherwise valid fields.
savepoint na_alert_detail;
insert into private.nl_alerts (dedupe_key, kind, detail, created_at)
values
  ('na33-wrong', 'budget', '{"demand":90,"limit":100,"sent":3,"code":"W-2031-05-12","step":"lock","sqlstate":"P0001","complaints":2}'::jsonb, '2031-06-15 18:00:00+00'),
  ('na33-neg', 'budget', '{"demand":-1,"limit":100}'::jsonb, '2031-06-15 18:01:00+00'),
  ('na33-frac', 'budget', '{"demand":1.5,"limit":100}'::jsonb, '2031-06-15 18:02:00+00'),
  ('na33-str', 'budget', '{"demand":"90","limit":100}'::jsonb, '2031-06-15 18:03:00+00'),
  ('na33-nest', 'budget', '{"demand":{"n":1},"limit":100}'::jsonb, '2031-06-15 18:04:00+00'),
  ('na33-big', 'budget', '{"demand":2147483648,"limit":100}'::jsonb, '2031-06-15 18:05:00+00'),
  ('na33-bounds', 'budget', '{"demand":0,"limit":2147483647}'::jsonb, '2031-06-15 18:06:00+00'),
  ('na33-lower', 'mystery', '{"code":"W-2031-05-12","demand":0,"limit":2147483647,"step":"lock","sqlstate":"P0001","sent":3}'::jsonb, '2031-06-15 18:07:00+00');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select (a -> 'detail') = '{"demand":90,"limit":100}'::jsonb
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'na33-wrong') end)$$, 'AC-NA-33 wrong-kind keys are omitted');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select (a -> 'detail') = '{"limit":100}'::jsonb
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'na33-neg') end)$$, 'AC-NA-33 a negative count is omitted');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select (a -> 'detail') = '{"limit":100}'::jsonb
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'na33-frac') end)$$, 'AC-NA-33 a fractional count is omitted');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select (a -> 'detail') = '{"limit":100}'::jsonb
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'na33-str') end)$$, 'AC-NA-33 a string count is omitted');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select (a -> 'detail') = '{"limit":100}'::jsonb
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'na33-nest') end)$$, 'AC-NA-33 a nested count is omitted');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select (a -> 'detail') = '{"limit":100}'::jsonb
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'na33-big') end)$$, 'AC-NA-33 a 2147483648 count is omitted');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select (a -> 'detail') = '{"demand":0,"limit":2147483647}'::jsonb
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'na33-bounds') end)$$, 'AC-NA-33 counts 0 and 2147483647 are kept');
select pg_temp.t($$(select case when to_regprocedure('public.admin_nl_health()') is null then false else (
    select a ->> 'kind' = 'other' and a -> 'detail' = '{}'::jsonb
      from jsonb_array_elements(pg_temp.adm('public.admin_nl_health()', 'public.admin_nl_health()')::jsonb -> 'alerts') a
     where a ->> 'key' = 'na33-lower') end)$$, 'AC-NA-33 a lowercase unknown kind is other with an empty detail');
rollback to savepoint na_alert_detail;

select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['worker','lease_until']), '2031-06-15T19:02:00Z', 'AC-NA-34 worker lease_until');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['worker','retention_day']), '2031-06-15', 'AC-NA-34 worker retention_day');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['worker','issues_retention_day']), '2031-06-14', 'AC-NA-34 worker issues_retention_day');
savepoint na_worker;
delete from private.nl_worker;
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['worker','lease_until']), '<null>', 'AC-NA-34 a missing worker lease is null');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['worker','retention_day']), '<null>', 'AC-NA-34 a missing worker retention day is null');
select is(pg_temp.j('public.admin_nl_health()', 'public.admin_nl_health()', array['worker','issues_retention_day']), '<null>', 'AC-NA-34 a missing worker issues day is null');
rollback to savepoint na_worker;

select ok(case when to_regprocedure('public.admin_nl_overview(boolean)') is null then false else position('@' in pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(true)')) = 0 end, 'AC-NA-35 overview contains no address');
select ok(case when to_regprocedure('public.admin_nl_issues(boolean, text, integer)') is null then false else position('@' in pg_temp.adm('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(true, null, 20)')) = 0 end, 'AC-NA-35 issues contains no address');
select ok(case when to_regprocedure('public.admin_nl_issue(text)') is null then false else
  position('@' in pg_temp.adm('public.admin_nl_issue(text)', $$public.admin_nl_issue('W-2031-06-09')$$)) = 0
  and position('@' in pg_temp.adm('public.admin_nl_issue(text)', $$public.admin_nl_issue('M-2031-07')$$)) = 0
  and position('@' in pg_temp.adm('public.admin_nl_issue(text)', $$public.admin_nl_issue('W-2031-06-23')$$)) = 0 end,
  'AC-NA-35 issue detail contains no address');
select ok(case when to_regprocedure('public.admin_nl_subscribers(text, text, boolean, text, integer)') is null then false else position('@' in pg_temp.adm('public.admin_nl_subscribers(text, text, boolean, text, integer)', 'public.admin_nl_subscribers(null, null, false, null, 25)')) > 0 end,
  'AC-NA-35 only subscribers returns an address');

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Mutations
-- ---------------------------------------------------------------------------------------------------------------------
insert into private.nl_provider_events (svix_id, type, email_hashes, send_ref, received_at)
select 'na-i11-delay', 'email.delivery_delayed', '{}', 'nl:' || id::text, '2031-06-15 18:00:00+00' from na_sid where label = 'i11';
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','7','delivery','reports']), 'some', 'AC-NA-27 I11 reports some after delivery_delayed');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','7','delivery','delivered']), '0', 'AC-NA-27 I11 delivered stays 0');

select pg_temp.v('service_role', format($f$public.svc_nl_provider_event('na-d1', 'email.delivered', null, '{}'::bytea[], 'prov-na-d1', 'nl:' || %L)$f$, (select id from na_sid where label = 'i2a')));
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','2','delivery','delivered']), '1', 'AC-NA-26 I2 delivered moves to 1');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','2','delivery','reports']), 'some', 'AC-NA-26 I2 reports moves to some');
select pg_temp.v('service_role', format($f$public.svc_nl_provider_event('na-i1-sent', 'email.sent', null, '{}'::bytea[], 'prov-na-i1s', 'nl:' || %L)$f$, (select id from na_sid where label = 'i1u')));
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','1','outcome','accepted']), '4', 'AC-NA-26 I1 accepted moves to 4');
select is(pg_temp.j('public.admin_nl_issues(boolean, text, integer)', 'public.admin_nl_issues(false, null, 20)', array['history','1','outcome','unknown']), '0', 'AC-NA-26 I1 unknown moves to 0');

update private.nl_issues set status = 'skipped', skip_reason = 'owner_skip' where code = 'W-2031-06-16';
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['next','code']), 'W-2031-06-23', 'AC-NA-14 next is W-2031-06-23 after U1 is skipped');
update private.nl_issues set status = 'skipped', skip_reason = 'owner_skip' where code in ('W-2031-06-23', 'M-2031-07');
select is(pg_temp.j('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)', array['next']), '<null>', 'AC-NA-14 next is null when every upcoming issue is skipped');

insert into private.nl_subscribers (email, email_hash, status, token_version, wording_version, source)
values ('na-rm1@example.test', extensions.digest('na-rm1@example.test', 'sha256'), 'active', 1, 'privacy-2026-12', 'sheet');
insert into private.nl_prefs (subscriber_id, weekly, monthly)
select id, true, true from private.nl_subscribers where email = 'na-rm1@example.test';
insert into private.nl_challenges (secret_hash, email_hash, intent, expires_at)
select extensions.digest('na-rm1-secret', 'sha256'), extensions.digest('na-rm1@example.test', 'sha256'),
       '{"kind":"subscribe","prefs":{"weekly":true,"monthly":true}}'::jsonb, '2031-06-20 12:00:00+00';
insert into private.nl_outbox (kind, subscriber_id, state)
select 'confirm', id, 'queued' from private.nl_subscribers where email = 'na-rm1@example.test';
select pg_temp.na_send('rmq', 'W-2031-06-09', 'na-rm1@example.test', 'queued', null, null, 8);
insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, payload_text, gate_ok_hash)
select i.id, s.id, 1, 'sent', 9, '{"to":"na-rm1@example.test"}', extensions.digest('na-rm1-gate', 'sha256')
  from private.nl_issues i, private.nl_subscribers s
 where i.code = 'W-2031-06-02' and s.email = 'na-rm1@example.test';
select set_config('na.rm1', (select id::text from private.nl_subscribers where email = 'na-rm1@example.test'), true);
select is(pg_temp.vm('admin', 'POST', format('public.admin_nl_remove(%L::uuid)', (select public_id from private.nl_subscribers where email = 'na-rm1@example.test'))),
  '{"ok": true}', 'AC-NA-20 remove na-rm1 returns ok');
select is((select count(*)::int from private.nl_subscribers where email = 'na-rm1@example.test'), 0, 'AC-NA-20 subscriber is gone');
select is((select count(*)::int from private.nl_prefs where subscriber_id = current_setting('na.rm1')::uuid), 0, 'AC-NA-20 prefs are gone');
select is((select count(*)::int from private.nl_outbox where subscriber_id = current_setting('na.rm1')::uuid), 0, 'AC-NA-20 outbox rows are gone');
select is((select count(*)::int from private.nl_challenges where email_hash = extensions.digest('na-rm1@example.test', 'sha256')), 0, 'AC-NA-20 challenges are gone');
select is((select count(*)::int from private.nl_sends where id = (select id from na_sid where label = 'rmq')),
  0, 'AC-NA-20 the queued send row is deleted');
select is((select source || ' ' || wording_version from private.nl_consent_log
            where email_hash = extensions.digest('na-rm1@example.test', 'sha256') and action = 'delete'),
  'sheet privacy-2026-12', 'AC-NA-20 the consent delete keeps source and wording');
select is((select count(*)::int from private.nl_consent_log where email_hash = extensions.digest('na-rm1@example.test', 'sha256') and action = 'delete'),
  1, 'AC-NA-20 one consent delete');
select is((select count(*)::int from private.nl_sends x join private.nl_issues i on i.id = x.issue_id
            where i.code = 'W-2031-06-02' and x.ord = 9 and x.subscriber_id is null and x.payload_text is null and x.gate_ok_hash is null),
  1, 'AC-NA-20 the sent row is kept and cleared');
select is((select count(*)::int from private.nl_subscribers where email = 'na-a1@example.test'), 1, 'AC-NA-20 na-a1 is unchanged');

insert into private.nl_subscribers (email, email_hash, status, token_version, wording_version, source)
values ('na-twice@example.test', extensions.digest('na-twice@example.test', 'sha256'), 'active', 1, 'privacy-2026-12', 'sheet');
select set_config('na.twice', (select public_id::text from private.nl_subscribers where email = 'na-twice@example.test'), true);
select is(pg_temp.vm('admin', 'POST', $$public.admin_nl_remove(gen_random_uuid())$$),
  '{"ok": false, "code": "not_found"}',
  'AC-NA-21 an unknown id is not_found');
select is(pg_temp.vm('admin', 'POST', format('public.admin_nl_remove(%L::uuid)', current_setting('na.twice'))),
  '{"ok": true}',
  'AC-NA-21 the first remove returns ok');
select is(pg_temp.vm('admin', 'POST', format('public.admin_nl_remove(%L::uuid)', current_setting('na.twice'))),
  '{"ok": false, "code": "not_found"}',
  'AC-NA-21 the second remove is not_found');
select is(pg_temp.vm('admin', 'POST', 'public.admin_nl_remove(null::uuid)'),
  'ERR:22023|invalid_input|public_id',
  'AC-NA-21 null is invalid_input public_id');

-- AC-NA-22. Prod Remove shape, then a lost step-11 acknowledgement recovered by address and fingerprint.
-- Recovery stops, and deletes nothing, when the row is not the one reserved shape.
create function pg_temp.na_lost_ack(p_email text) returns text language plpgsql as $$
declare
  v_secret bytea := extensions.digest(gen_random_uuid()::text, 'sha256');
  v_fp bytea := extensions.digest(v_secret, 'sha256');
  v_sql text;
begin
  perform set_config('na.fps', (coalesce(nullif(current_setting('na.fps', true), ''), '{}')::jsonb
    || jsonb_build_object(p_email, encode(v_fp, 'hex')))::text, true);
  v_sql := format($q$select public.svc_nl_subscribe(%L, '{"weekly":true,"monthly":true}'::jsonb, 'sheet', extensions.digest(gen_random_uuid()::text, 'sha256'), decode(%L, 'hex'))$q$,
    p_email, encode(v_secret, 'hex'));
  -- Drop the commit acknowledgement. Recovery may use only the reserved address and fingerprint.
  return pg_temp.x('service_role', v_sql);
end $$;
create function pg_temp.na_fp(p_email text) returns bytea language sql as $$
  select decode(current_setting('na.fps')::jsonb ->> p_email, 'hex') $$;
create function pg_temp.na_recover(p_email text, p_fp bytea) returns jsonb language plpgsql as $$
declare
  v_h bytea := extensions.digest(p_email, 'sha256');
  v_subs int; v_ch int; v_ob int; v_consent int; v_supp int; v_join int;
  v_public uuid; v_ch_id uuid; v_ob_id uuid;
begin
  perform private.nl_email_xact_lock(v_h);
  select count(*) into v_subs from private.nl_subscribers s
   where s.email_hash = v_h and s.email = p_email and s.status = 'pending' and s.token_version = 1 and s.source = 'sheet';
  select count(*) into v_ch from private.nl_challenges c where c.email_hash = v_h;
  select count(*) into v_ob from private.nl_outbox o
   where o.subscriber_id in (select s.id from private.nl_subscribers s where s.email_hash = v_h)
      or o.challenge_id in (select c.id from private.nl_challenges c where c.email_hash = v_h);
  select count(*) into v_consent from private.nl_consent_log l where l.email_hash = v_h;
  select count(*) into v_supp from private.nl_suppressions x where x.email_hash = v_h;
  if (v_subs, v_ch, v_ob) is distinct from (1, 1, 1) or v_consent <> 0 or v_supp <> 0 then
    return '{"ok":false,"code":"stop"}'::jsonb;
  end if;
  select count(*) into v_join
    from private.nl_subscribers s
    join private.nl_challenges c on c.email_hash = s.email_hash
    join private.nl_outbox o on o.subscriber_id = s.id and o.challenge_id = c.id
   where s.email_hash = v_h and s.email = p_email and s.status = 'pending' and s.token_version = 1 and s.source = 'sheet'
     and extensions.digest(c.secret_hash, 'sha256') = p_fp
     and o.kind = 'confirm' and o.state in ('awaiting_payload', 'expired')
     and o.payload_text is null and o.attempts = 0 and o.provider_accepted_at is null;
  if v_join is distinct from 1 then return '{"ok":false,"code":"stop"}'::jsonb; end if;
  select s.public_id, c.id, o.id into v_public, v_ch_id, v_ob_id
    from private.nl_subscribers s
    join private.nl_challenges c on c.email_hash = s.email_hash
    join private.nl_outbox o on o.subscriber_id = s.id and o.challenge_id = c.id
   where s.email_hash = v_h and s.email = p_email and s.status = 'pending' and s.token_version = 1 and s.source = 'sheet'
     and extensions.digest(c.secret_hash, 'sha256') = p_fp
     and o.kind = 'confirm' and o.state in ('awaiting_payload', 'expired')
     and o.payload_text is null and o.attempts = 0 and o.provider_accepted_at is null
   for update of s, c, o;
  return jsonb_build_object('ok', true, 'public_id', v_public, 'challenge_id', v_ch_id, 'outbox_id', v_ob_id);
end $$;

select set_config('na.shape', pg_temp.v('service_role', $$public.svc_nl_subscribe('na-prod-shape@example.test', '{"weekly":true,"monthly":true}'::jsonb, 'sheet', extensions.digest(gen_random_uuid()::text, 'sha256'), extensions.digest(gen_random_uuid()::text, 'sha256'))$$), true);
select is(coalesce(pg_temp.jb(current_setting('na.shape')) ->> 'act', current_setting('na.shape')), 'confirm', 'AC-NA-22 subscribe act is confirm');
select is((select count(*)::int from private.nl_subscribers where email = 'na-prod-shape@example.test' and status = 'pending'), 1, 'AC-NA-22 one pending row');
select is((select count(*)::int from private.nl_challenges where email_hash = extensions.digest('na-prod-shape@example.test', 'sha256')), 1, 'AC-NA-22 one challenge');
select is((select count(*)::int from private.nl_outbox o
            join private.nl_subscribers s on s.id = o.subscriber_id
           where s.email = 'na-prod-shape@example.test' and o.kind = 'confirm' and o.state = 'awaiting_payload'),
  1, 'AC-NA-22 one awaiting_payload confirm outbox row');
select is(pg_temp.vm('admin', 'POST', format('public.admin_nl_remove(%L::uuid)', (select public_id from private.nl_subscribers where email = 'na-prod-shape@example.test'))),
  '{"ok": true}',
  'AC-NA-22 remove returns ok');
select is((select count(*)::int from private.nl_subscribers where email = 'na-prod-shape@example.test'), 0, 'AC-NA-22 the subscriber is gone');
select is((select count(*)::int from private.nl_challenges where email_hash = extensions.digest('na-prod-shape@example.test', 'sha256')), 0, 'AC-NA-22 the challenge is gone');
select is((select count(*)::int from private.nl_outbox o
            where o.subscriber_id in (select id from private.nl_subscribers where email_hash = extensions.digest('na-prod-shape@example.test', 'sha256'))
               or o.challenge_id in (select id from private.nl_challenges where email_hash = extensions.digest('na-prod-shape@example.test', 'sha256'))),
  0, 'AC-NA-22 the outbox row is gone');
select is((select count(*)::int from private.nl_consent_log where email_hash = extensions.digest('na-prod-shape@example.test', 'sha256') and action = 'delete'),
  1, 'AC-NA-22 one consent delete');

select is(pg_temp.na_lost_ack('na-prod-recover@example.test'), 'OK', 'AC-NA-22 the recover subscribe acknowledgement is dropped');
select is((select count(*)::int from private.nl_subscribers where email = 'na-prod-recover@example.test' and status = 'pending' and token_version = 1 and source = 'sheet'),
  1, 'AC-NA-22 the reserved address has one pending subscriber');
select set_config('na.recovered', pg_temp.na_recover('na-prod-recover@example.test', pg_temp.na_fp('na-prod-recover@example.test'))::text, true);
select is(current_setting('na.recovered')::jsonb ->> 'ok', 'true', 'AC-NA-22 recovery finds the reserved row');
select is(current_setting('na.recovered')::jsonb ->> 'public_id',
  (select public_id::text from private.nl_subscribers where email = 'na-prod-recover@example.test'),
  'AC-NA-22 recovered public_id is the reserved subscriber');
select is(current_setting('na.recovered')::jsonb ->> 'challenge_id',
  (select c.id::text from private.nl_challenges c where c.email_hash = extensions.digest('na-prod-recover@example.test', 'sha256')),
  'AC-NA-22 recovered challenge id is the reserved challenge');
select is(current_setting('na.recovered')::jsonb ->> 'outbox_id',
  (select o.id::text from private.nl_outbox o
     join private.nl_subscribers s on s.id = o.subscriber_id
    where s.email = 'na-prod-recover@example.test' and o.kind = 'confirm'),
  'AC-NA-22 recovered outbox id is the reserved outbox row');
savepoint na_expired_outbox;
update private.nl_outbox set state = 'expired' where id = (current_setting('na.recovered')::jsonb ->> 'outbox_id')::uuid;
select is((pg_temp.na_recover('na-prod-recover@example.test', pg_temp.na_fp('na-prod-recover@example.test')) ->> 'outbox_id'),
  current_setting('na.recovered')::jsonb ->> 'outbox_id',
  'AC-NA-22 an unattempted payload-free expired outbox still recovers the same id');
rollback to savepoint na_expired_outbox;
select is(pg_temp.vm('admin', 'POST', format('public.admin_nl_remove(%L::uuid)', current_setting('na.recovered')::jsonb ->> 'public_id')),
  '{"ok": true}', 'AC-NA-22 remove after recovery returns ok');
select is((select count(*)::int from private.nl_subscribers s where s.email_hash = extensions.digest('na-prod-recover@example.test', 'sha256')), 0, 'AC-NA-22 recovery counts subs 0');
select is((select count(*)::int from private.nl_consent_log l where l.email_hash = extensions.digest('na-prod-recover@example.test', 'sha256') and l.action = 'delete'), 1, 'AC-NA-22 recovery counts deletes_new 1');
select is((select count(*)::int from private.nl_challenges c where c.email_hash = extensions.digest('na-prod-recover@example.test', 'sha256') or c.id = (current_setting('na.recovered')::jsonb ->> 'challenge_id')::uuid), 0, 'AC-NA-22 recovery counts challenges 0');
select is((select count(*)::int from private.nl_outbox o where o.id = (current_setting('na.recovered')::jsonb ->> 'outbox_id')::uuid or o.challenge_id = (current_setting('na.recovered')::jsonb ->> 'challenge_id')::uuid), 0, 'AC-NA-22 recovery counts outbox 0');

select is(pg_temp.na_lost_ack('na-prod-extra@example.test'), 'OK', 'AC-NA-22 extra-link subscribe is stored');
insert into private.nl_outbox (kind, subscriber_id, challenge_id, state)
select 'confirm', s.id, c.id, 'awaiting_payload'
  from private.nl_subscribers s
  join private.nl_challenges c on c.email_hash = s.email_hash
 where s.email = 'na-prod-extra@example.test';
select is((pg_temp.na_recover('na-prod-extra@example.test', pg_temp.na_fp('na-prod-extra@example.test')) ->> 'ok'), 'false', 'AC-NA-22 extra outbox links stop recovery');
select is((select count(*)::int from private.nl_subscribers where email = 'na-prod-extra@example.test'), 1, 'AC-NA-22 extra outbox links delete no subscriber');
select is((select count(*)::int from private.nl_outbox o join private.nl_subscribers s on s.id = o.subscriber_id where s.email = 'na-prod-extra@example.test'), 2, 'AC-NA-22 extra outbox links delete no outbox row');
select is((select count(*)::int from private.nl_consent_log where email_hash = extensions.digest('na-prod-extra@example.test', 'sha256') and action = 'delete'), 0, 'AC-NA-22 extra outbox links write no consent delete');

select is(pg_temp.na_lost_ack('na-prod-cross@example.test'), 'OK', 'AC-NA-22 crossed-link subscribe is stored');
insert into private.nl_challenges (secret_hash, email_hash, intent, expires_at)
values (extensions.digest('na-prod-decoy-secret', 'sha256'), extensions.digest('na-prod-decoy@example.test', 'sha256'),
        '{"kind":"subscribe","prefs":{"weekly":true,"monthly":true}}'::jsonb, '2031-06-22 19:00:00+00');
update private.nl_outbox o
   set challenge_id = (select id from private.nl_challenges where email_hash = extensions.digest('na-prod-decoy@example.test', 'sha256'))
 where o.subscriber_id = (select id from private.nl_subscribers where email = 'na-prod-cross@example.test');
select is((pg_temp.na_recover('na-prod-cross@example.test', pg_temp.na_fp('na-prod-cross@example.test')) ->> 'ok'), 'false', 'AC-NA-22 crossed outbox links stop recovery');
select is((select count(*)::int from private.nl_subscribers where email = 'na-prod-cross@example.test'), 1, 'AC-NA-22 crossed outbox links delete no subscriber');
select is((select o.challenge_id = (select id from private.nl_challenges where email_hash = extensions.digest('na-prod-decoy@example.test', 'sha256'))
             from private.nl_outbox o join private.nl_subscribers s on s.id = o.subscriber_id
            where s.email = 'na-prod-cross@example.test'), true, 'AC-NA-22 crossed outbox links stay crossed');
select is((select count(*)::int from private.nl_consent_log where email_hash = extensions.digest('na-prod-cross@example.test', 'sha256') and action = 'delete'), 0, 'AC-NA-22 crossed outbox links write no consent delete');

select is(pg_temp.na_lost_ack('na-prod-fp@example.test'), 'OK', 'AC-NA-22 wrong-fingerprint subscribe is stored');
select is((pg_temp.na_recover('na-prod-fp@example.test', extensions.digest(gen_random_uuid()::text, 'sha256')) ->> 'ok'), 'false', 'AC-NA-22 a wrong fingerprint stops recovery');
select is((select count(*)::int from private.nl_subscribers where email = 'na-prod-fp@example.test' and status = 'pending'), 1, 'AC-NA-22 a wrong fingerprint deletes no subscriber');
select is((select count(*)::int from private.nl_challenges where email_hash = extensions.digest('na-prod-fp@example.test', 'sha256')), 1, 'AC-NA-22 a wrong fingerprint deletes no challenge');
select is((select count(*)::int from private.nl_outbox o join private.nl_subscribers s on s.id = o.subscriber_id where s.email = 'na-prod-fp@example.test'), 1, 'AC-NA-22 a wrong fingerprint deletes no outbox row');

select is(pg_temp.na_lost_ack('na-prod-consent@example.test'), 'OK', 'AC-NA-22 pre-existing-consent subscribe is stored');
insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
values (extensions.digest('na-prod-consent@example.test', 'sha256'), 'grant', 'privacy-2026-12', 'sheet', '2031-06-15 18:00:00+00');
select is((pg_temp.na_recover('na-prod-consent@example.test', pg_temp.na_fp('na-prod-consent@example.test')) ->> 'ok'), 'false', 'AC-NA-22 pre-existing consent stops recovery');
select is((select count(*)::int from private.nl_subscribers where email = 'na-prod-consent@example.test'), 1, 'AC-NA-22 pre-existing consent deletes no subscriber');
select is((select count(*)::int from private.nl_consent_log where email_hash = extensions.digest('na-prod-consent@example.test', 'sha256') and action = 'grant'), 1, 'AC-NA-22 pre-existing consent is kept');
select is((select count(*)::int from private.nl_consent_log where email_hash = extensions.digest('na-prod-consent@example.test', 'sha256') and action = 'delete'), 0, 'AC-NA-22 pre-existing consent writes no delete');

select is(pg_temp.na_lost_ack('na-prod-changed@example.test'), 'OK', 'AC-NA-22 changed-subscriber subscribe is stored');
update private.nl_subscribers set status = 'active', token_version = 2 where email = 'na-prod-changed@example.test';
select is((pg_temp.na_recover('na-prod-changed@example.test', pg_temp.na_fp('na-prod-changed@example.test')) ->> 'ok'), 'false', 'AC-NA-22 a changed subscriber stops recovery');
select is((select status || ':' || token_version::text from private.nl_subscribers where email = 'na-prod-changed@example.test'), 'active:2', 'AC-NA-22 a changed subscriber is left as changed');
select is((select count(*)::int from private.nl_challenges where email_hash = extensions.digest('na-prod-changed@example.test', 'sha256')), 1, 'AC-NA-22 a changed subscriber deletes no challenge');
select is((select count(*)::int from private.nl_outbox o join private.nl_subscribers s on s.id = o.subscriber_id where s.email = 'na-prod-changed@example.test'), 1, 'AC-NA-22 a changed subscriber deletes no outbox row');
select is((select count(*)::int from private.nl_consent_log where email_hash = extensions.digest('na-prod-changed@example.test', 'sha256') and action = 'delete'), 0, 'AC-NA-22 a changed subscriber writes no consent delete');

select is(pg_temp.vm('admin', 'POST', format('public.admin_nl_remove(%L::uuid)', (select public_id from private.nl_subscribers where email = 'na-s1@example.test'))),
  '{"ok": true}',
  'AC-NA-20 remove na-s1 returns ok');
select is((select count(*)::int from private.nl_suppressions where email_hash = extensions.digest('na-s1@example.test', 'sha256')), 1, 'AC-NA-20 the suppression tombstone is kept');

-- #282: a rehearsal subscriber whose hash is not on the rehearsal list, in an otherwise empty week.
insert into private.nl_subscribers (public_id, email, email_hash, status, token_version, wording_version, source, created_at, rehearsal)
values ('a1590000-0000-4000-a000-0000000000f1', 'na-flag@example.test', extensions.digest('na-flag@example.test', 'sha256'),
        'active', 1, 'privacy-2026-12', 'sheet', '2031-04-08 19:00:00+00', true);
insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
values (extensions.digest('na-flag@example.test', 'sha256'), 'grant', 'privacy-2026-12', 'sheet', '2031-04-08 19:00:00+00');
select is((select coalesce((w ->> 'n')::int, -1) from jsonb_array_elements(
            case when pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)') like '{%'
                 then pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(false)')::jsonb -> 'weekly_signups'
                 else '[]'::jsonb end) w where w ->> 'week_start' = '2031-04-07'),
  0, '#282 weekly bars exclude a rehearsal=true subscriber whose hash is outside rehearsal_hashes');
select is((select coalesce((w ->> 'n')::int, -1) from jsonb_array_elements(
            case when pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(true)') like '{%'
                 then pg_temp.adm('public.admin_nl_overview(boolean)', 'public.admin_nl_overview(true)')::jsonb -> 'weekly_signups'
                 else '[]'::jsonb end) w where w ->> 'week_start' = '2031-04-07'),
  1, '#282 include_tests still counts that rehearsal subscriber');

select * from finish();
rollback;
