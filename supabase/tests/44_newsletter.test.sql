-- Newsletter N1 database (Spec_Newsletter r4.2 §10: AC-N1-01..29 and AC-X-02 for the newsletter functions), against
-- 20261202000100_newsletter.sql. Every address is a synthetic *@example.test (V10). The clock is `nl.now` (set local), so each
-- section names its own instant. Every RPC call runs through pg_temp.v / pg_temp.x (service_role, anon, authenticated, admin), so
-- a failing call is an assertion, not a dead file. Concurrency halves of AC-N1-05/16/17/23/24 (two or more connections) live in
-- scripts/newsletter-concurrency.dbtest.mjs; here every one of them has its sequential counterpart. The Deno halves of
-- AC-N1-26 (the request body of the fake fetch) are in the function tests; the exact odd payload is
-- supabase/tests/fixtures/nl_payload_odd.json (kept inline below, byte for byte).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------------------------------
-- Shared helpers (style of 38_queue_budget_alerts.test.sql; pgTAP files cannot include).
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.ctx(p_ctx text) returns void language plpgsql as $$
begin
  if p_ctx in ('admin', 'user', 'authenticated') then
    perform set_config('request.jwt.claims', jsonb_build_object(
      'sub', case p_ctx when 'admin' then 'e1500000-0000-4000-a000-000000000001' else 'e1500000-0000-4000-a000-000000000002' end,
      'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal2',
      'amr', '[{"method":"totp","timestamp":1791564301},{"method":"password","timestamp":1791564300}]'::jsonb)::text, true);
    perform set_config('role', 'authenticated', true);
  elsif p_ctx = 'admin_pw' then   -- the admin user with a password-only (aal1) session
    perform set_config('request.jwt.claims', jsonb_build_object(
      'sub', 'e1500000-0000-4000-a000-000000000001', 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1',
      'amr', '[{"method":"password","timestamp":1791564300}]'::jsonb)::text, true);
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
create function pg_temp.snap(p_from text) returns text language plpgsql as $$
declare r text;
begin
  execute format('select coalesce(md5(string_agg(t::text, ''|'' order by t::text)), ''-'') from %s t', p_from) into r;
  return r;
exception when others then return 'ERR:' || sqlstate;
end $$;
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

-- ---------------------------------------------------------------------------------------------------------------------
-- Newsletter helpers. Role-switched calls only ever see literals (a service_role session needs no pg_temp access): hashes are
-- computed as postgres and embedded as bytea literals.
-- ---------------------------------------------------------------------------------------------------------------------
create temp table tr (label text primary key, txt text);                  -- last raw result per label
create temp table pids (email text primary key, pid uuid);                -- public ids, kept past a delete
create function pg_temp.hq(p_t text) returns bytea language sql as $$ select extensions.digest(p_t, 'sha256') $$;
create function pg_temp.bh(p_t text) returns text language sql as $$
  select '''\x' || encode(extensions.digest(p_t, 'sha256'), 'hex') || '''::bytea' $$;
create function pg_temp.sec(p_n int) returns text language sql as $$ select 'nl-challenge-secret-' || p_n $$;
create function pg_temp.sv(p_expr text) returns text language sql as $$ select pg_temp.v('service_role', p_expr) $$;
-- the value of one key of an object result (null value -> '<null>'), else the raw text (an error, a scalar)
create function pg_temp.jk(p_txt text, p_key text) returns text language sql as $$
  select case when jsonb_typeof(pg_temp.jb(p_txt)) = 'object' and pg_temp.jb(p_txt) ? p_key
              then coalesce(pg_temp.jb(p_txt) ->> p_key, '<null>') else p_txt end $$;
create function pg_temp.jn(p_txt text, p_path text[]) returns text language sql as $$
  select coalesce(pg_temp.jb(p_txt) #>> p_path, '<null>') $$;
-- ok | the code of a refusal | the raw text
create function pg_temp.rc(p_txt text) returns text language sql as $$
  select case when jsonb_typeof(pg_temp.jb(p_txt)) is distinct from 'object' then p_txt
              when pg_temp.jb(p_txt) ->> 'ok' = 'true' then 'ok'
              else coalesce(pg_temp.jb(p_txt) ->> 'code', p_txt) end $$;
create function pg_temp.pidof(p_email text) returns uuid language sql as $$
  select coalesce((select p.pid from pids p where p.email = p_email), (select s.public_id from private.nl_subscribers s where s.email = p_email)) $$;

-- subscribe: returns `act`; the raw result is kept under 'sub:<n>'
create function pg_temp.sub(p_email text, p_n int, p_ip text default null, p_prefs text default '{}', p_src text default 'sheet')
returns text language plpgsql as $$
declare r text;
begin
  r := pg_temp.sv(format('public.svc_nl_subscribe(%L, %L::jsonb, %L, %s, %s)', p_email, p_prefs, p_src,
                         case when p_ip is null then 'NULL::bytea' else pg_temp.bh(p_ip) end, pg_temp.bh(pg_temp.sec(p_n))));
  insert into tr values ('sub:' || p_n, r) on conflict (label) do update set txt = excluded.txt;
  return pg_temp.jk(r, 'act');
end $$;
create function pg_temp.ob(p_n int) returns uuid language sql as $$
  select (pg_temp.jb(txt) ->> 'outbox')::uuid from tr where label = 'sub:' || p_n $$;
create function pg_temp.conf(p_n int) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_confirm(%s)', pg_temp.bh(pg_temp.sec(p_n)))) $$;
create function pg_temp.peek(p_n int) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_challenge_peek(%s)', pg_temp.bh(pg_temp.sec(p_n)))) $$;
-- an active subscriber (subscribe + confirm at the current clock)
create function pg_temp.mkact(p_email text, p_n int, p_prefs text default '{}') returns void language plpgsql as $$
begin
  perform pg_temp.sub(p_email, p_n, null, p_prefs);
  perform pg_temp.conf(p_n);
  insert into pids select p_email, s.public_id from private.nl_subscribers s where s.email = p_email
    on conflict (email) do update set pid = excluded.pid;
end $$;
create function pg_temp.suppress(p_email text, p_reason text) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_suppress(%s, %L)', pg_temp.bh(p_email), p_reason)) $$;
-- manage RPCs by address (text arguments are cast in the call; a null stays null)
create function pg_temp.w_get(p_email text, p_ver int, p_exp text) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_get_prefs(%L::uuid, %L::int, %L::timestamptz)', pg_temp.pidof(p_email), p_ver, p_exp)) $$;
create function pg_temp.w_peek(p_email text, p_ver int) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_peek_unsub(%L::uuid, %L::int)', pg_temp.pidof(p_email), p_ver)) $$;
create function pg_temp.w_set(p_email text, p_ver int, p_exp text, p_prefs text) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_set_prefs(%L::uuid, %L::int, %L::timestamptz, %L::jsonb)', pg_temp.pidof(p_email), p_ver, p_exp, p_prefs)) $$;
create function pg_temp.w_pause(p_email text, p_ver int, p_exp text, p_weeks int) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_pause(%L::uuid, %L::int, %L::timestamptz, %L::int)', pg_temp.pidof(p_email), p_ver, p_exp, p_weeks)) $$;
create function pg_temp.w_unsub(p_email text, p_ver int, p_exp text, p_undo boolean) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_unsubscribe(%L::uuid, %L::int, %L::timestamptz, %L::boolean)', pg_temp.pidof(p_email), p_ver, p_exp, p_undo)) $$;
create function pg_temp.w_undo(p_email text, p_ver int, p_nonce text) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_undo(%L::uuid, %L::int, %L::uuid)', pg_temp.pidof(p_email), p_ver, p_nonce)) $$;
create function pg_temp.w_del(p_email text, p_ver int, p_exp text) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_delete(%L::uuid, %L::int, %L::timestamptz)', pg_temp.pidof(p_email), p_ver, p_exp)) $$;
create function pg_temp.w_fresh(p_email text, p_ver int) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_fresh_link(%L::uuid, %L::int, NULL::bytea)', pg_temp.pidof(p_email), p_ver)) $$;
-- outbox worker RPCs
create function pg_temp.fill(p_ob uuid, p_text text) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_outbox_fill(%L::uuid, %L)', p_ob, p_text)) $$;
create function pg_temp.st(p_ob uuid) returns text language sql as $$
  select coalesce((select o.state from private.nl_outbox o where o.id = p_ob), '<none>') $$;
create function pg_temp.wb(p_worker uuid) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_worker_begin(%L::uuid)', p_worker)) $$;
create function pg_temp.claim_ids(p_worker uuid, p_limit int) returns text language sql as $$
  select pg_temp.sv(format($q$(select coalesce(string_agg(c.id::text, ',' order by c.id), '') from public.svc_nl_outbox_claim(%L::uuid, %s) c)$q$,
                           p_worker, p_limit)) $$;
create function pg_temp.prep(p_ob uuid, p_worker uuid) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_prepare(%L, %L::uuid)', 'ob:' || p_ob, p_worker)) $$;
create function pg_temp.br(p_class text, p_key text) returns text language sql as $$
  select pg_temp.sv(format('public.svc_nl_budget_reserve(%L, %L)', p_class, p_key)) $$;
-- provider event: p_emails are hashed here
create function pg_temp.pe(p_svix text, p_type text, p_kind text default null, p_emails text[] default '{}',
                           p_pid text default null, p_ref text default null) returns text language plpgsql as $$
declare v_h text;
begin
  select 'array[' || coalesce(string_agg(pg_temp.bh(e), ','), '') || ']::bytea[]' into v_h from unnest(p_emails) e;
  return pg_temp.sv(format('public.svc_nl_provider_event(%L, %L, %L, %s, %L, %L)', p_svix, p_type, p_kind, coalesce(v_h, 'array[]::bytea[]'), p_pid, p_ref));
end $$;
-- settings: back to the shipped row (settings0) with enrollment open
create temp table settings0 as select * from private.nl_settings;
create function pg_temp.rs() returns void language plpgsql as $$
begin
  delete from private.nl_settings;
  insert into private.nl_settings select * from settings0;
  update private.nl_settings set enroll_open = true;
end $$;

select pg_temp.mk_admin();
delete from vault.secrets where name in ('project_url', 'nl_function_url', 'nl_cron_secret');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-01 tables, RLS, no privileges, nl_prefs columns
-- ---------------------------------------------------------------------------------------------------------------------
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relkind = 'r'
              and c.relname = any (array['nl_abuse_counters','nl_alerts','nl_challenges','nl_consent_log','nl_mail_budget','nl_mail_reservations',
                'nl_outbox','nl_prefs','nl_provider_events','nl_settings','nl_subscribers','nl_suppressions','nl_worker'])),
          13, 'AC-N1-01 13 private.nl_* tables (N1 set only)');
select is((select array_agg(c.relname::text order by c.relname::text collate "C") from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relkind = 'r'
              and c.relname = any (array['nl_abuse_counters','nl_alerts','nl_challenges','nl_consent_log','nl_mail_budget','nl_mail_reservations',
                'nl_outbox','nl_prefs','nl_provider_events','nl_settings','nl_subscribers','nl_suppressions','nl_worker'])),
          array['nl_abuse_counters','nl_alerts','nl_challenges','nl_consent_log','nl_mail_budget','nl_mail_reservations','nl_outbox',
                'nl_prefs','nl_provider_events','nl_settings','nl_subscribers','nl_suppressions','nl_worker'],
          'AC-N1-01 the table names are the N1 set');
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relkind = 'r'
              and c.relname = any (array['nl_abuse_counters','nl_alerts','nl_challenges','nl_consent_log','nl_mail_budget','nl_mail_reservations',
                'nl_outbox','nl_prefs','nl_provider_events','nl_settings','nl_subscribers','nl_suppressions','nl_worker'])
              and c.relrowsecurity and c.relforcerowsecurity),
          13, 'AC-N1-01 RLS enabled and forced on all 13');
select is((select count(*)::int from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relname like 'nl\_%'), 0, 'AC-N1-01 no policies');
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relkind = 'r' and c.relname like 'nl\_%'
              and (has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                   or has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))), 0, 'AC-N1-01 anon holds no privilege on any table');
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relkind = 'r' and c.relname like 'nl\_%'
              and (has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                   or has_any_column_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))), 0, 'AC-N1-01 authenticated holds no privilege on any table');
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relkind = 'r' and c.relname like 'nl\_%'
              and (has_table_privilege('service_role', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                   or has_any_column_privilege('service_role', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))), 0, 'AC-N1-01 service_role holds no privilege on any table');
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relkind = 'S' and c.relname like 'nl\_%'
              and (has_sequence_privilege('anon', c.oid, 'USAGE,SELECT,UPDATE') or has_sequence_privilege('authenticated', c.oid, 'USAGE,SELECT,UPDATE')
                   or has_sequence_privilege('service_role', c.oid, 'USAGE,SELECT,UPDATE'))), 0, 'AC-N1-01 no role holds a privilege on the newsletter sequences');
select ok(pg_temp.x('anon', 'select 1 from private.nl_settings') like 'ERR:42501|%', 'AC-N1-01 anon cannot read private.nl_settings');
select ok(pg_temp.x('authenticated', 'select 1 from private.nl_subscribers') like 'ERR:42501|%', 'AC-N1-01 authenticated cannot read private.nl_subscribers');
select ok(pg_temp.x('service_role', 'select 1 from private.nl_outbox') like 'ERR:42501|%', 'AC-N1-01 service_role cannot read private.nl_outbox');
select is((select array_agg(a.attname::text order by a.attnum) from pg_attribute a
            where a.attrelid = 'private.nl_prefs'::regclass and a.attnum > 0 and not a.attisdropped),
          array['subscriber_id','weekly','monthly','updated_at'], 'AC-N1-01 nl_prefs holds weekly and monthly only');
select is((select count(*)::int from pg_attribute a where a.attrelid = 'private.nl_prefs'::regclass and a.attnum > 0 and not a.attisdropped
              and a.attname in ('weekend', 'areas', 'categories')), 0, 'AC-N1-01 nl_prefs has no weekend, areas or categories column');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-02 subscribe: normalize, one pending row, one 7-day challenge, one awaiting_payload outbox row, bad prefs -> none
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-02 10:00:00+00';
select pg_temp.rs();
select is(pg_temp.sub(' A@Example.test ', 1), 'confirm', 'AC-N1-02 " A@Example.test " -> act = confirm');
select is((select count(*)::int from private.nl_subscribers where email = 'a@example.test' and status = 'pending'
              and email_hash = pg_temp.hq('a@example.test')), 1, 'AC-N1-02 one pending subscriber with the normalized address and its hash');
select is((select count(*)::int from private.nl_challenges where secret_hash = pg_temp.hq('nl-challenge-secret-1')
              and email_hash = pg_temp.hq('a@example.test') and expires_at = '2026-12-09 10:00:00+00'), 1, 'AC-N1-02 one challenge (H1) expiring 2026-12-09 10:00Z');
select ok((select intent -> 'prefs' = '{"weekly":true,"monthly":true}'::jsonb and intent ->> 'kind' = 'subscribe' from private.nl_challenges
            where secret_hash = pg_temp.hq('nl-challenge-secret-1')), 'AC-N1-02 the intent prefs are weekly true, monthly true');
select is((select count(*)::int from private.nl_outbox o join private.nl_challenges c on c.id = o.challenge_id
            where c.secret_hash = pg_temp.hq('nl-challenge-secret-1') and o.kind = 'confirm' and o.state = 'awaiting_payload'
              and o.payload_text is null), 1, 'AC-N1-02 one outbox row awaiting_payload');
select is(pg_temp.jk((select txt from tr where label = 'sub:1'), 'masked'), 'a•••@example.test', 'AC-N1-02 the answer carries the masked address');
select is(pg_temp.sub('b@example.test', 9, null, '{"weekend":true}'), 'none', 'AC-N1-02 p_prefs {"weekend":true} -> none');
select is((select count(*)::int from private.nl_subscribers where email = 'b@example.test'), 0, 'AC-N1-02 ... and no row is created');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-03 per-address limits: 10-minute rule and 3 in 24 h by fixed UTC hour buckets
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-02 10:05:00+00';
select is(pg_temp.sub('a@example.test', 2), 'none', 'AC-N1-03 10:05Z -> none (10-minute rule)');
set local nl.now = '2026-12-02 10:11:00+00';
select is(pg_temp.sub('a@example.test', 3), 'confirm', 'AC-N1-03 10:11Z -> confirm (2nd)');
select is((select n::int from private.nl_abuse_counters where scope = 'sub_addr' and key = pg_temp.hq('a@example.test')
            and hour_start = '2026-12-02 10:00:00+00'), 2, 'AC-N1-03 bucket 10:00Z n = 2');
set local nl.now = '2026-12-02 11:30:00+00';
select is(pg_temp.sub('a@example.test', 4), 'confirm', 'AC-N1-03 11:30Z -> confirm (3rd)');
select is((select n::int from private.nl_abuse_counters where scope = 'sub_addr' and key = pg_temp.hq('a@example.test')
            and hour_start = '2026-12-02 11:00:00+00'), 1, 'AC-N1-03 bucket 11:00Z n = 1');
set local nl.now = '2026-12-02 12:00:00+00';
create temp table cnt3 as select pg_temp.snap('private.nl_abuse_counters') s;
select is(pg_temp.sub('a@example.test', 5), 'none', 'AC-N1-03 12:00Z -> none (sum 3)');
select ok((select pg_temp.snap('private.nl_abuse_counters') = s from cnt3), 'AC-N1-03 the refused call changes no counter row');
set local nl.now = '2026-12-03 09:59:00+00';
select is(pg_temp.sub('a@example.test', 6), 'none', 'AC-N1-03 2026-12-03 09:59Z -> none (bucket 10:00Z still inside 24 h)');
set local nl.now = '2026-12-03 10:01:00+00';
select is(pg_temp.sub('a@example.test', 7), 'confirm', 'AC-N1-03 2026-12-03 10:01Z -> confirm (bucket 10:00Z dropped, sum 1)');
select is((select count(*)::int from private.nl_challenges where email_hash = pg_temp.hq('a@example.test')), 4, 'AC-N1-03 four challenges in all (refused calls made none)');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-04 IP and global limits (fixed UTC hour buckets). A refused call consumes nothing.
-- ---------------------------------------------------------------------------------------------------------------------
update private.nl_settings set trust_xff = true;
set local nl.now = '2026-12-05 10:00:00+00';
select is((select count(*)::int from generate_series(1, 10) i where pg_temp.sub('ip' || i || '@example.test', 4000 + i, 'ip-key-1') = 'confirm'),
          10, 'AC-N1-04 trust_xff: 10 addresses with one ip key in one UTC hour -> 10 confirm');
create temp table cnt4 as select pg_temp.snap('private.nl_abuse_counters') s;
select is(pg_temp.sub('ip11@example.test', 4011, 'ip-key-1'), 'none', 'AC-N1-04 the 11th -> none');
select ok((select pg_temp.snap('private.nl_abuse_counters') = s from cnt4), 'AC-N1-04 a refused call leaves every counter row unchanged');
select is((select count(*)::int from private.nl_subscribers where email = 'ip11@example.test'), 0, 'AC-N1-04 ... and creates no subscriber');
select is((select n::int from private.nl_abuse_counters where scope = 'sub_ip' and key = pg_temp.hq('ip-key-1')
            and hour_start = '2026-12-05 10:00:00+00'), 10, 'AC-N1-04 the ip bucket holds 10');
set local nl.now = '2026-12-05 11:00:00+00';
select is(pg_temp.sub('ip11@example.test', 4011, 'ip-key-1'), 'confirm', 'AC-N1-04 first call in the next hour -> confirm');
update private.nl_settings set trust_xff = false;
set local nl.now = '2026-12-05 12:00:00+00';
select is((select count(*)::int from generate_series(1, 11) i where pg_temp.sub('nip' || i || '@example.test', 4100 + i, 'ip-key-2') = 'confirm'),
          11, 'AC-N1-04 trust_xff false: the 11th with the same ip key -> confirm too');
select is((select count(*)::int from private.nl_abuse_counters where scope = 'sub_ip' and key = pg_temp.hq('ip-key-2')), 0, 'AC-N1-04 ... and no ip counter is kept');
set local nl.now = '2026-12-05 13:00:00+00';
select is((select count(*)::int from generate_series(1, 50) i where pg_temp.sub('g' || i || '@example.test', 4200 + i) = 'confirm'),
          50, 'AC-N1-04 50 distinct addresses in one hour -> 50 confirm');
create temp table cnt4b as select pg_temp.snap('private.nl_abuse_counters') s;
select is(pg_temp.sub('g51@example.test', 4251), 'none', 'AC-N1-04 the 51st -> none');
select ok((select pg_temp.snap('private.nl_abuse_counters') = s from cnt4b), 'AC-N1-04 ... and the counters are unchanged');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-05 sequential counterparts of the two concurrency cases (the barrier version is in newsletter-concurrency.dbtest.mjs)
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-05 14:00:00+00';
select is(pg_temp.sub('race@example.test', 5001), 'confirm', 'AC-N1-05 first call for a new address -> confirm');
select is(pg_temp.sub('race@example.test', 5002), 'none', 'AC-N1-05 the second call for it -> none');
select is((select count(*)::int from private.nl_challenges where email_hash = pg_temp.hq('race@example.test')), 1, 'AC-N1-05 exactly one challenge');
select is((select count(*)::int from private.nl_outbox o join private.nl_subscribers s on s.id = o.subscriber_id where s.email = 'race@example.test'), 1, 'AC-N1-05 exactly one outbox row');
set local nl.now = '2026-12-05 15:00:00+00';
select is((select count(*)::int from generate_series(1, 60) i where pg_temp.sub('r' || i || '@example.test', 5100 + i) = 'confirm'),
          50, 'AC-N1-05 60 addresses in one hour -> exactly 50 confirm');
select is((select count(*)::int from generate_series(1, 60) i where exists (select 1 from private.nl_subscribers s where s.email = 'r' || i || '@example.test')),
          50, 'AC-N1-05 ... and exactly 50 subscriber rows');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-06 closed enrollment, rehearsal allowlist, unreadable settings
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-06 10:00:00+00';
update private.nl_settings set enroll_open = false, rehearsal_hashes = array[private.nl_hash('rehearse@example.test')];
select is(pg_temp.sub('normal@example.test', 6001), 'none', 'AC-N1-06 enroll_open false: a normal address -> none');
select is((select count(*)::int from private.nl_subscribers where email = 'normal@example.test'), 0, 'AC-N1-06 ... and no row');
select is(pg_temp.sub('rehearse@example.test', 6002), 'confirm', 'AC-N1-06 an address in rehearsal_hashes -> confirm');
select is((select rehearsal from private.nl_subscribers where email = 'rehearse@example.test'), true, 'AC-N1-06 ... and the subscriber has rehearsal = true');
delete from private.nl_settings;
select is(pg_temp.sub('nobody@example.test', 6003), 'none', 'AC-N1-06 settings row deleted -> none');
select is((select count(*)::int from private.nl_alerts where dedupe_key = 'limits_unreadable:2026-12-06' and kind = 'limits_unreadable'), 1,
          'AC-N1-06 ... and alert limits_unreadable:<date> exists');
select pg_temp.rs();

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-07 an active address gets `already` once per 24 h; its prefs row never changes
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-03 09:00:00+00';
select pg_temp.mkact('a07@example.test', 7001, '{"weekly":false}');
create temp table pf7 as select pg_temp.snap($q$(select p.* from private.nl_prefs p join private.nl_subscribers s on s.id = p.subscriber_id where s.email = 'a07@example.test')$q$) s;
set local nl.now = '2026-12-03 11:00:00+00';
select is(pg_temp.sub('a07@example.test', 7002), 'already', 'AC-N1-07 an active address -> already');
set local nl.now = '2026-12-03 11:30:00+00';
create temp table cnt7b as select pg_temp.snap('private.nl_abuse_counters') s;
select is(pg_temp.sub('a07@example.test', 7003), 'none', 'AC-N1-07 again within 24 h -> none');
select ok((select pg_temp.snap('private.nl_abuse_counters') = s from cnt7b), 'N1a-1 AC-N1-07 the none within 24 h leaves every counter row unchanged');
select is((select count(*)::int from private.nl_outbox o join private.nl_subscribers s on s.id = o.subscriber_id
            where s.email = 'a07@example.test' and o.kind = 'already'), 1, 'AC-N1-07 one already row');
select ok((select pg_temp.snap($q$(select p.* from private.nl_prefs p join private.nl_subscribers s on s.id = p.subscriber_id where s.email = 'a07@example.test')$q$) = s from pf7),
          'AC-N1-07 the nl_prefs row is unchanged in every column');
set local nl.now = '2026-12-04 12:00:00+00';
select is(pg_temp.sub('a07@example.test', 7004), 'already', 'AC-N1-07 beyond 24 h -> already again');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-08 a suppressed hash gets nothing and no row
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-06 11:00:00+00';
select ok(pg_temp.suppress('supp@example.test', 'manual') not like 'ERR:%', 'AC-N1-08 the tombstone is written (no subscriber needed)');
select is(pg_temp.sub('supp@example.test', 8001), 'none', 'AC-N1-08 a suppressed hash -> none');
select is((select count(*)::int from private.nl_subscribers where email = 'supp@example.test'), 0, 'AC-N1-08 ... and no subscriber row');
select is((select count(*)::int from private.nl_challenges where email_hash = pg_temp.hq('supp@example.test')), 0, 'AC-N1-08 ... and no challenge');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-09 svc_nl_outbox_fill: 10-minute window, JSON object only, nothing stored on refusal
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-04 10:00:00+00';
select is(pg_temp.sub('e09@example.test', 9001), 'confirm', 'AC-N1-09 setup: a confirm row for e09');
select is(pg_temp.sub('f09@example.test', 9002), 'confirm', 'AC-N1-09 setup: a confirm row for f09');
select is(pg_temp.fill(pg_temp.ob(9001), 'not json'), 'false', 'AC-N1-09 p_payload_text = ''not json'' -> false');
select is(pg_temp.fill(pg_temp.ob(9001), '[1,2]'), 'false', 'AC-N1-09 ''[1,2]'' (not an object) -> false');
select is((select state || '|' || coalesce(payload_text, '<null>') from private.nl_outbox where id = pg_temp.ob(9001)), 'awaiting_payload|<null>',
          'AC-N1-09 nothing is stored in either case');
set local nl.now = '2026-12-04 10:09:00+00';
select is(pg_temp.fill(pg_temp.ob(9001), '{"to":"e09@example.test","from":"x","subject":"Hello"}'), 'true', 'AC-N1-09 at +9 min -> true');
select is(pg_temp.st(pg_temp.ob(9001)), 'queued', 'AC-N1-09 ... and the row is queued');
select is((select payload_text from private.nl_outbox where id = pg_temp.ob(9001)), '{"to":"e09@example.test","from":"x","subject":"Hello"}', 'AC-N1-09 ... with the payload as given');
set local nl.now = '2026-12-04 10:11:00+00';
select is(pg_temp.fill(pg_temp.ob(9002), '{"to":"f09@example.test"}'), 'false', 'AC-N1-09 at +11 min -> false');
select is((select state || '|' || coalesce(payload_text, '<null>') from private.nl_outbox where id = pg_temp.ob(9002)), 'awaiting_payload|<null>', 'AC-N1-09 ... and nothing is stored');
select is(pg_temp.x('postgres', 'select private.nl_retention()'), 'OK', 'AC-N1-09 nl_retention() runs');
select is(pg_temp.st(pg_temp.ob(9002)), 'expired', 'AC-N1-09 ... and sets the late row expired');
select is(pg_temp.st(pg_temp.ob(9001)), 'queued', 'AC-N1-09 ... and leaves the queued row alone');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-10 confirm: grant, prefs = intent, supersede, used, superseded, expired
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-03 10:00:00+00';
select is(pg_temp.sub('a10@example.test', 10001), 'confirm', 'AC-N1-10 setup: first challenge');
set local nl.now = '2026-12-03 10:11:00+00';
select is(pg_temp.sub('a10@example.test', 10002), 'confirm', 'AC-N1-10 setup: second challenge');
set local nl.now = '2026-12-03 10:30:00+00';
select is(pg_temp.rc(pg_temp.conf(10001)), 'ok', 'AC-N1-10 svc_nl_confirm(H) -> ok');
select is((select status || '|' || token_version || '|' || (confirmed_at = '2026-12-03 10:30:00+00')::text from private.nl_subscribers where email = 'a10@example.test'),
          'active|1|true', 'AC-N1-10 active, version unchanged, confirmed_at from the clock');
select is((select p.weekly::text || '|' || p.monthly::text from private.nl_prefs p join private.nl_subscribers s on s.id = p.subscriber_id where s.email = 'a10@example.test'),
          'true|true', 'AC-N1-10 prefs = intent');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('a10@example.test') and action = 'grant'), 1, 'AC-N1-10 consent grant');
select ok((select consumed_at is not null from private.nl_challenges where secret_hash = pg_temp.hq(pg_temp.sec(10001))), 'AC-N1-10 the challenge is consumed');
select ok((select superseded_at = '2026-12-03 10:30:00+00' from private.nl_challenges where secret_hash = pg_temp.hq(pg_temp.sec(10002))),
          'AC-N1-10 the hash''s other open challenge gets superseded_at');
select is(pg_temp.rc(pg_temp.conf(10001)), 'ok', 'AC-N1-10 a 2nd call -> already (UI-B6)');
select is(pg_temp.jk(pg_temp.conf(10001), 'already'), 'true', 'AC-N1-10 a 2nd call carries already');
select is(pg_temp.rc(pg_temp.conf(10002)), 'ok', 'AC-N1-10 a superseded challenge -> already (UI-B6)');
select is(pg_temp.jk(pg_temp.conf(10002), 'already'), 'true', 'AC-N1-10 superseded carries already');
select is(pg_temp.rc(pg_temp.conf(10999)), 'unknown', 'AC-N1-10 an unknown secret -> unknown');
set local nl.now = '2026-12-04 12:00:00+00';
select is(pg_temp.sub('ex10@example.test', 10010), 'confirm', 'AC-N1-10 setup: a challenge for the expiry check');
set local nl.now = '2026-12-11 11:59:59+00';
select is(pg_temp.jk(pg_temp.peek(10010), 'masked'), 'e•••@example.test', 'AC-N1-10 peek one second before expiry -> ok with the masked address');
set local nl.now = '2026-12-11 12:00:00+00';
select is(pg_temp.rc(pg_temp.peek(10010)), 'expired', 'AC-N1-10 peek at exactly expires_at -> expired');
select is(pg_temp.rc(pg_temp.conf(10010)), 'expired', 'AC-N1-10 confirm at exactly expires_at -> expired');
select is((select status from private.nl_subscribers where email = 'ex10@example.test'), 'pending', 'AC-N1-10 ... and the subscriber stays pending');
set local nl.now = '2026-12-03 12:00:00+00';
select is(pg_temp.sub('cc10@example.test', 10020, null, '{"weekly":false}'), 'confirm', 'AC-N1-10 setup: intent {weekly:false}');
select is(pg_temp.rc(pg_temp.conf(10020)), 'ok', 'AC-N1-10 confirm ok');
select is((select p.weekly::text || '|' || p.monthly::text from private.nl_prefs p join private.nl_subscribers s on s.id = p.subscriber_id where s.email = 'cc10@example.test'),
          'false|true', 'AC-N1-10 a non-default intent is applied as given');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-11 suppression between subscribe and confirm
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-06 12:00:00+00';
select is(pg_temp.sub('sc11@example.test', 11001), 'confirm', 'AC-N1-11 setup: pending subscriber with a challenge');
select ok(pg_temp.suppress('sc11@example.test', 'complaint') not like 'ERR:%', 'AC-N1-11 suppress the hash');
select is(pg_temp.rc(pg_temp.conf(11001)), 'suppressed', 'AC-N1-11 confirm -> suppressed');
select is((select status from private.nl_subscribers where email = 'sc11@example.test'), 'suppressed', 'AC-N1-11 ... the status is not active');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('sc11@example.test') and action in ('grant', 'regrant')), 0, 'AC-N1-11 ... and no grant is logged');
select ok((select consumed_at is null from private.nl_challenges where secret_hash = pg_temp.hq(pg_temp.sec(11001))), 'AC-N1-11 ... and the challenge is not consumed');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-12 re-opt-in: version 2, regrant, the old token is stale
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-05 10:00:00+00';
select pg_temp.mkact('re12@example.test', 12001);
select is(pg_temp.rc(pg_temp.w_unsub('re12@example.test', 1, null, false)), 'ok', 'AC-N1-12 setup: unsubscribed at version 1');
set local nl.now = '2026-12-05 10:11:00+00';
select is(pg_temp.sub('re12@example.test', 12002), 'confirm', 'AC-N1-12 subscribing again from unsubscribed -> confirm');
select is(pg_temp.jk(pg_temp.conf(12002), 'version'), '2', 'AC-N1-12 confirm -> version 2');
select is((select status || '|' || token_version from private.nl_subscribers where email = 're12@example.test'), 'active|2', 'AC-N1-12 active at version 2');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('re12@example.test') and action = 'regrant'), 1, 'AC-N1-12 consent regrant');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('re12@example.test') and action = 'grant'), 1, 'AC-N1-12 ... after the original grant');
select is(pg_temp.rc(pg_temp.w_get('re12@example.test', 1, '2027-01-01 00:00:00+00')), 'stale', 'AC-N1-12 svc_nl_get_prefs(public_id, 1, future) -> stale');
select is(pg_temp.rc(pg_temp.w_get('re12@example.test', 2, '2027-01-01 00:00:00+00')), 'ok', 'AC-N1-12 version 2 -> ok');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-13 get_prefs expiry edge, masked address
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-03 10:00:00+00';
select pg_temp.mkact('a13@example.test', 13001);
set local nl.now = '2026-12-03 10:30:00+00';
select is(pg_temp.rc(pg_temp.w_get('a13@example.test', 1, '2026-12-03 10:30:00+00')), 'expired', 'AC-N1-13 p_exp = nl_now() -> expired');
select is(pg_temp.rc(pg_temp.w_get('a13@example.test', 1, NULL)), 'expired', 'AC-N1-13 a null expiry counts as expired');
select is(pg_temp.jk(pg_temp.w_get('a13@example.test', 1, '2026-12-03 10:30:01+00'), 'masked'), 'a•••@example.test', 'AC-N1-13 nl_now() + 1 s -> ok with masked a•••@example.test');
select is(pg_temp.jn(pg_temp.w_get('a13@example.test', 1, '2026-12-03 10:30:01+00'), array['prefs', 'weekly']), 'true', 'AC-N1-13 ... and the prefs');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-14 set_prefs
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-03 12:00:00+00';
select pg_temp.mkact('a14@example.test', 14001);
select is(pg_temp.jn(pg_temp.w_set('a14@example.test', 1, '2026-12-10 12:00:00+00', '{"weekly":false}'), array['prefs', 'weekly']), 'false', 'AC-N1-14 {"weekly":false} -> weekly false');
select is((select p.weekly::text || '|' || p.monthly::text from private.nl_prefs p join private.nl_subscribers s on s.id = p.subscriber_id where s.email = 'a14@example.test'),
          'false|true', 'AC-N1-14 ... monthly unchanged');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('a14@example.test') and action = 'prefs'), 1, 'AC-N1-14 consent prefs');
select is(pg_temp.rc(pg_temp.w_set('a14@example.test', 1, '2026-12-10 12:00:00+00', '{"areas":["truckee"]}')), 'bad_prefs', 'AC-N1-14 {"areas":["truckee"]} -> bad_prefs');
select is(pg_temp.rc(pg_temp.w_set('a14@example.test', 1, '2026-12-10 12:00:00+00', '{"weekend":true}')), 'bad_prefs', 'AC-N1-14 {"weekend":true} -> bad_prefs');
select is(pg_temp.rc(pg_temp.w_set('a14@example.test', 1, '2026-12-10 12:00:00+00', '{"weekly":"no"}')), 'bad_prefs', 'AC-N1-14 a non-boolean value -> bad_prefs');
select is(pg_temp.rc(pg_temp.w_set('a14@example.test', 1, '2026-12-10 12:00:00+00', '[true]')), 'bad_prefs', 'AC-N1-14 a non-object -> bad_prefs');
select is((select p.weekly::text || '|' || p.monthly::text from private.nl_prefs p join private.nl_subscribers s on s.id = p.subscriber_id where s.email = 'a14@example.test'),
          'false|true', 'AC-N1-14 refused calls change nothing');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('a14@example.test') and action = 'prefs'), 1, 'AC-N1-14 ... and log nothing');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-15 page unsubscribe: undo nonce and expiry set once, one revoke; one-click gives no nonce
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-02 11:45:00+00';
select pg_temp.mkact('u15@example.test', 15001);
set local nl.now = '2026-12-02 12:00:00+00';
create temp table r15 as select pg_temp.w_unsub('u15@example.test', 1, null, true) txt;
select is(pg_temp.rc((select txt from r15)), 'ok', 'AC-N1-15 page unsubscribe with p_issue_undo -> ok');
select is((select status || '|' || token_version from private.nl_subscribers where email = 'u15@example.test'), 'unsubscribed|1', 'AC-N1-15 unsubscribed, version unchanged');
select ok((select undo_expires_at = '2027-01-01 12:00:00+00' and undo_nonce is not null from private.nl_subscribers where email = 'u15@example.test'),
          'AC-N1-15 undo_expires_at = 2027-01-01 12:00Z with a nonce');
select is(pg_temp.jk((select txt from r15), 'undo_nonce'), (select undo_nonce::text from private.nl_subscribers where email = 'u15@example.test'), 'AC-N1-15 the answer carries the stored nonce');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('u15@example.test') and action = 'revoke'), 1, 'AC-N1-15 consent revoke');
create temp table s15 as select undo_nonce::text n, undo_expires_at e from private.nl_subscribers where email = 'u15@example.test';
set local nl.now = '2026-12-02 13:00:00+00';
create temp table r15b as select pg_temp.w_unsub('u15@example.test', 1, null, true) txt;
select is(pg_temp.jk((select txt from r15b), 'undo_nonce'), (select n from s15), 'AC-N1-15 again at 13:00Z -> the same nonce');
select ok((select undo_expires_at = (select e from s15) from private.nl_subscribers where email = 'u15@example.test'), 'AC-N1-15 ... the same expiry (never extended)');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('u15@example.test') and action = 'revoke'), 1, 'AC-N1-15 ... and no second revoke');
select pg_temp.mkact('oc15@example.test', 15002);
create temp table r15c as select pg_temp.w_unsub('oc15@example.test', 1, null, false) txt;
select is(pg_temp.rc((select txt from r15c)), 'ok', 'AC-N1-15 a one-click call on an active subscriber -> ok');
select is(pg_temp.jk((select txt from r15c), 'undo_nonce'), '<null>', 'AC-N1-15 ... with undo_nonce = null');
select is((select status || '|' || coalesce(undo_nonce::text, '<null>') from private.nl_subscribers where email = 'oc15@example.test'), 'unsubscribed|<null>', 'AC-N1-15 ... and none stored');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-16 unsubscribe fences this subscriber's queued / awaiting rows; attempting rows are caught by prepare
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-13 10:00:00+00';
select pg_temp.rs();
delete from private.nl_outbox;
select pg_temp.mkact('u16a@example.test', 16001);
set local nl.now = '2026-12-13 10:11:00+00';
select is(pg_temp.sub('u16a@example.test', 16002), 'already', 'AC-N1-16 setup: an already row');
select is(pg_temp.fill(pg_temp.ob(16002), '{"to":"u16a@example.test"}'), 'true', 'AC-N1-16 ... filled and queued');
set local nl.now = '2026-12-13 10:22:00+00';
insert into tr select 'fresh16', pg_temp.w_fresh('u16a@example.test', 1);
select is(pg_temp.jk((select txt from tr where label = 'fresh16'), 'act'), 'fresh_link', 'AC-N1-16 setup: a fresh_link row left awaiting_payload');
select is((select count(*)::int from private.nl_outbox o join private.nl_subscribers s on s.id = o.subscriber_id
            where s.email = 'u16a@example.test' and o.state in ('awaiting_payload', 'queued')), 3, 'AC-N1-16 three open rows (confirm, already, fresh_link)');
select is(pg_temp.rc(pg_temp.w_unsub('u16a@example.test', 1, null, false)), 'ok', 'AC-N1-16 unsubscribe');
select is((select count(*)::int from private.nl_outbox o join private.nl_subscribers s on s.id = o.subscriber_id
            where s.email = 'u16a@example.test' and o.state = 'skipped_revoked' and o.payload_text is null and o.done_at is not null), 3,
          'AC-N1-16 all three rows are skipped_revoked with null payload_text');
-- (b) a row already attempting: unsubscribe leaves it, the next prepare answers revoked
set local nl.now = '2026-12-13 11:00:00+00';
select pg_temp.mkact('u16b@example.test', 16010);
set local nl.now = '2026-12-13 11:11:00+00';
select is(pg_temp.sub('u16b@example.test', 16011), 'already', 'AC-N1-16 setup: an already row for u16b');
select is(pg_temp.fill(pg_temp.ob(16011), '{"to":"u16b@example.test"}'), 'true', 'AC-N1-16 ... queued');
select is(pg_temp.wb('00000000-0000-4000-8000-000000000016'), 'true', 'AC-N1-16 worker lease taken');
select is(pg_temp.claim_ids('00000000-0000-4000-8000-000000000016', 500), pg_temp.ob(16011)::text, 'AC-N1-16 the row is claimed');
select is(pg_temp.jk(pg_temp.prep(pg_temp.ob(16011), '00000000-0000-4000-8000-000000000016'), 'go'), 'true', 'AC-N1-16 prepare before the unsubscribe -> go:true');
select is(pg_temp.st(pg_temp.ob(16011)), 'attempting', 'AC-N1-16 ... the row is attempting');
select is(pg_temp.rc(pg_temp.w_unsub('u16b@example.test', 1, null, false)), 'ok', 'AC-N1-16 unsubscribe after prepare');
select is(pg_temp.st(pg_temp.ob(16011)), 'attempting', 'AC-N1-16 ... leaves the attempting row to prepare');
select is(pg_temp.jk(pg_temp.prep(pg_temp.ob(16011), '00000000-0000-4000-8000-000000000016'), 'code'), 'revoked', 'AC-N1-16 the next prepare -> revoked');
select is((select state || '|' || coalesce(payload_text, '<null>') from private.nl_outbox where id = pg_temp.ob(16011)), 'skipped_revoked|<null>', 'AC-N1-16 ... the row is skipped_revoked, payload erased');
-- (c) unsubscribe first: the row is gone from the worker's reach, prepare never says go
set local nl.now = '2026-12-13 12:00:00+00';
select pg_temp.mkact('u16c@example.test', 16020);
set local nl.now = '2026-12-13 12:11:00+00';
select is(pg_temp.sub('u16c@example.test', 16021), 'already', 'AC-N1-16 setup: an already row for u16c');
select is(pg_temp.fill(pg_temp.ob(16021), '{"to":"u16c@example.test"}'), 'true', 'AC-N1-16 ... queued');
select is(pg_temp.rc(pg_temp.w_unsub('u16c@example.test', 1, null, false)), 'ok', 'AC-N1-16 unsubscribe first');
select is(pg_temp.claim_ids('00000000-0000-4000-8000-000000000016', 500), '', 'AC-N1-16 ... nothing is claimable');
select is(pg_temp.jk(pg_temp.prep(pg_temp.ob(16021), '00000000-0000-4000-8000-000000000016'), 'go'), 'false', 'AC-N1-16 prepare afterwards -> go:false');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-17 undo
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-02 14:00:00+00';
select pg_temp.mkact('u17@example.test', 17001);
select pg_temp.mkact('u17b@example.test', 17002);
select is(pg_temp.rc(pg_temp.w_unsub('u17@example.test', 1, null, true)), 'ok', 'AC-N1-17 setup: unsubscribed with an undo nonce');
create temp table n17 as select undo_nonce::text n from private.nl_subscribers where email = 'u17@example.test';
set local nl.now = '2026-12-02 15:00:00+00';
select is(pg_temp.rc(pg_temp.w_undo('u17@example.test', 1, (select n from n17))), 'ok', 'AC-N1-17 undo before expiry -> ok');
select is((select status from private.nl_subscribers where email = 'u17@example.test'), 'active', 'AC-N1-17 ... active');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('u17@example.test') and action = 'undo'), 1, 'AC-N1-17 consent undo');
select is(pg_temp.rc(pg_temp.w_undo('u17@example.test', 1, (select n from n17))), 'used', 'AC-N1-17 a second undo -> used');
set local nl.now = '2026-12-02 16:00:00+00';
select is(pg_temp.rc(pg_temp.w_unsub('u17@example.test', 1, null, true)), 'ok', 'AC-N1-17 unsubscribe again for the expiry check');
create temp table n17b as select undo_nonce::text n, undo_expires_at e from private.nl_subscribers where email = 'u17@example.test';
select ok((select e = '2027-01-01 16:00:00+00' from n17b), 'AC-N1-17 ... the new expiry is 30 days from the new unsubscribe');
set local nl.now = '2027-01-01 16:00:00+00';
select is(pg_temp.rc(pg_temp.w_undo('u17@example.test', 1, (select n from n17b))), 'expired', 'AC-N1-17 at exactly undo_expires_at -> expired');
select is((select status from private.nl_subscribers where email = 'u17@example.test'), 'unsubscribed', 'AC-N1-17 ... and the status is unchanged');
set local nl.now = '2026-12-02 16:30:00+00';
select is(pg_temp.rc(pg_temp.w_unsub('u17b@example.test', 1, null, true)), 'ok', 'AC-N1-17 setup: u17b unsubscribed with a nonce');
create temp table n17c as select undo_nonce::text n from private.nl_subscribers where email = 'u17b@example.test';
select ok(pg_temp.suppress('u17b@example.test', 'manual') not like 'ERR:%', 'AC-N1-17 u17b is suppressed');
select is(pg_temp.rc(pg_temp.w_undo('u17b@example.test', 1, (select n from n17c))), 'suppressed', 'AC-N1-17 undo of a suppressed hash -> suppressed');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-18 pause: Pacific date + 7 * weeks
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-02 18:00:00+00';
select pg_temp.mkact('u18@example.test', 18001);
select is(pg_temp.rc(pg_temp.w_pause('u18@example.test', 1, '2026-12-20 00:00:00+00', 4)), 'ok', 'AC-N1-18 pause 4 weeks -> ok');
select is((select paused_until::text from private.nl_subscribers where email = 'u18@example.test'), '2026-12-30', 'AC-N1-18 paused_until = 2026-12-30');
select is(pg_temp.jk(pg_temp.w_pause('u18@example.test', 1, '2026-12-20 00:00:00+00', 4), 'paused_until'), '2026-12-30', 'AC-N1-18 the answer shows it');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('u18@example.test') and action = 'pause'), 2, 'AC-N1-18 consent pause (one per call)');
set local nl.now = '2026-12-03 02:00:00+00';
select pg_temp.w_pause('u18@example.test', 1, '2026-12-20 00:00:00+00', 1);
select is((select paused_until::text from private.nl_subscribers where email = 'u18@example.test'), '2026-12-09', 'AC-N1-18 02:00Z on the 3rd is still the 2nd in Pacific: 1 week -> 2026-12-09');
select ok(pg_temp.err(pg_temp.w_pause('u18@example.test', 1, '2026-12-20 00:00:00+00', 0), '22023', 'invalid_input', 'weeks'), 'AC-N1-18 0 weeks -> invalid_input');
select ok(pg_temp.err(pg_temp.w_pause('u18@example.test', 1, '2026-12-20 00:00:00+00', 13), '22023', 'invalid_input', 'weeks'), 'AC-N1-18 13 weeks -> invalid_input');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-19 delete
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-09 10:00:00+00';
select pg_temp.mkact('u19@example.test', 19001);
create temp table sid19 as select id from private.nl_subscribers where email = 'u19@example.test';
set local nl.now = '2026-12-09 10:11:00+00';
select is(pg_temp.sub('u19@example.test', 19002), 'already', 'AC-N1-19 setup: an already row');
select is(pg_temp.fill(pg_temp.ob(19002), '{"to":"u19@example.test"}'), 'true', 'AC-N1-19 ... with a payload naming the address');
select is((select count(*)::int from private.nl_outbox where payload_text like '%u19@example.test%'), 1, 'AC-N1-19 the address is in one payload before the delete');
select is(pg_temp.rc(pg_temp.w_del('u19@example.test', 1, '2026-12-16 00:00:00+00')), 'ok', 'AC-N1-19 delete -> ok');
select is((select count(*)::int from private.nl_subscribers where email_hash = pg_temp.hq('u19@example.test')), 0, 'AC-N1-19 no nl_subscribers row');
select is((select count(*)::int from private.nl_prefs where subscriber_id = (select id from sid19)), 0, 'AC-N1-19 no nl_prefs row');
select is((select count(*)::int from private.nl_outbox where subscriber_id = (select id from sid19)), 0, 'AC-N1-19 no nl_outbox row');
select is((select count(*)::int from private.nl_challenges where email_hash = pg_temp.hq('u19@example.test')), 0, 'AC-N1-19 no nl_challenges row');
select is((select count(*)::int from private.nl_suppressions where email_hash = pg_temp.hq('u19@example.test')), 0, 'AC-N1-19 no tombstone was made');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('u19@example.test')), 2, 'AC-N1-19 consent rows remain (grant, delete)');
select is((select count(*)::int from private.nl_consent_log l where l::text like '%u19@example.test%' or l::text like '%u19%'), 0, 'AC-N1-19 ... and hold no address');
select is(pg_temp.rc(pg_temp.conf(19001)), 'unknown', 'AC-N1-19 an earlier challenge secret of the hash -> unknown');
select is((select count(*)::int from private.nl_outbox where payload_text like '%u19@example.test%' or payload_text like '%a@example.test%'), 0, 'AC-N1-19 a scan of payload_text finds no deleted address');
select is(pg_temp.rc(pg_temp.w_get('u19@example.test', 1, '2026-12-16 00:00:00+00')), 'gone', 'AC-N1-19 the deleted subscriber''s token -> gone');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-20 svc_nl_suppress
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-09 12:00:00+00';
select pg_temp.mkact('u20@example.test', 20001);
set local nl.now = '2026-12-09 12:11:00+00';
select is(pg_temp.sub('u20@example.test', 20002), 'already', 'AC-N1-20 setup: an already row');
select is(pg_temp.fill(pg_temp.ob(20002), '{"to":"u20@example.test"}'), 'true', 'AC-N1-20 ... queued with a payload');
select ok(pg_temp.suppress('u20@example.test', 'complaint') not like 'ERR:%', 'AC-N1-20 svc_nl_suppress(h, ''complaint'')');
select is((select reason from private.nl_suppressions where email_hash = pg_temp.hq('u20@example.test')), 'complaint', 'AC-N1-20 tombstone with the reason');
select is((select status from private.nl_subscribers where email = 'u20@example.test'), 'suppressed', 'AC-N1-20 subscriber suppressed');
select is((select state || '|' || coalesce(payload_text, '<null>') from private.nl_outbox where id = pg_temp.ob(20002)), 'skipped_revoked|<null>', 'AC-N1-20 outbox fenced, payload erased');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('u20@example.test') and action = 'suppress'), 1, 'AC-N1-20 consent suppress');
select ok(pg_temp.suppress('u20@example.test', 'complaint') not like 'ERR:%', 'AC-N1-20 a repeat call is accepted');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('u20@example.test') and action = 'suppress'), 1, 'AC-N1-20 ... and logs nothing new');
set local nl.now = '2026-12-09 12:30:00+00';
select is(pg_temp.sub('u20@example.test', 20003), 'none', 'AC-N1-20 then subscribe -> none');
select is(pg_temp.rc(pg_temp.w_undo('u20@example.test', 1, '00000000-0000-4000-8000-0000000000aa')), 'suppressed', 'AC-N1-20 then undo -> suppressed');
select ok(pg_temp.err(pg_temp.suppress('u20@example.test', 'spam'), '22023', 'invalid_input', 'reason'), 'AC-N1-20 an unknown reason -> invalid_input');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-21 consent log is append-only; retention keeps 5 years
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-02 10:00:00+00';
insert into private.nl_consent_log (email_hash, action, at) values
  (pg_temp.hq('c21a@example.test'), 'grant', '2021-12-02 09:59:59+00'),     -- 5 years + 1 s old
  (pg_temp.hq('c21b@example.test'), 'grant', '2021-12-02 10:00:01+00');     -- 5 years - 1 s old
select ok(pg_temp.x('postgres', $$update private.nl_consent_log set action = 'revoke' where email_hash = extensions.digest('c21b@example.test', 'sha256')$$)
          like 'ERR:55000|nl_consent_log_append_only|%', 'AC-N1-21 UPDATE by postgres raises');
select ok(pg_temp.x('service_role', $$update private.nl_consent_log set action = 'revoke' where email_hash = extensions.digest('c21b@example.test', 'sha256')$$)
          like 'ERR:%', 'AC-N1-21 UPDATE by service_role raises');
select ok(pg_temp.x('postgres', $$delete from private.nl_consent_log where email_hash = extensions.digest('c21b@example.test', 'sha256')$$)
          like 'ERR:55000|nl_consent_log_append_only|%', 'AC-N1-21 DELETE outside nl_retention() raises');
select ok(pg_temp.x('postgres', 'truncate private.nl_consent_log') like 'ERR:55000|nl_consent_log_append_only|%', 'AC-N1-21 TRUNCATE raises');
select is(pg_temp.x('postgres', 'select private.nl_retention()'), 'OK', 'AC-N1-21 nl_retention() runs');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('c21a@example.test')), 0, 'AC-N1-21 a row 5 years + 1 s old is deleted');
select is((select count(*)::int from private.nl_consent_log where email_hash = pg_temp.hq('c21b@example.test')), 1, 'AC-N1-21 a row 5 years - 1 s old is kept');
select ok(pg_temp.x('postgres', $$delete from private.nl_consent_log where email_hash = extensions.digest('c21b@example.test', 'sha256')$$)
          like 'ERR:55000|%', 'AC-N1-21 the delete guard is closed again after the retention run');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-22 retention
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-20 12:00:00+00';
insert into private.nl_subscribers (email, email_hash, status, source, created_at) values
  ('p22a@example.test', pg_temp.hq('p22a@example.test'), 'pending', 'sheet', '2026-12-12 13:00:00+00'),
  ('p22b@example.test', pg_temp.hq('p22b@example.test'), 'pending', 'sheet', '2026-12-12 11:00:00+00');
insert into private.nl_challenges (secret_hash, email_hash, intent, created_at, expires_at) values
  (pg_temp.hq('p22a-secret'), pg_temp.hq('p22a@example.test'), '{"kind":"subscribe","prefs":{"weekly":true,"monthly":true}}', '2026-12-12 13:00:00+00', '2026-12-19 13:00:00+00'),   -- expired 23 h ago
  (pg_temp.hq('p22b-secret'), pg_temp.hq('p22b@example.test'), '{"kind":"subscribe","prefs":{"weekly":true,"monthly":true}}', '2026-12-12 11:00:00+00', '2026-12-19 11:00:00+00');   -- expired 25 h ago
insert into private.nl_outbox (kind, subscriber_id, challenge_id, state, created_at, done_at)
  select 'confirm', s.id, c.id, 'sent', '2026-12-12 11:00:00+00', '2026-12-12 11:00:00+00'
    from private.nl_subscribers s join private.nl_challenges c on c.email_hash = s.email_hash where s.email in ('p22a@example.test', 'p22b@example.test');
insert into private.nl_abuse_counters (scope, key, hour_start, n) values
  ('sub_addr', '\x2201', '2026-11-21 12:00:00+00', 1),    -- 29 days old
  ('sub_addr', '\x2202', '2026-11-19 12:00:00+00', 1),    -- 31 days old
  ('sub_ip',   '\x2203', '2026-11-21 12:00:00+00', 1),
  ('sub_ip',   '\x2204', '2026-11-19 12:00:00+00', 1),
  ('sub_global', '\x00', '2026-11-19 12:00:00+00', 1);
insert into private.nl_outbox (id, kind, state, payload_text, created_at, done_at) values
  ('00000000-0000-4000-8000-000000002201', 'confirm', 'sent', '{"a":1}', '2026-12-12 12:00:00+00', '2026-12-12 12:00:00+00'),   -- 8 days after done_at
  ('00000000-0000-4000-8000-000000002202', 'confirm', 'sent', '{"a":2}', '2026-12-14 12:00:00+00', '2026-12-14 12:00:00+00');   -- 6 days
insert into private.nl_worker (id) values (1) on conflict (id) do update set retention_day = null;
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'AC-N1-22 run_newsletter_send() runs');
select is((select count(*)::int from private.nl_subscribers where email = 'p22a@example.test'), 1, 'AC-N1-22 a pending subscriber whose only challenge expired 23 h ago survives');
select is((select count(*)::int from private.nl_challenges where email_hash = pg_temp.hq('p22a@example.test')), 1, 'AC-N1-22 ... with its challenge');
select is((select count(*)::int from private.nl_subscribers where email = 'p22b@example.test'), 0, 'AC-N1-22 one that expired 25 h ago is deleted');
select is((select count(*)::int from private.nl_challenges where email_hash = pg_temp.hq('p22b@example.test')), 0, 'AC-N1-22 ... with its challenge');
select is((select count(*)::int from private.nl_outbox o where o.created_at = '2026-12-12 11:00:00+00' and o.kind = 'confirm' and o.state = 'sent' and o.subscriber_id is not null), 1,
          'AC-N1-22 ... and its outbox rows (the survivor''s row stays)');
select is((select count(*)::int from private.nl_abuse_counters where key in ('\x2201', '\x2203')), 2, 'AC-N1-22 sub_* counters 29 days old are kept');
select is((select count(*)::int from private.nl_abuse_counters where key in ('\x2202', '\x2204') or (scope = 'sub_global' and hour_start = '2026-11-19 12:00:00+00')), 0, 'AC-N1-22 sub_* counters 31 days old are deleted');
select is((select payload_text is null from private.nl_outbox where id = '00000000-0000-4000-8000-000000002201'), true, 'AC-N1-22 payload_text 8 days after done_at is null');
select is((select payload_text from private.nl_outbox where id = '00000000-0000-4000-8000-000000002202'), '{"a":2}', 'AC-N1-22 ... and kept at 6 days');
select is((select retention_day::text from private.nl_worker where id = 1), '2026-12-20', 'AC-N1-22 retention_day = the Pacific date');
insert into private.nl_abuse_counters (scope, key, hour_start, n) values ('sub_addr', '\x2205', '2026-11-19 12:00:00+00', 1);
set local nl.now = '2026-12-20 20:00:00+00';
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'AC-N1-22 a second run_newsletter_send() on the same Pacific date runs');
select is((select count(*)::int from private.nl_abuse_counters where key = '\x2205'), 1, 'AC-N1-22 ... and does not run nl_retention() again');
select is((select retention_day::text from private.nl_worker where id = 1), '2026-12-20', 'AC-N1-22 ... retention_day unchanged');
set local nl.now = '2026-12-21 20:00:00+00';
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'AC-N1-22 the next Pacific date runs');
select is((select count(*)::int from private.nl_abuse_counters where key = '\x2205'), 0, 'AC-N1-22 ... and runs nl_retention() once more');
select is((select retention_day::text from private.nl_worker where id = 1), '2026-12-21', 'AC-N1-22 ... retention_day moves');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-23 mail budget (the concurrent case: 20 racing reserves -> 5 true; sequential here)
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-07 10:00:00+00';
select pg_temp.rs();
select is(pg_temp.br('confirm', 'ob:x'), 'true', 'AC-N1-23 svc_nl_budget_reserve(''confirm'',''ob:x'') -> true');
select is(pg_temp.br('confirm', 'ob:x'), 'true', 'AC-N1-23 ... a second time -> true');
select is((select used::int from private.nl_mail_budget where period_kind = 'day' and period = '2026-12-07' and class = 'confirm'), 1, 'AC-N1-23 ... and used = 1');
select ok((select m.used >= 1 and m.used = (select sum(d.used) from private.nl_mail_budget d where d.period_kind = 'day' and d.class = 'confirm' and d.period between '2026-12-01' and '2026-12-31')
              from private.nl_mail_budget m where m.period_kind = 'month' and m.period = '2026-12-01' and m.class = 'confirm'), 'AC-N1-23 ... and the month row equals the sum of its day rows');
select ok(pg_temp.err(pg_temp.br('nope', 'ob:y'), '22023', 'invalid_input', 'class'), 'AC-N1-23 an unknown class -> invalid_input');
select ok(pg_temp.err(pg_temp.br('confirm', 'Bad Key'), '22023', 'invalid_input', 'logical_key'), 'AC-N1-23 a bad logical key -> invalid_input');
set local nl.now = '2026-12-08 10:00:00+00';
update private.nl_settings set limit_day = 5, other_senders_day = 3;
select is(pg_temp.br('confirm', 'ob:p1'), 'true', 'AC-N1-23 limit_day 5, other_senders_day 3: the prior unit -> true');
select is(pg_temp.br('confirm', 'ob:p2'), 'true', 'AC-N1-23 ... the next reserve -> true');
select is(pg_temp.br('confirm', 'ob:p3'), 'false', 'AC-N1-23 ... then false');
select is((select count(*)::int from private.nl_mail_reservations where logical_key = 'ob:p3'), 0, 'AC-N1-23 ... and the refused key holds no reservation');
select is(pg_temp.br('confirm', 'ob:p2'), 'true', 'AC-N1-23 an already reserved key still answers true');
select is((select sum(used)::int from private.nl_mail_budget where period_kind = 'day' and period = '2026-12-08'), 2, 'AC-N1-23 ... without a second charge');
set local nl.now = '2027-01-05 10:00:00+00';
select pg_temp.rs();
update private.nl_settings set limit_month = 100, other_senders_month = 98;
select is(pg_temp.br('report', 'rp:m1') || ',' || pg_temp.br('report', 'rp:m2') || ',' || pg_temp.br('report', 'rp:m3'), 'true,true,false',
          'AC-N1-23 limit_month 100 with other_senders_month 98: two units, then false');
update private.nl_settings set other_senders_month = 100;
select is(pg_temp.br('report', 'rp:m4'), 'false', 'AC-N1-23 limit_month reached through other_senders_month -> false');
set local nl.now = '2026-12-10 10:00:00+00';
select pg_temp.rs();
update private.nl_settings set confirm_cap_day = 2;
select is(pg_temp.br('confirm', 'ob:c1') || ',' || pg_temp.br('confirm', 'ob:c2') || ',' || pg_temp.br('confirm', 'ob:c3'), 'true,true,false', 'AC-N1-23 confirm_cap_day 2: the 3rd confirm -> false');
select is(pg_temp.br('issue', 'nl:i1'), 'true', 'AC-N1-23 ... while an issue is still true');
set local nl.now = '2026-12-11 10:00:00+00';
select pg_temp.rs();
update private.nl_settings set limit_day = 10, other_senders_day = 5;
select is((select count(*)::int from generate_series(1, 20) i where pg_temp.br('report', 'rp:k' || i) = 'true'), 5, 'AC-N1-23 20 reserves with 5 units left -> exactly 5 true');
set local nl.now = '2026-12-11 23:59:59+00';
select is(pg_temp.br('report', 'rp:late'), 'false', 'AC-N1-23 23:59:59Z the day is full');
set local nl.now = '2026-12-12 00:00:01+00';
select is(pg_temp.br('report', 'rp:late'), 'true', 'AC-N1-23 past UTC midnight the day totals restart');
select is((select sum(used)::int from private.nl_mail_budget where period_kind = 'day' and period = '2026-12-12'), 1, 'AC-N1-23 ... the new day holds 1');
select ok((select (select sum(used) from private.nl_mail_budget where period_kind = 'month' and period = '2026-12-01')
                = (select sum(used) from private.nl_mail_budget where period_kind = 'day' and period between '2026-12-01' and '2026-12-31')
                and (select sum(used) from private.nl_mail_budget where period_kind = 'month' and period = '2026-12-01') > 5),
          'AC-N1-23 ... and the month total continues across the midnight');
select pg_temp.rs();

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-24 provider events (the concurrent duplicate is in the concurrency script; sequential here)
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-01 09:00:00+00';
select is(pg_temp.pe('ev-dup-1', 'email.delivered', null, array['d24@example.test']), 'new', 'AC-N1-24 a svix_id -> new');
select is(pg_temp.pe('ev-dup-1', 'email.delivered', null, array['d24@example.test']), 'dup', 'AC-N1-24 the same svix_id again -> dup');
select is((select count(*)::int from private.nl_provider_events where svix_id = 'ev-dup-1' and applied_at is not null and apply_error is null), 1, 'AC-N1-24 one row, applied once');
select is(pg_temp.pe('ev-b-perm', 'email.bounced', 'permanent', array['bp24@example.test']), 'new', 'AC-N1-24 email.bounced permanent');
select is((select reason from private.nl_suppressions where email_hash = pg_temp.hq('bp24@example.test')), 'bounce', 'AC-N1-24 ... -> tombstone bounce');
select is(pg_temp.pe('ev-b-tr', 'email.bounced', 'transient', array['bt24@example.test']), 'new', 'AC-N1-24 email.bounced transient');
select is((select count(*)::int from private.nl_suppressions where email_hash = pg_temp.hq('bt24@example.test')), 0, 'AC-N1-24 ... -> no tombstone');
select is((select applied_at is not null from private.nl_provider_events where svix_id = 'ev-b-tr'), true, 'AC-N1-24 ... but the event is applied');
select pg_temp.mkact('cp24@example.test', 24001);
select is(pg_temp.pe('ev-cp', 'email.complained', null, array['cp24@example.test', 'cp24b@example.test']), 'new', 'AC-N1-24 email.complained (two hashes)');
select is((select count(*)::int from private.nl_suppressions where reason = 'complaint' and email_hash in (pg_temp.hq('cp24@example.test'), pg_temp.hq('cp24b@example.test'))), 2, 'AC-N1-24 ... -> a complaint tombstone for each');
select is((select status from private.nl_subscribers where email = 'cp24@example.test'), 'suppressed', 'AC-N1-24 ... and the subscriber is suppressed');
set local nl.test_apply_raise = on;
select is(pg_temp.pe('test-raise', 'email.delivery_delayed'), 'new', 'AC-N1-24 an apply failure inside the savepoint still answers new');
select is((select coalesce(apply_error, '<null>') || '|' || (applied_at is null)::text || '|' || apply_attempts from private.nl_provider_events where svix_id = 'test-raise'),
          'apply_failed|true|1', 'AC-N1-24 ... the row is kept with apply_error');
set local nl.test_apply_raise = off;
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'AC-N1-24 the next run_newsletter_send() runs');
select is((select coalesce(apply_error, '<null>') || '|' || (applied_at is not null)::text from private.nl_provider_events where svix_id = 'test-raise'), '<null>|true', 'AC-N1-24 ... and applies the failed event');
insert into private.nl_outbox (id, kind, state, error_code, done_at, created_at)
  values ('00000000-0000-4000-8000-0000000024a1', 'confirm', 'ambiguous', 'ambiguous', '2026-12-01 08:55:00+00', '2026-12-01 08:55:00+00');
select is(pg_temp.pe('ev-sent-amb', 'email.sent', null, '{}', 'prov-24', 'ob:00000000-0000-4000-8000-0000000024a1'), 'new', 'AC-N1-24 email.sent with the ref of an ambiguous row');
select is((select state || '|' || coalesce(provider_id, '<null>') || '|' || (provider_accepted_at is not null)::text || '|' || coalesce(error_code, '<null>')
             from private.nl_outbox where id = '00000000-0000-4000-8000-0000000024a1'), 'sent|prov-24|true|<null>', 'AC-N1-24 ... -> sent');
select is(pg_temp.pe('ev-nl-1', 'email.delivered', null, '{}', 'prov-nl', 'nl:00000000-0000-4000-8000-0000000024b1'), 'new', 'AC-N1-24 an nl: ref on an N1-only install');
select is((select send_ref || '|' || (applied_at is not null)::text || '|' || coalesce(apply_error, '<null>') from private.nl_provider_events where svix_id = 'ev-nl-1'),
          'nl:00000000-0000-4000-8000-0000000024b1|true|<null>', 'AC-N1-24 ... is stored, applied, with no error');
select ok(pg_temp.err(pg_temp.pe('bad svix!', 'email.sent'), '22023', 'invalid_input', 'svix_id'), 'AC-N1-24 a malformed svix_id -> invalid_input');
select ok(pg_temp.err(pg_temp.pe('ev-bad-type', 'email.opened'), '22023', 'invalid_input', 'type'), 'AC-N1-24 an unknown type -> invalid_input');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-25 admin_nl_stats, public_nl_enroll_open, public_nl_next_sends
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-14 09:00:00+00';
select pg_temp.rs();
create temp table stats25 as select pg_temp.v('admin', 'public.admin_nl_stats()') txt;
select is(pg_temp.jk((select txt from stats25), 'ok'), 'true', 'AC-N1-25 admin_nl_stats() answers an admin');
select ok((select jsonb_typeof(pg_temp.jb(txt) -> 'subscribers') = 'object' and jsonb_typeof(pg_temp.jb(txt) -> 'outbox') = 'object' from stats25), 'AC-N1-25 ... with counts by status and by state');
select ok((select lower(txt) !~ '"[^"]*email[^"]*"\s*:' from stats25), 'AC-N1-25 no key contains "email"');
select ok((select txt !~ '@' from stats25), 'AC-N1-25 no value contains "@"');
delete from private.nl_settings;
select is(pg_temp.v('anon', 'public.public_nl_enroll_open()'), 'false', 'AC-N1-25 public_nl_enroll_open() -> false with no settings row');
select pg_temp.rs();
select is(pg_temp.v('anon', 'public.public_nl_enroll_open()'), 'true', 'AC-N1-25 ... true when enroll_open');
update private.nl_settings set enroll_open = false;
select is(pg_temp.v('authenticated', 'public.public_nl_enroll_open()'), 'false', 'AC-N1-25 ... false when closed (authenticated too)');
select pg_temp.rs();
-- N2+ replaced the N1 stub; with no ordinary issue both values are null. The tv-newsletter cron (*/5) can plan issues
-- between db:reset and this file, so the test owns its state (rolled back with the file's transaction).
delete from private.nl_issues;
select is(pg_temp.v('anon', $$jsonb_typeof(public.public_nl_next_sends() -> 'weekly') || ',' || jsonb_typeof(public.public_nl_next_sends() -> 'monthly')$$), 'null,null', 'AC-N1-25 public_nl_next_sends() -> both null on N1');
select is(pg_temp.v('anon', $$(select count(*) from jsonb_object_keys(public.public_nl_next_sends()))$$), '2', 'AC-N1-25 ... and only those two keys');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-26 exact bytes: non-canonical payload text survives fill -> claim byte for byte (fixture nl_payload_odd.json)
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-14 10:00:00+00';
delete from private.nl_outbox;
create temp table pl26 as select '{"to":"a@example.test",  "from":"x","subject":"Café – ok"}'::text txt;
select is(pg_temp.sub('ex26@example.test', 26001), 'confirm', 'AC-N1-26 setup: a confirm row');
select is(pg_temp.fill(pg_temp.ob(26001), (select txt from pl26)), 'true', 'AC-N1-26 svc_nl_outbox_fill accepts the odd payload');
select is((select payload_text from private.nl_outbox where id = pg_temp.ob(26001)), (select txt from pl26), 'AC-N1-26 the stored text equals the input');
select is((select encode(convert_to(payload_text, 'UTF8'), 'hex') from private.nl_outbox where id = pg_temp.ob(26001)),
          (select encode(convert_to(txt, 'UTF8'), 'hex') from pl26), 'AC-N1-26 ... byte for byte (convert_to UTF8)');
select isnt((select payload_text::jsonb::text from private.nl_outbox where id = pg_temp.ob(26001)), (select txt from pl26), 'AC-N1-26 ... and it is not the jsonb re-serialization');
select is(pg_temp.wb('00000000-0000-4000-8000-000000000026'), 'true', 'AC-N1-26 worker lease taken');
create temp table claimed26 as select pg_temp.sv(format($q$(select c.payload_text from public.svc_nl_outbox_claim(%L::uuid, 500) c where c.id = %L::uuid)$q$,
                                              '00000000-0000-4000-8000-000000000026', pg_temp.ob(26001))) txt;
select is((select txt from claimed26), (select txt from pl26), 'AC-N1-26 svc_nl_outbox_claim returns the text as stored');
select is((select encode(convert_to(txt, 'UTF8'), 'hex') from claimed26), (select encode(convert_to(txt, 'UTF8'), 'hex') from pl26), 'AC-N1-26 ... byte for byte');
select is((select encode(extensions.digest(convert_to(payload_text, 'UTF8'), 'sha256'), 'hex') from private.nl_outbox where id = pg_temp.ob(26001)),
          (select encode(extensions.digest(convert_to(txt, 'UTF8'), 'sha256'), 'hex') from claimed26), 'AC-N1-26 sha256(convert_to(payload_text, UTF8)) equals the sha256 of the claimed bytes');
select is((select count(*)::int from private.nl_outbox where id = pg_temp.ob(26001) and worker_token = '00000000-0000-4000-8000-000000000026' and lease_until = '2026-12-14 10:01:30+00'), 1,
          'AC-N1-26 the claim leased the row for 90 s');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-27 N1-only maintenance at an idle minute
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-16 18:00:00+00';
delete from private.nl_outbox;
delete from private.nl_provider_events;
insert into private.nl_subscribers (email, email_hash, status, source, created_at) values ('p27@example.test', pg_temp.hq('p27@example.test'), 'pending', 'sheet', '2026-12-01 10:00:00+00');
insert into private.nl_challenges (secret_hash, email_hash, intent, created_at, expires_at)
  values (pg_temp.hq('p27-secret'), pg_temp.hq('p27@example.test'), '{"kind":"subscribe","prefs":{"weekly":true,"monthly":true}}', '2026-12-01 10:00:00+00', '2026-12-08 10:00:00+00');
insert into private.nl_outbox (kind, state, created_at, done_at) values ('confirm', 'sent', '2026-11-15 10:00:00+00', '2026-11-15 10:00:00+00');   -- 31 days old
insert into private.nl_abuse_counters (scope, key, hour_start, n) values ('sub_addr', '\x2701', '2026-11-15 10:00:00+00', 1);                        -- 31 days old
insert into private.nl_provider_events (svix_id, type, email_hashes, received_at)
  values ('ev-27', 'email.complained', array[pg_temp.hq('comp27@example.test')], '2026-12-16 17:58:00+00');
insert into private.nl_worker (id) values (1) on conflict (id) do update set retention_day = null;
create temp table http27 as select count(*) n from net.http_request_queue;
select is(pg_temp.jk(pg_temp.sv('public.svc_nl_wake_due()'), 'outbox'), '0', 'AC-N1-27 an idle minute: no due outbox row');
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'AC-N1-27 run_newsletter_send() raises no error');
select is((select applied_at is not null from private.nl_provider_events where svix_id = 'ev-27'), true, 'AC-N1-27 it applies the provider event');
select is((select reason from private.nl_suppressions where email_hash = pg_temp.hq('comp27@example.test')), 'complaint', 'AC-N1-27 ... (its tombstone)');
select is((select retention_day::text from private.nl_worker where id = 1), '2026-12-16', 'AC-N1-27 it runs retention once for the Pacific day');
select is((select count(*)::int from private.nl_subscribers where email = 'p27@example.test') + (select count(*)::int from private.nl_challenges where email_hash = pg_temp.hq('p27@example.test')), 0,
          'AC-N1-27 ... (expired challenge and its pending subscriber gone)');
select is((select count(*)::int from private.nl_outbox where created_at = '2026-11-15 10:00:00+00'), 0, 'AC-N1-27 ... (the old outbox row gone)');
select is((select count(*)::int from private.nl_abuse_counters where key = '\x2701'), 0, 'AC-N1-27 ... (the 31-day counter gone)');
select is((select count(*)::int from net.http_request_queue), (select n::int from http27), 'AC-N1-27 it makes no HTTP call');
select ok(pg_get_functiondef('private.run_newsletter_send()'::regprocedure) !~ 'nl_(issues|sends)', 'AC-N1-27 run_newsletter_send names neither nl_issues nor nl_sends');
select ok(pg_get_functiondef('private.nl_retention()'::regprocedure) !~ 'nl_(issues|sends)', 'AC-N1-27 nl_retention names neither nl_issues nor nl_sends');
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'private' and c.relkind = 'r' and c.relname like 'nl\_%'
              and (pg_get_functiondef('private.run_newsletter_send()'::regprocedure) ~ ('private\.' || c.relname || '\M')
                   or pg_get_functiondef('private.nl_retention()'::regprocedure) ~ ('private\.' || c.relname || '\M'))
              and c.relname not in ('nl_abuse_counters','nl_alerts','nl_challenges','nl_consent_log','nl_mail_budget','nl_mail_reservations','nl_outbox',
                                    'nl_prefs','nl_provider_events','nl_settings','nl_subscribers','nl_suppressions','nl_worker')), 0,
          'AC-N1-27 both function bodies name only N1 tables');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-28 nl_alerts_take: one marker per channel, never crossing
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-15 09:00:00+00';
select pg_temp.x('postgres', $$select private.nl_alert('k28:one', 'k28')$$);
select is(pg_temp.q($$private.nl_alerts_take('email', array['k28:one'])$$), '1', 'AC-N1-28 nl_alerts_take(''email'', [k]) returns 1');
select is((select (emailed_at = '2026-12-15 09:00:00+00')::text || '|' || (queued_at is null)::text from private.nl_alerts where dedupe_key = 'k28:one'), 'true|true', 'AC-N1-28 ... and sets only emailed_at');
select is(pg_temp.q($$private.nl_alerts_take('email', array['k28:one'])$$), '0', 'AC-N1-28 a second call returns 0');
set local nl.now = '2026-12-15 09:05:00+00';
select is(pg_temp.q($$private.nl_alerts_take('queue', array['k28:one'])$$), '1', 'AC-N1-28 nl_alerts_take(''queue'', [k]) still returns 1');
select is((select (emailed_at = '2026-12-15 09:00:00+00')::text || '|' || (queued_at = '2026-12-15 09:05:00+00')::text from private.nl_alerts where dedupe_key = 'k28:one'), 'true|true',
          'AC-N1-28 ... and sets only queued_at');
select ok(pg_temp.err(pg_temp.q($$private.nl_alerts_take('sms', array['k28:one'])$$), '22023', 'bad_channel'), 'AC-N1-28 nl_alerts_take(''sms'', ...) raises');
select is(pg_temp.q($$private.nl_alerts_take('queue', array['k28:missing'])$$), '0', 'AC-N1-28 an unknown key changes nothing');

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-N1-29 run_newsletter_send posts only for the exact Vault URL and only with due work
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2026-12-17 10:00:00+00';
delete from private.nl_outbox;
delete from private.nl_provider_events;
select vault.create_secret('https://abcdefghijklmnop.supabase.test', 'project_url');
create function pg_temp.seturl(p_url text) returns void language plpgsql as $$
begin perform vault.update_secret((select id from vault.secrets where name = 'nl_function_url'), p_url); end $$;
create function pg_temp.qn() returns bigint language sql as $$ select count(*) from net.http_request_queue $$;
create function pg_temp.mark_today() returns void language plpgsql as $$
begin
  insert into private.nl_worker (id) values (1) on conflict (id) do nothing;
  update private.nl_worker set retention_day = '2026-12-17' where id = 1;
end $$;
select ok(pg_temp.err(pg_temp.x('postgres', $$select private.set_nl_secret('nl_function_url', 'https://evil.example.test/functions/v1/newsletter-send')$$), '22023', 'invalid_input', 'nl_function_url'),
          'AC-N1-29 set_nl_secret refuses a URL of another host');
select ok(pg_temp.err(pg_temp.x('postgres', $$select private.set_nl_secret('nl_function_url', 'https://abcdefghijklmnop.supabase.test/functions/v1/newsletter-send?x=1')$$), '22023', 'invalid_input', 'nl_function_url'),
          'AC-N1-29 ... and one with a query');
select is(pg_temp.x('postgres', $$select private.set_nl_secret('nl_function_url', 'https://abcdefghijklmnop.supabase.test/functions/v1/newsletter-send')$$), 'OK', 'AC-N1-29 the exact URL is accepted');
select is(pg_temp.x('postgres', $$select private.set_nl_secret('nl_cron_secret', 'cron-secret-n1')$$), 'OK', 'AC-N1-29 the cron secret is stored');
select pg_temp.mark_today();
-- no due work: no call
create temp table q29a as select pg_temp.qn() n;
select is(pg_temp.jk(pg_temp.sv('public.svc_nl_wake_due()'), 'outbox') || ',' || pg_temp.jk(pg_temp.sv('public.svc_nl_wake_due()'), 'issues'), '0,0', 'AC-N1-29 wake_due is all zero without due work');
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'AC-N1-29 run_newsletter_send() with the exact URL and no due work');
select is(pg_temp.qn(), (select n from q29a), 'AC-N1-29 ... posts nothing');
-- due work: one call
insert into private.nl_outbox (kind, state, payload_text, not_before, created_at) values ('confirm', 'queued', '{"to":"x"}', '2026-12-17 09:00:00+00', '2026-12-17 09:00:00+00');
select is(pg_temp.jk(pg_temp.sv('public.svc_nl_wake_due()'), 'outbox'), '1', 'AC-N1-29 wake_due counts the due row');
create temp table q29b as select pg_temp.qn() n;
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'AC-N1-29 run_newsletter_send() with due work');
select is(pg_temp.qn() - (select n from q29b), 1::bigint, 'AC-N1-29 ... posts exactly once');
select is((select url || '|' || method || '|' || (headers ->> 'Authorization') from net.http_request_queue order by id desc limit 1),
          'https://abcdefghijklmnop.supabase.test/functions/v1/newsletter-send|POST|Bearer cron-secret-n1', 'AC-N1-29 ... to the exact URL with the bearer secret');
-- other host, path, query: no call even with due work
select pg_temp.seturl('https://evil.example.test/functions/v1/newsletter-send');
create temp table q29c as select pg_temp.qn() n;
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'AC-N1-29 a Vault URL on another host: run_newsletter_send() runs');
select is(pg_temp.qn(), (select n from q29c), 'AC-N1-29 ... and posts nothing');
select pg_temp.seturl('https://abcdefghijklmnop.supabase.test/functions/v1/other');
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'AC-N1-29 a Vault URL with another path: run_newsletter_send() runs');
select is(pg_temp.qn(), (select n from q29c), 'AC-N1-29 ... and posts nothing');
select pg_temp.seturl('https://abcdefghijklmnop.supabase.test/functions/v1/newsletter-send?x=1');
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'AC-N1-29 a Vault URL with a query: run_newsletter_send() runs');
select is(pg_temp.qn(), (select n from q29c), 'AC-N1-29 ... and posts nothing');
select pg_temp.seturl('https://abcdefghijklmnop.supabase.test/functions/v1/newsletter-send/');
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'AC-N1-29 a Vault URL with a trailing slash: run_newsletter_send() runs');
select is(pg_temp.qn(), (select n from q29c), 'AC-N1-29 ... and posts nothing');
-- exact URL again but no due work
select pg_temp.seturl('https://abcdefghijklmnop.supabase.test/functions/v1/newsletter-send');
update private.nl_outbox set state = 'sent', done_at = '2026-12-17 10:00:00+00';
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'AC-N1-29 the exact URL, due work gone: run_newsletter_send() runs');
select is(pg_temp.qn(), (select n from q29c), 'AC-N1-29 ... and posts nothing');
delete from vault.secrets where name in ('project_url', 'nl_function_url', 'nl_cron_secret');

-- ---------------------------------------------------------------------------------------------------------------------
-- Amendment N1a-1 (switch guards, §6.2 state machine, supabase_pro, send_config)
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.jk(pg_temp.q($$private.nl_set_settings('{"send_on":true}', 'owner')$$), 'ok'), 'false', 'N1a-1 nl_set_settings(send_on) -> ok:false');
select is(pg_temp.jk(pg_temp.q($$private.nl_set_settings('{"send_on":true}', 'owner')$$), 'code'), 'bad_setting', 'N1a-1 nl_set_settings(send_on) -> bad_setting');
select is(pg_temp.jk(pg_temp.q($$private.nl_set_settings('{"enroll_open":true}', 'owner')$$), 'code'), 'bad_setting', 'N1a-1 nl_set_settings(enroll_open) -> bad_setting');
select is(pg_temp.jk(pg_temp.q($$private.nl_set_switches(true, false, 'owner')$$), 'code'), 'budget_unconfirmed', 'N1a-1 nl_set_switches(enroll) without budget confirmation -> budget_unconfirmed');
update private.nl_settings set budget_senders_confirmed = true, content_note_accepted_at = '2026-12-01' where id = 1;
select is(pg_temp.jk(pg_temp.q($$private.nl_set_switches(true, true, 'owner')$$), 'ok'), 'true', 'N1a-1 nl_set_switches with confirmations -> ok');
select is(pg_temp.jk(pg_temp.q($$private.nl_set_settings('{"send_rate_per_s":0.5}', 'owner')$$), 'code'), 'bad_setting', 'N1a-1 nl_set_settings(send_rate_per_s below 1) -> bad_setting');
select is(pg_temp.jk(pg_temp.q($$private.nl_set_settings('{"bogus_key":1}', 'owner')$$), 'code'), 'bad_setting', 'N1a-1 nl_set_settings unknown key -> bad_setting');
select pg_temp.rs();

set local nl.now = '2033-01-10 10:00:00+00';
delete from private.nl_outbox;
update private.nl_worker set worker = null, lease_until = null, retention_day = null where id = 1;
select pg_temp.sub('sm62@example.test', 62001);
select is(pg_temp.fill(pg_temp.ob(62001), '{"to":"sm62@example.test"}'), 'true', 'N1a-1 §6.2 setup confirm row filled');
select is(pg_temp.wb('00000000-0000-4000-8000-000000000062'), 'true', 'N1a-1 worker lease');
select is(pg_temp.claim_ids('00000000-0000-4000-8000-000000000062', 1), pg_temp.ob(62001)::text, 'N1a-1 outbox claimed');
select is(pg_temp.jk(pg_temp.prep(pg_temp.ob(62001), '00000000-0000-4000-8000-000000000062'), 'go'), 'true', 'N1a-1 prepare -> go:true');
select pg_temp.x('service_role', format($q$select public.svc_nl_mark(%L, %L::uuid, 'sent', 'prov-sm62', null, null)$q$,
  'ob:' || pg_temp.ob(62001), '00000000-0000-4000-8000-000000000062'));
select is(pg_temp.st(pg_temp.ob(62001)), 'sent', 'N1a-1 mark sent');
select is(pg_temp.x('service_role', format($q$select public.svc_nl_mark(%L, %L::uuid, 'sent', 'stale', null, null)$q$,
  'ob:' || pg_temp.ob(62001), '00000000-0000-4000-8000-000000000062')), 'OK', 'N1a-1 stale worker mark is a no-op');
select is(pg_temp.st(pg_temp.ob(62001)), 'sent', 'N1a-1 ... row still sent');

delete from private.nl_outbox where id <> pg_temp.ob(62001);
update private.nl_worker set worker = null, lease_until = null where id = 1;
select pg_temp.sub('sm63@example.test', 63001);
select is(pg_temp.fill(pg_temp.ob(63001), '{"to":"sm63@example.test"}'), 'true', 'N1a-1 webhook-before-mark setup');
select is(pg_temp.wb('00000000-0000-4000-8000-000000000063'), 'true', 'N1a-1 worker');
select is(pg_temp.claim_ids('00000000-0000-4000-8000-000000000063', 1), pg_temp.ob(63001)::text, 'N1a-1 claimed');
select is(pg_temp.jk(pg_temp.prep(pg_temp.ob(63001), '00000000-0000-4000-8000-000000000063'), 'go'), 'true', 'N1a-1 prepare');
select is(pg_temp.pe('ev-sm63', 'email.sent', null, '{}', 'prov-sm63', 'ob:' || pg_temp.ob(63001)), 'new', 'N1a-1 email.sent while attempting');
select is(pg_temp.st(pg_temp.ob(63001)), 'attempting', 'N1a-1 ... still attempting before mark');
select pg_temp.x('service_role', format($q$select public.svc_nl_mark(%L, %L::uuid, 'ambiguous', null, null, null)$q$,
  'ob:' || pg_temp.ob(63001), '00000000-0000-4000-8000-000000000063'));
select is(pg_temp.st(pg_temp.ob(63001)), 'sent', 'N1a-1 ambiguous after webhook -> sent');

delete from private.nl_outbox;
update private.nl_worker set worker = null, lease_until = null where id = 1;
set local nl.now = '2033-01-15 10:00:00+00';
select pg_temp.sub('sm64@example.test', 64001);
select is(pg_temp.fill(pg_temp.ob(64001), '{"to":"x"}'), 'true', 'N1a-1 mark-before-webhook setup');
select is(pg_temp.wb('00000000-0000-4000-8000-000000000064'), 'true', 'N1a-1 worker');
select is(pg_temp.claim_ids('00000000-0000-4000-8000-000000000064', 1), pg_temp.ob(64001)::text, 'N1a-1 claimed');
select is(pg_temp.jk(pg_temp.prep(pg_temp.ob(64001), '00000000-0000-4000-8000-000000000064'), 'go'), 'true', 'N1a-1 prepare');
select pg_temp.x('service_role', format($q$select public.svc_nl_mark(%L, %L::uuid, 'ambiguous', null, 'amb', null)$q$,
  'ob:' || pg_temp.ob(64001), '00000000-0000-4000-8000-000000000064'));
select is(pg_temp.st(pg_temp.ob(64001)), 'ambiguous', 'N1a-1 mark ambiguous');
select is(pg_temp.pe('ev-sm64', 'email.delivered', null, '{}', 'p64', 'ob:' || pg_temp.ob(64001)), 'new', 'N1a-1 then webhook');
select is(pg_temp.st(pg_temp.ob(64001)), 'sent', 'N1a-1 webhook flips ambiguous -> sent');

delete from private.nl_outbox;
update private.nl_worker set worker = null, lease_until = null where id = 1;
select is(pg_temp.sv(format($q$select public.svc_nl_release(%L::uuid)$q$, '00000000-0000-4000-8000-000000000064')), '0', 'N1a-1 release after done is 0');
select pg_temp.sub('sm65@example.test', 65001);
select is(pg_temp.fill(pg_temp.ob(65001), '{"to":"x"}'), 'true', 'N1a-1 release setup');
select is(pg_temp.wb('00000000-0000-4000-8000-000000000065'), 'true', 'N1a-1 worker');
select is(pg_temp.claim_ids('00000000-0000-4000-8000-000000000065', 1), pg_temp.ob(65001)::text, 'N1a-1 claimed');
select is(pg_temp.sv(format($q$select public.svc_nl_release(%L::uuid)$q$, '00000000-0000-4000-8000-000000000065')), '1', 'N1a-1 release clears lease on queued row');
select is((select worker_token is null from private.nl_outbox where id = pg_temp.ob(65001)), true, 'N1a-1 lease cleared');

set local nl.now = '2033-01-20 10:00:00+00';
select pg_temp.sub('sm66@example.test', 66001);
select is(pg_temp.fill(pg_temp.ob(66001), '{"to":"x"}'), 'true', 'N1a-1 late setup');
update private.nl_outbox set first_attempt_at = '2032-12-20 10:00:00+00', state = 'queued', worker_token = '00000000-0000-4000-8000-000000000066',
  lease_until = '2033-01-20 10:05:00+00' where id = pg_temp.ob(66001);
select is(pg_temp.jk(pg_temp.prep(pg_temp.ob(66001), '00000000-0000-4000-8000-000000000066'), 'code'), 'late', 'N1a-1 prepare late after 23 h');
select is(pg_temp.st(pg_temp.ob(66001)), 'expired', 'N1a-1 late row expired');

set local nl.now = '2033-01-21 10:00:00+00';
select pg_temp.rs();
delete from private.nl_outbox;
delete from private.nl_mail_reservations;
delete from private.nl_mail_budget;
update private.nl_worker set worker = null, lease_until = null where id = 1;
update private.nl_settings set confirm_cap_day = 0;
select pg_temp.sub('sm67@example.test', 67001);
select is(pg_temp.fill(pg_temp.ob(67001), '{"to":"x"}'), 'true', 'N1a-1 cap setup');
select is(pg_temp.wb('00000000-0000-4000-8000-000000000067'), 'true', 'N1a-1 worker');
select is(pg_temp.claim_ids('00000000-0000-4000-8000-000000000067', 1), pg_temp.ob(67001)::text, 'N1a-1 claimed');
select is(pg_temp.jk(pg_temp.prep(pg_temp.ob(67001), '00000000-0000-4000-8000-000000000067'), 'code'), 'cap', 'N1a-1 prepare cap -> cap');
select is(pg_temp.st(pg_temp.ob(67001)), 'skipped_cap', 'N1a-1 skipped_cap');

set local nl.now = '2033-02-01 10:00:00+00';
select pg_temp.rs();
delete from private.nl_subscribers where email like 'pro%@example.test';
delete from private.nl_alerts where dedupe_key like 'supabase_pro:%';
delete from private.nl_subscribers where status = 'active';
insert into private.nl_subscribers (email, email_hash, status, source, wording_version)
  select 'pro' || lpad(g::text, 3, '0') || '@example.test',
         pg_temp.hq('pro' || lpad(g::text, 3, '0') || '@example.test'),
         'active', 'sheet', 'privacy-2026-12'
    from generate_series(1, 249) g;
select pg_temp.sub('pro250@example.test', 90001);
select is(pg_temp.jk(pg_temp.conf(90001), 'ok'), 'true', 'N1a-1 confirm pro250 -> ok');
select is((select count(*)::int from private.nl_alerts where dedupe_key = 'supabase_pro:250' and kind = 'supabase_pro'), 1,
          'N1a-1 crossing 250 active subscribers raises supabase_pro once');

set local nl.now = '2033-02-02 10:00:00+00';
select pg_temp.rs();
insert into private.nl_outbox (kind, state, not_before, created_at) values ('confirm', 'queued', '2033-02-02 10:00:00+00', '2033-02-02 10:00:00+00');
select is(pg_temp.x('postgres', 'select private.run_newsletter_send()'), 'OK', 'N1a-1 run_newsletter_send with missing vault secrets');
select is((select count(*)::int from private.nl_alerts where kind = 'send_config' and dedupe_key like 'send_config:%'), 1,
          'N1a-1 send_config alert when work is due and vault is unset');

-- ---------------------------------------------------------------------------------------------------------------------
-- Amendment N1a-2 (Bugbot PR #115: reopt clears lifecycle fields; fresh_link respects enroll gate)
-- ---------------------------------------------------------------------------------------------------------------------
set local nl.now = '2033-03-01 10:00:00+00';
select pg_temp.rs();
select pg_temp.mkact('n1a2-pause@example.test', 91001);
set local nl.now = '2033-03-01 11:00:00+00';
select is(pg_temp.rc(pg_temp.w_pause('n1a2-pause@example.test', 1, '2033-04-01 11:00:00+00', 2)), 'ok', 'N1a-2 setup: paused two weeks');
select is(pg_temp.rc(pg_temp.w_unsub('n1a2-pause@example.test', 1, null, true)), 'ok', 'N1a-2 setup: unsubscribed with undo');
select is((select status from private.nl_subscribers where email = 'n1a2-pause@example.test'), 'unsubscribed', 'N1a-2 ... unsubscribed');
select ok((select paused_until is not null and unsubscribed_at is not null and undo_nonce is not null
              from private.nl_subscribers where email = 'n1a2-pause@example.test'), 'N1a-2 ... pause and undo fields set before re-opt');
set local nl.now = '2033-03-02 10:00:00+00';
select is(pg_temp.sub('n1a2-pause@example.test', 91002), 'confirm', 'N1a-2 re-opt from unsubscribed -> confirm');
select is(pg_temp.jk(pg_temp.conf(91002), 'ok'), 'true', 'N1a-2 confirm after pause/unsub/re-opt -> ok');
select ok((select paused_until is null and unsubscribed_at is null and undo_nonce is null and undo_expires_at is null
              from private.nl_subscribers where email = 'n1a2-pause@example.test'), 'N1a-2 reopt confirm clears paused_until, unsubscribed_at, undo_nonce, undo_expires_at');
select is((select status from private.nl_subscribers where email = 'n1a2-pause@example.test'), 'active', 'N1a-2 ... active again');

set local nl.now = '2033-03-03 10:00:00+00';
select pg_temp.rs();
delete from private.nl_abuse_counters;
select pg_temp.mkact('n1a2-fresh@example.test', 92001);
update private.nl_settings set enroll_open = false, rehearsal_hashes = '{}';
set local nl.now = '2033-03-03 10:30:00+00';
select is(pg_temp.jk(pg_temp.w_fresh('n1a2-fresh@example.test', 1), 'act'), 'none', 'N1a-2 svc_nl_fresh_link with enroll_open false -> act none');
select is((select count(*)::int from private.nl_outbox o join private.nl_subscribers s on s.id = o.subscriber_id
              where s.email = 'n1a2-fresh@example.test' and o.kind = 'fresh_link'), 0, 'N1a-2 ... no fresh_link outbox row queued');
select pg_temp.rs();

-- ---------------------------------------------------------------------------------------------------------------------
-- AC-X-02 grants of the newsletter functions
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.fn_grantees(p_oid oid) returns text language sql as $$
  select coalesce(string_agg(g, ',' order by g), '') from (
    select distinct case when a.grantee = 0 then 'public' else a.grantee::regrole::text end as g
      from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     where p.oid = p_oid and a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner) s $$;
-- how many svc_nl_* calls (null arguments) a role is refused with 42501
create function pg_temp.svc_refused(p_ctx text) returns bigint language plpgsql as $$
declare r record; n bigint := 0;
begin
  for r in select p.proname::text as nm,
                  (select string_agg('null::' || format_type(u.t, null), ',' order by u.o) from unnest(string_to_array(p.proargtypes::text, ' ')::oid[]) with ordinality u(t, o)) as args
             from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where s.nspname = 'public' and p.proname like 'svc\_nl\_%' order by p.proname
  loop
    if pg_temp.x(p_ctx, format('select public.%I(%s)', r.nm, coalesce(r.args, ''))) like 'ERR:42501|%' then n := n + 1; end if;
  end loop;
  return n;
end $$;
select is((select array_agg(p.proname::text order by p.proname::text collate "C") from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'svc\_nl\_%'),
          array['svc_nl_budget_reserve','svc_nl_challenge_peek','svc_nl_confirm','svc_nl_delete','svc_nl_fresh_link','svc_nl_get_prefs',
                'svc_nl_issue_claim','svc_nl_issue_due','svc_nl_issue_finalize','svc_nl_issue_skip','svc_nl_mark','svc_nl_materialize',
                'svc_nl_outbox_claim','svc_nl_outbox_fill','svc_nl_pause','svc_nl_peek_unsub','svc_nl_prepare','svc_nl_provider_event','svc_nl_release',
                'svc_nl_set_prefs','svc_nl_store_payload','svc_nl_subscribe','svc_nl_suppress','svc_nl_undo','svc_nl_unsubscribe','svc_nl_wake_due','svc_nl_worker_begin'],
          'AC-X-02 the 21 N1 + 6 N3 svc_nl_* functions of the manifest exist, no others (census: Newsletter N3)');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'svc\_nl\_%' and pg_temp.fn_grantees(p.oid) <> 'service_role'), 0,
          'AC-X-02 every svc_nl_* function has exactly the EXECUTE grant service_role (catalog ACL, public included)');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'svc\_nl\_%' and has_function_privilege('service_role', p.oid, 'EXECUTE')), 27, 'AC-X-02 service_role can execute all 27 (21 N1 + 6 N3)');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'svc\_nl\_%' and has_function_privilege('anon', p.oid, 'EXECUTE')), 0, 'AC-X-02 anon can execute none');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'svc\_nl\_%' and has_function_privilege('authenticated', p.oid, 'EXECUTE')), 0, 'AC-X-02 authenticated can execute none');
select is((select pg_temp.fn_grantees('public.public_nl_enroll_open()'::regprocedure)), 'anon,authenticated', 'AC-X-02 public_nl_enroll_open: anon, authenticated only');
select is((select pg_temp.fn_grantees('public.public_nl_next_sends()'::regprocedure)), 'anon,authenticated', 'AC-X-02 public_nl_next_sends: anon, authenticated only');
select is((select pg_temp.fn_grantees('public.admin_nl_stats()'::regprocedure)), 'authenticated', 'AC-X-02 admin_nl_stats: authenticated only');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and (p.proname like 'nl\_%' or p.proname in ('run_newsletter_send', 'set_nl_secret'))
              and pg_temp.fn_grantees(p.oid) <> ''), 0, 'AC-X-02 no private newsletter function (nl_*, run_newsletter_send, set_nl_secret) has any grant');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname in ('nl_now', 'nl_set_switches', 'nl_set_settings', 'nl_alerts_take', 'nl_retention', 'run_newsletter_send')), 6,
          'AC-X-02 the six staff functions of the manifest exist');
select is(pg_temp.svc_refused('anon'), 27::bigint, 'AC-X-02 anon calling any of the 27 svc_nl_* -> 42501 (21 N1 + 6 N3)');
select is(pg_temp.svc_refused('authenticated'), 27::bigint, 'AC-X-02 authenticated calling any of the 27 svc_nl_* -> 42501 (21 N1 + 6 N3)');
select is(pg_temp.svc_refused('service_role'), 0::bigint, 'AC-X-02 service_role is refused by none of them');
select ok(pg_temp.v('anon', 'public.svc_nl_subscribe(''a@example.test'', ''{}''::jsonb, ''sheet'', null, null)') like 'ERR:42501|%', 'AC-X-02 anon calling svc_nl_subscribe -> 42501');
select ok(pg_temp.v('authenticated', 'public.svc_nl_subscribe(''a@example.test'', ''{}''::jsonb, ''sheet'', null, null)') like 'ERR:42501|%', 'AC-X-02 authenticated calling svc_nl_subscribe -> 42501');
select ok(pg_temp.v('user', 'public.svc_nl_subscribe(''a@example.test'', ''{}''::jsonb, ''sheet'', null, null)') like 'ERR:42501|%', 'AC-X-02 a signed-in non-admin calling svc_nl_subscribe -> 42501');
select ok(pg_temp.v('admin', 'public.svc_nl_suppress(null, ''manual'')') like 'ERR:42501|%', 'AC-X-02 even an admin JWT cannot call svc_nl_suppress -> 42501');
select ok(pg_temp.v('anon', 'public.admin_nl_stats()') like 'ERR:42501|%', 'AC-X-02 anon calling admin_nl_stats -> 42501');
select ok(pg_temp.v('service_role', 'public.admin_nl_stats()') like 'ERR:42501|%', 'AC-X-02 service_role calling admin_nl_stats -> 42501');
select is(pg_temp.v('user', 'public.admin_nl_stats()'), '{"ok": false, "code": "forbidden"}', 'AC-X-02 a non-admin JWT -> {"ok":false,"code":"forbidden"}');
select is(pg_temp.v('admin_pw', 'public.admin_nl_stats()'), '{"ok": false, "code": "forbidden"}', 'AC-X-02 an admin with a password-only (aal1) JWT -> forbidden');
select is(pg_temp.jk(pg_temp.v('admin', 'public.admin_nl_stats()'), 'ok'), 'true', 'AC-X-02 an aal2 admin JWT with password + totp in amr -> ok');
select ok(pg_temp.v('admin', 'public.admin_nl_stats()') ~ '"subscribers"' and pg_temp.v('admin', 'public.admin_nl_stats()') ~ '"budget"', 'AC-X-02 ... with the counts');
select is(pg_temp.v('anon', 'public.public_nl_enroll_open()') || ',' || pg_temp.v('authenticated', 'public.public_nl_enroll_open()'), 'true,true',
          'AC-X-02 anon and authenticated can call public_nl_enroll_open');
select ok(pg_temp.v('anon', 'public.public_nl_next_sends()') not like 'ERR:%' and pg_temp.v('authenticated', 'public.public_nl_next_sends()') not like 'ERR:%',
          'AC-X-02 anon and authenticated can call public_nl_next_sends');
select ok(pg_temp.v('service_role', 'public.public_nl_enroll_open()') like 'ERR:42501|%', 'AC-X-02 service_role cannot call public_nl_enroll_open');
select ok(pg_temp.x('anon', 'select private.nl_retention()') like 'ERR:42501|%' and pg_temp.x('service_role', 'select private.run_newsletter_send()') like 'ERR:%',
          'AC-X-02 the private staff functions refuse the API roles');

select * from finish();
rollback;
