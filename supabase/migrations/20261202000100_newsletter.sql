-- TruckeeVibes Newsletter N1 (Spec_Newsletter r4.2 §3, §4.4 apply rules, §4.5 run_newsletter_send, §6.1-6.3, §9): subscribe, confirm,
-- manage, outbox delivery core, provider events, mail budget. N1 only: no issue or issue-send objects exist here.
-- Idempotent: safe to re-run (tables if not exists, functions create or replace, triggers dropped and recreated, cron unscheduled
-- and rescheduled, the settings seed never overwrites).
-- Every table lives in private with RLS enabled and forced and no grants. Callers use the svc_*/public_*/admin_* RPCs below
-- (service_role = the Edge Functions; anon/authenticated = two read RPCs; authenticated admin = admin_nl_stats).
-- All newsletter SQL reads time only through private.nl_now() (tests set `nl.now`), and writes its own timestamps explicitly from it.
-- 1 tables (13); 2 time, hash and mask helpers; 3 consent-log trigger; 4 alerts, fence, suppression, rate limits, gates;
-- 5 subscribe and confirm; 6 lifecycle RPCs; 7 outbox worker RPCs (begin, claim, release, prepare, mark); 8 mail budget;
-- 9 provider events; 10 wake, public and admin reads; 11 staff functions (switches, settings, alerts, Vault writer);
-- 12 retention; 13 run_newsletter_send + cron tv-newsletter-send; 14 canonical grant block (cumulative allowlist).

-- 1 Tables: RLS enabled and forced, no policies, no grants.
create table if not exists private.nl_settings (
  id smallint primary key default 1 check (id = 1),
  enroll_open boolean not null default false,
  send_on boolean not null default false,
  rehearsal_hashes bytea[] not null default '{}',            -- sha256(lower(btrim(email))) of the owner's test addresses
  limit_day int not null default 100 check (limit_day between 1 and 100000),
  limit_month int not null default 3000 check (limit_month between 1 and 3000000),
  confirm_cap_day int not null default 15 check (confirm_cap_day between 0 and 1000),
  other_senders_day int not null default 5 check (other_senders_day between 0 and 1000),
  other_senders_month int not null default 90 check (other_senders_month between 0 and 30000),
  budget_senders_confirmed boolean not null default false,
  send_rate_per_s numeric(4,2) not null default 2 check (send_rate_per_s between 1 and 10),
  trust_xff boolean not null default false,
  require_owner_ok boolean not null default false,
  postal_address text null check (postal_address is null or char_length(btrim(postal_address)) between 10 and 200),
  commercial_content boolean not null default false,
  check (not commercial_content or postal_address is not null),
  content_note_accepted_at timestamptz null,
  wording_version text not null default 'privacy-2026-12' check (wording_version ~ '^[a-z0-9-]{3,40}$'),
  updated_at timestamptz not null default now());
insert into private.nl_settings (id) values (1) on conflict (id) do nothing;

create table if not exists private.nl_subscribers (
  id uuid primary key default gen_random_uuid(),
  public_id uuid not null unique default gen_random_uuid(),
  email text not null check (email = lower(btrim(email)) and char_length(email) between 6 and 254
                             and email ~ '^[^@\s<>]+@[^@\s<>]+\.[a-z]{2,}$'),
  email_hash bytea not null unique,                         -- sha256(email)
  status text not null check (status in ('pending','active','unsubscribed','suppressed')),
  token_version int not null default 1 check (token_version >= 1),
  wording_version text null, source text not null check (source in ('sheet','footer','banner')),
  created_at timestamptz not null default now(), confirmed_at timestamptz null,
  unsubscribed_at timestamptz null, undo_nonce uuid null, undo_expires_at timestamptz null,
  paused_until date null, last_delivered_at timestamptz null,
  rehearsal boolean not null default false);

create table if not exists private.nl_prefs (
  subscriber_id uuid primary key references private.nl_subscribers(id) on delete cascade,
  weekly boolean not null default true, monthly boolean not null default true, updated_at timestamptz not null default now());

create table if not exists private.nl_challenges (
  id uuid primary key default gen_random_uuid(),
  secret_hash bytea not null unique, email_hash bytea not null,
  intent jsonb not null,                                    -- {"kind":"subscribe","prefs":{"weekly":b,"monthly":b}}
  reopt boolean not null default false,
  created_at timestamptz not null default now(), expires_at timestamptz not null,       -- created_at + 7 days
  consumed_at timestamptz null, superseded_at timestamptz null);
create index if not exists nl_challenges_email_idx on private.nl_challenges (email_hash, created_at desc);

create table if not exists private.nl_consent_log (
  id bigint generated always as identity primary key, email_hash bytea not null,
  action text not null check (action in ('grant','regrant','revoke','undo','delete','suppress','pause','prefs')),
  wording_version text null, source text null check (source is null or source ~ '^[a-z_]{2,20}$'),
  at timestamptz not null default now());

create table if not exists private.nl_suppressions (
  email_hash bytea primary key, reason text not null check (reason in ('bounce','complaint','manual')),
  at timestamptz not null default now());

create table if not exists private.nl_abuse_counters (
  scope text not null check (scope in ('sub_addr','sub_ip','sub_global')),
  key bytea not null, hour_start timestamptz not null, n int not null default 0 check (n >= 0),
  primary key (scope, key, hour_start));                    -- fixed UTC hour buckets; global rows use key '\x00'

create table if not exists private.nl_outbox (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('confirm','already','fresh_link')),
  subscriber_id uuid null references private.nl_subscribers(id) on delete cascade,
  challenge_id uuid null references private.nl_challenges(id) on delete cascade,
  state text not null default 'awaiting_payload' check (state in ('awaiting_payload','queued','attempting','sent','failed',
         'ambiguous','skipped_cap','skipped_revoked','expired')),
  payload_text text null,                                   -- exact JSON text sent to Resend; never cast or re-serialized; nulled by retention
  sub_version int null, provider_accepted_at timestamptz null,
  not_before timestamptz not null default now(), lease_until timestamptz null, worker_token uuid null,
  attempts smallint not null default 0, first_attempt_at timestamptz null,
  provider_id text null check (provider_id is null or provider_id ~ '^[A-Za-z0-9-]{1,64}$'),
  error_code text null check (error_code is null or error_code ~ '^[a-z0-9_]{1,40}$'),
  created_at timestamptz not null default now(), done_at timestamptz null);
create index if not exists nl_outbox_due_idx on private.nl_outbox (state, not_before) where state in ('queued','attempting');
create index if not exists nl_outbox_subscriber_id_idx on private.nl_outbox (subscriber_id);
create index if not exists nl_outbox_challenge_id_idx on private.nl_outbox (challenge_id);

create table if not exists private.nl_mail_budget (
  period_kind text not null check (period_kind in ('day','month')), period date not null,
  class text not null check (class in ('confirm','report','issue')), used int not null default 0,
  primary key (period_kind, period, class));

create table if not exists private.nl_mail_reservations (
  logical_key text primary key check (logical_key ~ '^[a-z_]{2,12}:[A-Za-z0-9:_-]{1,80}$'),
  class text not null, utc_day date not null, at timestamptz not null default now());

create table if not exists private.nl_provider_events (
  svix_id text primary key check (svix_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  type text not null check (type in ('email.sent','email.delivered','email.bounced','email.complained','email.delivery_delayed')),
  bounce_kind text null check (bounce_kind in ('permanent','transient','undetermined')),
  email_hashes bytea[] not null, provider_id text null check (provider_id is null or provider_id ~ '^[A-Za-z0-9-]{1,64}$'),
  send_ref text null check (send_ref is null or send_ref ~ '^(ob|nl):[0-9a-f-]{36}$'),
  received_at timestamptz not null default now(), applied_at timestamptz null,
  apply_error text null check (apply_error is null or apply_error ~ '^[a-z0-9_]{1,40}$'), apply_attempts smallint not null default 0);

create table if not exists private.nl_alerts (
  dedupe_key text primary key check (dedupe_key ~ '^[a-z0-9_:-]{3,80}$'), kind text not null,
  detail jsonb not null default '{}', created_at timestamptz not null default now(),
  emailed_at timestamptz null,                              -- set only by the daily-email channel
  queued_at timestamptz null);                              -- set only by the Owner Queue channel; independent markers

create table if not exists private.nl_worker (
  id smallint primary key default 1 check (id = 1), worker uuid null, lease_until timestamptz null,
  retention_day date null);                                 -- Pacific date of the last nl_retention() run

alter table private.nl_settings         enable row level security; alter table private.nl_settings         force row level security;
alter table private.nl_subscribers      enable row level security; alter table private.nl_subscribers      force row level security;
alter table private.nl_prefs            enable row level security; alter table private.nl_prefs            force row level security;
alter table private.nl_challenges       enable row level security; alter table private.nl_challenges       force row level security;
alter table private.nl_consent_log      enable row level security; alter table private.nl_consent_log      force row level security;
alter table private.nl_suppressions     enable row level security; alter table private.nl_suppressions     force row level security;
alter table private.nl_abuse_counters   enable row level security; alter table private.nl_abuse_counters   force row level security;
alter table private.nl_outbox           enable row level security; alter table private.nl_outbox           force row level security;
alter table private.nl_mail_budget      enable row level security; alter table private.nl_mail_budget      force row level security;
alter table private.nl_mail_reservations enable row level security; alter table private.nl_mail_reservations force row level security;
alter table private.nl_provider_events  enable row level security; alter table private.nl_provider_events  force row level security;
alter table private.nl_alerts           enable row level security; alter table private.nl_alerts           force row level security;
alter table private.nl_worker           enable row level security; alter table private.nl_worker           force row level security;

-- 2 Time, hash, mask and URL helpers.
-- The test clock: `set local nl.now = '2026-12-02 10:00Z'`; unset or empty -> now().
create or replace function private.nl_now() returns timestamptz
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(current_setting('nl.now', true), '')::timestamptz, now())
$$;

-- sha256 of the normalized address (the digest of the text, as bytea).
create or replace function private.nl_hash(p_email text) returns bytea
language sql immutable security definer set search_path = '' as $$
  select extensions.digest(lower(btrim(p_email)), 'sha256')
$$;

-- Masked address: first character of the local part, three bullets, @, the full domain (a•••@example.test).
create or replace function private.nl_mask(p_email text) returns text
language sql immutable security definer set search_path = '' as $$
  select left(p_email, 1) || '•••@' || split_part(p_email, '@', 2)
$$;

-- Like private.notify_url_ok, for the newsletter-send path: EXACTLY https://<project host>/functions/v1/newsletter-send.
create or replace function private.nl_url_ok(p_url text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p_url = 'https://' || private.notify_project_host() || '/functions/v1/newsletter-send', false)
$$;

-- 3 Consent log: append-only. UPDATE always raises; DELETE raises unless nl_retention() set nl.retention = on; TRUNCATE raises.
create or replace function private.nl_consent_log_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('nl.retention', true), '') = 'on' then return old; end if;
  raise exception 'nl_consent_log_append_only' using errcode = '55000';
end $$;

drop trigger if exists nl_consent_log_append_only on private.nl_consent_log;
create trigger nl_consent_log_append_only before update or delete on private.nl_consent_log
  for each row execute function private.nl_consent_log_guard();
drop trigger if exists nl_consent_log_no_truncate on private.nl_consent_log;
create trigger nl_consent_log_no_truncate before truncate on private.nl_consent_log
  for each statement execute function private.nl_consent_log_guard();

-- 4 Shared internals (no grants).
-- One alert per dedupe key (both channel markers start null).
create or replace function private.nl_alert(p_key text, p_kind text, p_detail jsonb default '{}') returns void
language sql security definer set search_path = '' as $$
  insert into private.nl_alerts (dedupe_key, kind, detail, created_at)
  values (p_key, p_kind, coalesce(p_detail, '{}'::jsonb), private.nl_now()) on conflict (dedupe_key) do nothing
$$;

-- Subscriber-hash serialization (subscribe vs suppression and other per-address paths).
create or replace function private.nl_email_xact_lock(p_h bytea) returns void
language sql security definer set search_path = '' as $$
  select pg_advisory_xact_lock(hashtext('nl:' || encode(p_h, 'hex')))
$$;

create or replace function private.nl_maybe_supabase_pro() returns void
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  perform pg_advisory_xact_lock(7311046203);
  select count(*)::int into v_n from private.nl_subscribers s where s.status = 'active';
  if v_n >= 250 then perform private.nl_alert('supabase_pro:250', 'supabase_pro', '{}'::jsonb); end if;
end $$;

-- The fence (§3.5): every awaiting_payload/queued outbox row of this subscriber or of a challenge of this hash -> skipped_revoked with
-- the payload erased. Rows already `attempting` are left to svc_nl_prepare's re-check (same subscriber row lock). Returns rows changed.
create or replace function private.nl_fence(p_sub uuid, p_hash bytea) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  update private.nl_outbox o
     set state = 'skipped_revoked', payload_text = null, lease_until = null, worker_token = null,
         done_at = coalesce(o.done_at, private.nl_now())
   where o.state in ('awaiting_payload', 'queued')
     and ((p_sub is not null and o.subscriber_id = p_sub)
          or (p_hash is not null and o.challenge_id in (select c.id from private.nl_challenges c where c.email_hash = p_hash)));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Suppression (§3.5): upsert the tombstone, subscriber -> suppressed if present, fence, consent `suppress` (once per change).
create or replace function private.nl_suppress_apply(p_hash bytea, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); v_new integer; v_has boolean; v_chg boolean := false; sub private.nl_subscribers;
begin
  perform private.nl_email_xact_lock(p_hash);
  insert into private.nl_suppressions (email_hash, reason, at) values (p_hash, p_reason, v_now) on conflict (email_hash) do nothing;
  get diagnostics v_new = row_count;
  select * into sub from private.nl_subscribers s where s.email_hash = p_hash for update;
  v_has := found;
  if v_has and sub.status <> 'suppressed' then
    update private.nl_subscribers set status = 'suppressed', undo_nonce = null, undo_expires_at = null where id = sub.id;
    v_chg := true;
  end if;
  if v_new > 0 or v_chg then
    insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
      values (p_hash, 'suppress', case when v_has then sub.wording_version end, p_reason, v_now);
  end if;
  perform private.nl_fence(case when v_has then sub.id end, p_hash);
end $$;

-- Subscribe/fresh-link limits (§3.3 step 6). The caller holds the counters advisory lock. Every check runs first; the counters are
-- incremented only when all pass, so a refused request consumes nothing (and creates no row). Fixed UTC hour buckets.
create or replace function private.nl_rate(p_h bytea, p_ip bytea, p_trust boolean, p_now timestamptz) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_hour timestamptz := date_trunc('hour', p_now at time zone 'UTC') at time zone 'UTC';
  v_ip boolean := coalesce(p_trust, false) and p_ip is not null;
begin
  if (select coalesce(sum(c.n), 0) from private.nl_abuse_counters c
       where c.scope = 'sub_addr' and c.key = p_h and c.hour_start > p_now - interval '24 hours') >= 3 then
    return false;
  end if;
  if exists (select 1 from private.nl_challenges c where c.email_hash = p_h and c.created_at > p_now - interval '10 minutes')
     or exists (select 1 from private.nl_outbox o
                 where o.created_at > p_now - interval '10 minutes'
                   and (o.subscriber_id in (select s.id from private.nl_subscribers s where s.email_hash = p_h)
                        or o.challenge_id in (select c.id from private.nl_challenges c where c.email_hash = p_h))) then
    return false;
  end if;
  if v_ip and coalesce((select c.n from private.nl_abuse_counters c
                         where c.scope = 'sub_ip' and c.key = p_ip and c.hour_start = v_hour), 0) >= 10 then
    return false;
  end if;
  if coalesce((select c.n from private.nl_abuse_counters c
                where c.scope = 'sub_global' and c.key = '\x00'::bytea and c.hour_start = v_hour), 0) >= 50 then
    return false;
  end if;
  insert into private.nl_abuse_counters (scope, key, hour_start, n) values ('sub_addr', p_h, v_hour, 1)
    on conflict (scope, key, hour_start) do update set n = private.nl_abuse_counters.n + 1;
  if v_ip then
    insert into private.nl_abuse_counters (scope, key, hour_start, n) values ('sub_ip', p_ip, v_hour, 1)
      on conflict (scope, key, hour_start) do update set n = private.nl_abuse_counters.n + 1;
  end if;
  insert into private.nl_abuse_counters (scope, key, hour_start, n) values ('sub_global', '\x00'::bytea, v_hour, 1)
    on conflict (scope, key, hour_start) do update set n = private.nl_abuse_counters.n + 1;
  return true;
end $$;

-- Token gate for the manage RPCs: locks the subscriber row (for update) and returns null when the token's version (and, when
-- p_check_exp, its expiry; a null expiry then counts as expired) still holds, else gone | stale | expired.
create or replace function private.nl_gate(p_public_id uuid, p_version integer, p_exp timestamptz, p_check_exp boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare v_ver integer;
begin
  select s.token_version into v_ver from private.nl_subscribers s where s.public_id = p_public_id for update;
  if not found then return 'gone'; end if;
  if v_ver is distinct from p_version then return 'stale'; end if;
  if p_check_exp and (p_exp is null or p_exp <= private.nl_now()) then return 'expired'; end if;
  return null;
end $$;

-- The get_prefs-shaped success answer.
create or replace function private.nl_view(p_public_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('ok', true, 'masked', private.nl_mask(s.email), 'status', s.status,
                            'prefs', jsonb_build_object('weekly', coalesce(p.weekly, true), 'monthly', coalesce(p.monthly, true)),
                            'paused_until', s.paused_until)
    from private.nl_subscribers s left join private.nl_prefs p on p.subscriber_id = s.id
   where s.public_id = p_public_id
$$;

-- 5 Subscribe (§3.3, one transaction; lock order: settings row for share, counters (one advisory lock), subscriber row).
create or replace function public.svc_nl_subscribe(p_email text, p_prefs jsonb, p_source text, p_ip_key bytea, p_secret_hash bytea) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := private.nl_now(); s private.nl_settings; v_email text; v_h bytea; v_rehearsal boolean; v_prefs jsonb;
  v_weekly boolean; v_monthly boolean; v_intent jsonb; sub private.nl_subscribers; v_ch uuid; v_ob uuid; v_reopt boolean := false;
begin
  select * into s from private.nl_settings x where x.id = 1 for share;
  if not found then
    perform private.nl_alert('limits_unreadable:' || (v_now at time zone 'UTC')::date, 'limits_unreadable', '{}'::jsonb);
    return '{"act":"none"}'::jsonb;
  end if;
  -- 2 normalize and validate
  v_email := lower(btrim(p_email));
  if v_email is null or char_length(v_email) not between 6 and 254 or v_email !~ '^[^@\s<>]+@[^@\s<>]+\.[a-z]{2,}$' then
    return '{"act":"none"}'::jsonb;
  end if;
  if p_source is null or p_source not in ('sheet', 'footer', 'banner') or p_secret_hash is null then
    return '{"act":"none"}'::jsonb;
  end if;
  v_prefs := coalesce(p_prefs, '{}'::jsonb);
  if jsonb_typeof(v_prefs) <> 'object'
     or exists (select 1 from jsonb_each(v_prefs) e where e.key not in ('weekly', 'monthly') or jsonb_typeof(e.value) <> 'boolean') then
    return '{"act":"none"}'::jsonb;
  end if;
  v_weekly := coalesce((v_prefs ->> 'weekly')::boolean, true);
  v_monthly := coalesce((v_prefs ->> 'monthly')::boolean, true);
  -- 3 hash and rehearsal
  v_h := private.nl_hash(v_email);
  v_rehearsal := v_h = any (s.rehearsal_hashes);
  -- 4 closed enrollment (rehearsal addresses are always allowed)
  if not s.enroll_open and not v_rehearsal then return '{"act":"none"}'::jsonb; end if;
  -- 5 tombstone (re-checked after the per-hash lock)
  if exists (select 1 from private.nl_suppressions x where x.email_hash = v_h) then return '{"act":"none"}'::jsonb; end if;
  perform private.nl_email_xact_lock(v_h);
  if exists (select 1 from private.nl_suppressions x where x.email_hash = v_h) then return '{"act":"none"}'::jsonb; end if;
  -- 6 limits: one advisory lock serializes every counter decision (refusals are decided before any increment)
  perform pg_advisory_xact_lock(7311046202);
  if exists (select 1 from private.nl_challenges c where c.secret_hash = p_secret_hash) then return '{"act":"none"}'::jsonb; end if;
  select * into sub from private.nl_subscribers x where x.email_hash = v_h for update;
  if not found then
    if not private.nl_rate(v_h, p_ip_key, s.trust_xff, v_now) then return '{"act":"none"}'::jsonb; end if;
    insert into private.nl_subscribers (email, email_hash, status, wording_version, source, created_at, rehearsal)
      values (v_email, v_h, 'pending', s.wording_version, p_source, v_now, v_rehearsal) returning * into sub;
  elsif sub.status = 'pending' then
    if not private.nl_rate(v_h, p_ip_key, s.trust_xff, v_now) then return '{"act":"none"}'::jsonb; end if;
    update private.nl_subscribers set wording_version = s.wording_version, source = p_source where id = sub.id;
  elsif sub.status = 'unsubscribed' then
    if not private.nl_rate(v_h, p_ip_key, s.trust_xff, v_now) then return '{"act":"none"}'::jsonb; end if;
    v_reopt := true;
    update private.nl_subscribers set wording_version = s.wording_version, source = p_source where id = sub.id;
  elsif sub.status = 'active' then
    if exists (select 1 from private.nl_outbox o
                where o.kind = 'already' and o.subscriber_id = sub.id and o.created_at > v_now - interval '24 hours') then
      return '{"act":"none"}'::jsonb;
    end if;
    if not private.nl_rate(v_h, p_ip_key, s.trust_xff, v_now) then return '{"act":"none"}'::jsonb; end if;
    insert into private.nl_outbox (kind, subscriber_id, sub_version, state, not_before, created_at)
      values ('already', sub.id, sub.token_version, 'awaiting_payload', v_now, v_now) returning id into v_ob;
    return jsonb_build_object('act', 'already', 'outbox', v_ob, 'public_id', sub.public_id, 'version', sub.token_version,
                              'masked', private.nl_mask(sub.email));
  else
    return '{"act":"none"}'::jsonb;   -- suppressed
  end if;
  v_intent := jsonb_build_object('kind', 'subscribe', 'prefs', jsonb_build_object('weekly', v_weekly, 'monthly', v_monthly));
  insert into private.nl_challenges (secret_hash, email_hash, intent, reopt, created_at, expires_at)
    values (p_secret_hash, v_h, v_intent, v_reopt, v_now, v_now + interval '7 days') returning id into v_ch;
  insert into private.nl_outbox (kind, subscriber_id, challenge_id, state, not_before, created_at)
    values ('confirm', sub.id, v_ch, 'awaiting_payload', v_now, v_now) returning id into v_ob;
  return jsonb_build_object('act', 'confirm', 'outbox', v_ob, 'masked', private.nl_mask(v_email), 'intent', v_intent);
end $$;

-- Store the exact payload text (never cast or re-serialized): only from awaiting_payload and within 10 minutes of created_at;
-- it must parse as a JSON object (checked on a copy in a sub-block); otherwise false and nothing is stored.
create or replace function public.svc_nl_outbox_fill(p_outbox uuid, p_payload_text text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); o private.nl_outbox; j jsonb;
begin
  if p_outbox is null or p_payload_text is null then return false; end if;
  select * into o from private.nl_outbox x where x.id = p_outbox for update;
  if not found or o.state <> 'awaiting_payload' or v_now > o.created_at + interval '10 minutes' then return false; end if;
  begin
    j := p_payload_text::jsonb;
    if jsonb_typeof(j) <> 'object' then return false; end if;
  exception when others then
    return false;
  end;
  update private.nl_outbox set payload_text = p_payload_text, state = 'queued' where id = o.id;
  return true;
end $$;

-- Read-only look at a challenge: unknown | used | superseded | expired, else ok with the masked address and the intent.
create or replace function public.svc_nl_challenge_peek(p_secret_hash bytea) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c private.nl_challenges; v_email text;
begin
  select * into c from private.nl_challenges x where x.secret_hash = p_secret_hash;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  if c.consumed_at is not null then return '{"ok":false,"code":"used"}'::jsonb; end if;
  if c.superseded_at is not null then return '{"ok":false,"code":"superseded"}'::jsonb; end if;
  if c.expires_at <= private.nl_now() then return '{"ok":false,"code":"expired"}'::jsonb; end if;
  select s.email into v_email from private.nl_subscribers s where s.email_hash = c.email_hash;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  return jsonb_build_object('ok', true, 'masked', private.nl_mask(v_email), 'intent', c.intent);
end $$;

-- Confirm (§3.4). Lock order subscriber -> challenge (the order delete/fence/prepare use, so no deadlock): the challenge is read
-- unlocked to find the hash, the subscriber is locked, then the challenge is locked and re-read. Results in spec order:
-- unknown, used, superseded, expired, suppressed.
create or replace function public.svc_nl_confirm(p_secret_hash bytea) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); c private.nl_challenges; sub private.nl_subscribers; v_hash bytea; v_ver integer;
begin
  select x.email_hash into v_hash from private.nl_challenges x where x.secret_hash = p_secret_hash;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  select * into sub from private.nl_subscribers s where s.email_hash = v_hash for update;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  select * into c from private.nl_challenges x where x.secret_hash = p_secret_hash for update;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  if c.consumed_at is not null then return '{"ok":false,"code":"used"}'::jsonb; end if;
  if c.superseded_at is not null then return '{"ok":false,"code":"superseded"}'::jsonb; end if;
  if c.expires_at <= v_now then return '{"ok":false,"code":"expired"}'::jsonb; end if;
  if sub.status = 'suppressed' or exists (select 1 from private.nl_suppressions x where x.email_hash = c.email_hash) then
    return '{"ok":false,"code":"suppressed"}'::jsonb;
  end if;
  v_ver := case when c.reopt then sub.token_version + 1 else sub.token_version end;
  update private.nl_subscribers
     set status = 'active', confirmed_at = v_now, token_version = v_ver,
         paused_until = case when c.reopt then null else paused_until end,
         unsubscribed_at = case when c.reopt then null else unsubscribed_at end,
         undo_nonce = null, undo_expires_at = null
   where id = sub.id;
  insert into private.nl_prefs (subscriber_id, weekly, monthly, updated_at)
    values (sub.id, coalesce((c.intent #>> '{prefs,weekly}')::boolean, true), coalesce((c.intent #>> '{prefs,monthly}')::boolean, true), v_now)
    on conflict (subscriber_id) do update set weekly = excluded.weekly, monthly = excluded.monthly, updated_at = excluded.updated_at;
  insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
    values (c.email_hash, case when c.reopt then 'regrant' else 'grant' end, sub.wording_version, sub.source, v_now);
  update private.nl_challenges set consumed_at = v_now where id = c.id;
  update private.nl_challenges set superseded_at = v_now
   where email_hash = c.email_hash and id <> c.id and consumed_at is null and superseded_at is null;
  perform private.nl_maybe_supabase_pro();
  return jsonb_build_object('ok', true, 'public_id', sub.public_id, 'version', v_ver);
end $$;

-- 6 Lifecycle RPCs (§3.2, §3.5): each runs in one transaction holding the subscriber row lock (private.nl_gate).
create or replace function public.svc_nl_get_prefs(p_public_id uuid, p_version integer, p_exp timestamptz) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_code text;
begin
  v_code := private.nl_gate(p_public_id, p_version, p_exp, true);
  if v_code is not null then return jsonb_build_object('ok', false, 'code', v_code); end if;
  return private.nl_view(p_public_id);
end $$;

-- Masked address and status only; no expiry; read-only.
create or replace function public.svc_nl_peek_unsub(p_public_id uuid, p_version integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare sub private.nl_subscribers;
begin
  select * into sub from private.nl_subscribers s where s.public_id = p_public_id;
  if not found then return '{"ok":false,"code":"gone"}'::jsonb; end if;
  if sub.token_version is distinct from p_version then return '{"ok":false,"code":"stale"}'::jsonb; end if;
  return jsonb_build_object('ok', true, 'masked', private.nl_mask(sub.email), 'status', sub.status);
end $$;

-- Only an object whose keys are a subset of weekly, monthly with boolean values; consent `prefs`.
create or replace function public.svc_nl_set_prefs(p_public_id uuid, p_version integer, p_exp timestamptz, p_prefs jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); v_code text; sub private.nl_subscribers;
begin
  v_code := private.nl_gate(p_public_id, p_version, p_exp, true);
  if v_code is not null then return jsonb_build_object('ok', false, 'code', v_code); end if;
  if p_prefs is null or jsonb_typeof(p_prefs) <> 'object'
     or exists (select 1 from jsonb_each(p_prefs) e where e.key not in ('weekly', 'monthly') or jsonb_typeof(e.value) <> 'boolean') then
    return '{"ok":false,"code":"bad_prefs"}'::jsonb;
  end if;
  select * into sub from private.nl_subscribers s where s.public_id = p_public_id;
  insert into private.nl_prefs (subscriber_id, weekly, monthly, updated_at)
    values (sub.id, coalesce((p_prefs ->> 'weekly')::boolean, true), coalesce((p_prefs ->> 'monthly')::boolean, true), v_now)
    on conflict (subscriber_id) do update
      set weekly = coalesce((p_prefs ->> 'weekly')::boolean, private.nl_prefs.weekly),
          monthly = coalesce((p_prefs ->> 'monthly')::boolean, private.nl_prefs.monthly), updated_at = v_now;
  insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
    values (sub.email_hash, 'prefs', sub.wording_version, sub.source, v_now);
  return private.nl_view(p_public_id);
end $$;

-- paused_until = Pacific date of nl_now() + 7 * p_weeks (1..12); consent `pause`. A pause covers sends whose attempt falls on a
-- Pacific date up to and including paused_until.
create or replace function public.svc_nl_pause(p_public_id uuid, p_version integer, p_exp timestamptz, p_weeks integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); v_code text; sub private.nl_subscribers;
begin
  if p_weeks is null or p_weeks not between 1 and 12 then raise exception 'invalid_input' using errcode = '22023', detail = 'weeks'; end if;
  v_code := private.nl_gate(p_public_id, p_version, p_exp, true);
  if v_code is not null then return jsonb_build_object('ok', false, 'code', v_code); end if;
  select * into sub from private.nl_subscribers s where s.public_id = p_public_id;
  update private.nl_subscribers set paused_until = (v_now at time zone 'America/Los_Angeles')::date + 7 * p_weeks where id = sub.id;
  insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
    values (sub.email_hash, 'pause', sub.wording_version, sub.source, v_now);
  return private.nl_view(p_public_id);
end $$;

-- Unsubscribe: active -> unsubscribed (consent `revoke`, fence). Already unsubscribed: no change, the existing nonce/expiry come back
-- (never extended). A page call (p_issue_undo) with no nonce yet sets nonce + (unsubscribed_at + 30 days). p_exp null = no expiry
-- check (unsub tokens and every one-click call). token_version unchanged.
create or replace function public.svc_nl_unsubscribe(p_public_id uuid, p_version integer, p_exp timestamptz, p_issue_undo boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); v_code text; sub private.nl_subscribers;
begin
  v_code := private.nl_gate(p_public_id, p_version, p_exp, p_exp is not null);
  if v_code is not null then return jsonb_build_object('ok', false, 'code', v_code); end if;
  select * into sub from private.nl_subscribers s where s.public_id = p_public_id;
  if sub.status = 'active' then
    update private.nl_subscribers set status = 'unsubscribed', unsubscribed_at = v_now where id = sub.id returning * into sub;
    insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
      values (sub.email_hash, 'revoke', sub.wording_version, sub.source, v_now);
    perform private.nl_fence(sub.id, sub.email_hash);
  end if;
  if sub.status = 'unsubscribed' and coalesce(p_issue_undo, false) and sub.undo_nonce is null
     and sub.unsubscribed_at + interval '30 days' > v_now then
    update private.nl_subscribers
       set undo_nonce = gen_random_uuid(), undo_expires_at = sub.unsubscribed_at + interval '30 days'
     where id = sub.id returning * into sub;
  end if;
  if sub.status <> 'unsubscribed' then   -- pending or suppressed: nothing to undo; the fence still runs
    perform private.nl_fence(sub.id, sub.email_hash);
    return jsonb_build_object('ok', true, 'undo_nonce', null, 'undo_expires_at', null);
  end if;
  return jsonb_build_object('ok', true, 'undo_nonce', sub.undo_nonce, 'undo_expires_at', sub.undo_expires_at);
end $$;

-- Undo: status unsubscribed, nonce equal, now < undo_expires_at, hash not suppressed -> active, consent `undo`.
create or replace function public.svc_nl_undo(p_public_id uuid, p_version integer, p_nonce uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); v_code text; sub private.nl_subscribers;
begin
  v_code := private.nl_gate(p_public_id, p_version, null, false);
  if v_code is not null then return jsonb_build_object('ok', false, 'code', v_code); end if;
  select * into sub from private.nl_subscribers s where s.public_id = p_public_id;
  if sub.status = 'suppressed' or exists (select 1 from private.nl_suppressions x where x.email_hash = sub.email_hash) then
    return '{"ok":false,"code":"suppressed"}'::jsonb;
  end if;
  if sub.status = 'pending' then return '{"ok":false,"code":"not_unsubscribed"}'::jsonb; end if;
  if sub.status = 'active' or sub.undo_nonce is null or p_nonce is null or sub.undo_nonce <> p_nonce then
    return '{"ok":false,"code":"used"}'::jsonb;
  end if;
  if sub.undo_expires_at is null or v_now >= sub.undo_expires_at then return '{"ok":false,"code":"expired"}'::jsonb; end if;
  update private.nl_subscribers set status = 'active', undo_nonce = null, undo_expires_at = null where id = sub.id;
  insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
    values (sub.email_hash, 'undo', sub.wording_version, sub.source, v_now);
  perform private.nl_maybe_supabase_pro();
  return '{"ok":true}'::jsonb;
end $$;

-- Delete: consent `delete`; outbox rows and challenges of the hash and the subscriber (prefs cascade) go. The tombstone and the
-- consent log stay (hashes only); an older challenge of the hash is gone, so it cannot re-create the row.
create or replace function public.svc_nl_delete(p_public_id uuid, p_version integer, p_exp timestamptz) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); v_code text; sub private.nl_subscribers;
begin
  v_code := private.nl_gate(p_public_id, p_version, p_exp, true);
  if v_code is not null then return jsonb_build_object('ok', false, 'code', v_code); end if;
  select * into sub from private.nl_subscribers s where s.public_id = p_public_id;
  insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
    values (sub.email_hash, 'delete', sub.wording_version, sub.source, v_now);
  delete from private.nl_outbox o
   where o.subscriber_id = sub.id or o.challenge_id in (select c.id from private.nl_challenges c where c.email_hash = sub.email_hash);
  delete from private.nl_challenges c where c.email_hash = sub.email_hash;
  delete from private.nl_subscribers s where s.id = sub.id;
  return '{"ok":true}'::jsonb;
end $$;

-- Fresh prefs link: the function verified the signature (expiry may be past). Same sub_addr / sub_global limits as subscribe (and
-- sub_ip when trusted). Status active or unsubscribed; version must match. The address goes only to the service-role function.
create or replace function public.svc_nl_fresh_link(p_public_id uuid, p_version integer, p_ip_key bytea) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); s private.nl_settings; sub private.nl_subscribers; v_ob uuid;
begin
  select * into s from private.nl_settings x where x.id = 1 for share;
  if not found then
    perform private.nl_alert('limits_unreadable:' || (v_now at time zone 'UTC')::date, 'limits_unreadable', '{}'::jsonb);
    return '{"act":"none"}'::jsonb;
  end if;
  select * into sub from private.nl_subscribers x where x.public_id = p_public_id;
  if not found or sub.token_version is distinct from p_version or sub.status not in ('active', 'unsubscribed') then
    return '{"act":"none"}'::jsonb;
  end if;
  perform private.nl_email_xact_lock(sub.email_hash);
  if exists (select 1 from private.nl_suppressions x where x.email_hash = sub.email_hash) then return '{"act":"none"}'::jsonb; end if;
  perform pg_advisory_xact_lock(7311046202);
  select * into sub from private.nl_subscribers x where x.id = sub.id for update;
  if not found or sub.token_version is distinct from p_version or sub.status not in ('active', 'unsubscribed') then
    return '{"act":"none"}'::jsonb;
  end if;
  if exists (select 1 from private.nl_suppressions x where x.email_hash = sub.email_hash) then return '{"act":"none"}'::jsonb; end if;
  if not s.enroll_open and not (sub.rehearsal or sub.email_hash = any (coalesce(s.rehearsal_hashes, '{}'::bytea[]))) then
    return '{"act":"none"}'::jsonb;
  end if;
  if not private.nl_rate(sub.email_hash, p_ip_key, s.trust_xff, v_now) then return '{"act":"none"}'::jsonb; end if;
  insert into private.nl_outbox (kind, subscriber_id, sub_version, state, not_before, created_at)
    values ('fresh_link', sub.id, sub.token_version, 'awaiting_payload', v_now, v_now) returning id into v_ob;
  return jsonb_build_object('act', 'fresh_link', 'outbox', v_ob, 'public_id', sub.public_id, 'version', sub.token_version,
                            'masked', private.nl_mask(sub.email), 'email', sub.email);
end $$;

create or replace function public.svc_nl_suppress(p_email_hash bytea, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_email_hash is null then raise exception 'invalid_input' using errcode = '22023', detail = 'email_hash'; end if;
  if p_reason is null or p_reason not in ('bounce', 'complaint', 'manual') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'reason';
  end if;
  perform private.nl_suppress_apply(p_email_hash, p_reason);
end $$;

-- 7 Outbox worker RPCs (§3.2, §6.2). Only private.nl_outbox is touched.
-- Take (or renew, for the same worker) the one worker lease for 60 s if it is free, expired or already this worker's.
create or replace function public.svc_nl_worker_begin(p_worker uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now();
begin
  if p_worker is null then return false; end if;
  insert into private.nl_worker (id) values (1) on conflict (id) do nothing;
  update private.nl_worker w set worker = p_worker, lease_until = v_now + interval '60 seconds'
   where w.id = 1 and (w.worker is null or w.lease_until is null or w.lease_until <= v_now or w.worker = p_worker);
  return found;
end $$;

-- queued with not_before <= now, or attempting with an expired lease; oldest first; skip locked; lease 90 s;
-- payload_text comes back exactly as stored.
create or replace function public.svc_nl_outbox_claim(p_worker uuid, p_limit integer) returns table(id uuid, payload_text text)
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); v_id uuid; v_limit integer := greatest(1, least(coalesce(p_limit, 1), 500));
begin
  if p_worker is null then return; end if;
  for v_id in
    select o.id from private.nl_outbox o
     where (o.state = 'queued' and o.not_before <= v_now) or (o.state = 'attempting' and o.lease_until < v_now)
     order by o.created_at, o.id limit v_limit for update skip locked
  loop
    update private.nl_outbox o set worker_token = p_worker, lease_until = v_now + interval '90 seconds'
     where o.id = v_id returning o.payload_text into payload_text;
    id := v_id;
    return next;
  end loop;
end $$;

-- Clears the lease on this worker's claimed rows that are still queued; returns the count.
create or replace function public.svc_nl_release(p_worker uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  if p_worker is null then return 0; end if;
  update private.nl_outbox o set lease_until = null, worker_token = null where o.worker_token = p_worker and o.state = 'queued';
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- The single linearization point (§6.2). Lock order: settings for share, subscriber for update (if any), the row for update.
-- {go:true} or {go:false, code: lease | revoked | cap | late}. Ref 'ob:<id>' only (outbox).
create or replace function public.svc_nl_prepare(p_ref text, p_worker uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := private.nl_now(); v_id uuid; s private.nl_settings; o private.nl_outbox; sub private.nl_subscribers;
  ch private.nl_challenges; v_has_sub boolean := false; v_revoke boolean := false; v_ch_found boolean;
begin
  if p_ref is null or p_worker is null
     or p_ref !~ '^ob:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return '{"go":false,"code":"lease"}'::jsonb;
  end if;
  v_id := substr(p_ref, 4)::uuid;
  select * into s from private.nl_settings x where x.id = 1 for share;
  select * into o from private.nl_outbox x where x.id = v_id;
  if not found then return '{"go":false,"code":"lease"}'::jsonb; end if;
  if o.subscriber_id is not null then
    select * into sub from private.nl_subscribers x where x.id = o.subscriber_id for update;
    v_has_sub := found;
  end if;
  select * into o from private.nl_outbox x where x.id = v_id for update;
  if not found then return '{"go":false,"code":"lease"}'::jsonb; end if;
  if o.worker_token is distinct from p_worker or o.lease_until is null or o.lease_until <= v_now
     or o.state not in ('queued', 'attempting') then
    return '{"go":false,"code":"lease"}'::jsonb;
  end if;
  -- retry window: 23 h after the first attempt the row expires
  if o.first_attempt_at is not null and v_now >= o.first_attempt_at + interval '23 hours' then
    update private.nl_outbox set state = 'expired', done_at = v_now, error_code = 'late', lease_until = null, worker_token = null where id = o.id;
    return '{"go":false,"code":"late"}'::jsonb;
  end if;
  if o.kind = 'confirm' then
    select * into ch from private.nl_challenges x where x.id = o.challenge_id;
    v_ch_found := found;
    v_revoke := not v_ch_found or ch.consumed_at is not null or ch.superseded_at is not null or ch.expires_at <= v_now;
  elsif o.kind = 'already' then
    v_revoke := not v_has_sub or sub.status <> 'active' or sub.token_version is distinct from o.sub_version;
  else   -- fresh_link
    v_revoke := not v_has_sub or sub.status not in ('active', 'unsubscribed') or sub.token_version is distinct from o.sub_version;
  end if;
  if not v_revoke and v_has_sub and (sub.status = 'suppressed'
       or exists (select 1 from private.nl_suppressions x where x.email_hash = sub.email_hash)) then
    v_revoke := true;
  end if;
  if not v_revoke and not coalesce(s.enroll_open, false)
     and not (v_has_sub and (sub.rehearsal or sub.email_hash = any (coalesce(s.rehearsal_hashes, '{}'::bytea[])))) then
    v_revoke := true;
  end if;
  if v_revoke then
    update private.nl_outbox set state = 'skipped_revoked', payload_text = null, done_at = v_now, lease_until = null, worker_token = null
     where id = o.id;
    return '{"go":false,"code":"revoked"}'::jsonb;
  end if;
  -- budget (class confirm for every outbox kind; the same logical key is reused on a retry)
  if not public.svc_nl_budget_reserve('confirm', p_ref) then
    update private.nl_outbox set state = 'skipped_cap', done_at = v_now, lease_until = null, worker_token = null where id = o.id;
    return '{"go":false,"code":"cap"}'::jsonb;
  end if;
  update private.nl_outbox set state = 'attempting', attempts = attempts + 1, first_attempt_at = coalesce(first_attempt_at, v_now)
   where id = o.id;
  return '{"go":true}'::jsonb;
end $$;

-- Lease holder only (else no-op). sent | failed | ambiguous | rate_limited. An ambiguous result on a row that already has
-- provider_accepted_at records sent (order-independent with the webhook). rate_limited -> queued, not_before = now + retry_after_s.
create or replace function public.svc_nl_mark(p_ref text, p_worker uuid, p_result text, p_provider_id text, p_error text, p_retry_after_s integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := private.nl_now(); v_id uuid; o private.nl_outbox;
  v_pid text := case when p_provider_id ~ '^[A-Za-z0-9-]{1,64}$' then p_provider_id end;
  v_err text := case when p_error ~ '^[a-z0-9_]{1,40}$' then p_error end;
begin
  if p_result is null or p_result not in ('sent', 'failed', 'ambiguous', 'rate_limited') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'result';
  end if;
  if p_ref is null or p_worker is null
     or p_ref !~ '^ob:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return;
  end if;
  v_id := substr(p_ref, 4)::uuid;
  select * into o from private.nl_outbox x where x.id = v_id for update;
  if not found or o.worker_token is distinct from p_worker or o.state <> 'attempting' then return; end if;
  if p_result = 'sent' or (p_result = 'ambiguous' and o.provider_accepted_at is not null) then
    update private.nl_outbox set state = 'sent', done_at = v_now, provider_id = coalesce(v_pid, provider_id), error_code = null,
           lease_until = null, worker_token = null where id = o.id;
  elsif p_result = 'failed' then
    update private.nl_outbox set state = 'failed', done_at = v_now, error_code = coalesce(v_err, 'failed'),
           lease_until = null, worker_token = null where id = o.id;
  elsif p_result = 'ambiguous' then
    update private.nl_outbox set state = 'ambiguous', done_at = v_now, error_code = coalesce(v_err, 'ambiguous'),
           lease_until = null, worker_token = null where id = o.id;
  else
    update private.nl_outbox
       set state = 'queued', not_before = v_now + make_interval(secs => greatest(0, least(coalesce(p_retry_after_s, 2), 60))),
           lease_until = null, worker_token = null
     where id = o.id;
  end if;
end $$;

-- 8 Mail budget (§6.3). A logical key charges at most once; the six day/month rows are locked in (period_kind, period, class) order.
create or replace function public.svc_nl_budget_reserve(p_class text, p_logical_key text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := private.nl_now(); v_day date := (private.nl_now() at time zone 'UTC')::date; v_month date;
  s private.nl_settings; v_new integer; v_day_used integer; v_month_used integer; v_confirm_used integer;
begin
  if p_class is null or p_class not in ('confirm', 'report', 'issue') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'class';
  end if;
  if p_logical_key is null or p_logical_key !~ '^[a-z_]{2,12}:[A-Za-z0-9:_-]{1,80}$' then
    raise exception 'invalid_input' using errcode = '22023', detail = 'logical_key';
  end if;
  v_month := date_trunc('month', v_day)::date;
  select * into s from private.nl_settings x where x.id = 1;
  if not found then return false; end if;
  insert into private.nl_mail_reservations (logical_key, class, utc_day, at) values (p_logical_key, p_class, v_day, v_now)
    on conflict (logical_key) do nothing;
  get diagnostics v_new = row_count;
  if v_new = 0 then return true; end if;   -- already reserved: no second charge
  insert into private.nl_mail_budget (period_kind, period, class)
    select a.k, a.p, c.c from (values ('day', v_day), ('month', v_month)) a(k, p), unnest(array['confirm', 'report', 'issue']) c(c)
     order by a.k, a.p, c.c
    on conflict (period_kind, period, class) do nothing;
  perform 1 from private.nl_mail_budget b
   where (b.period_kind = 'day' and b.period = v_day) or (b.period_kind = 'month' and b.period = v_month)
   order by b.period_kind, b.period, b.class for update;
  select coalesce(sum(b.used), 0) into v_day_used from private.nl_mail_budget b where b.period_kind = 'day' and b.period = v_day;
  select coalesce(sum(b.used), 0) into v_month_used from private.nl_mail_budget b where b.period_kind = 'month' and b.period = v_month;
  select coalesce(sum(b.used), 0) into v_confirm_used from private.nl_mail_budget b
   where b.period_kind = 'day' and b.period = v_day and b.class = 'confirm';
  if v_day_used + s.other_senders_day + 1 > s.limit_day
     or v_month_used + s.other_senders_month + 1 > s.limit_month
     or (p_class = 'confirm' and v_confirm_used >= s.confirm_cap_day) then
    delete from private.nl_mail_reservations r where r.logical_key = p_logical_key;
    return false;
  end if;
  update private.nl_mail_budget b set used = b.used + 1
   where b.class = p_class and ((b.period_kind = 'day' and b.period = v_day) or (b.period_kind = 'month' and b.period = v_month));
  return true;
end $$;

-- 9 Provider events (§4.4 apply rules). Applied inside a savepoint (the sub-block); a failure keeps the row with apply_error.
-- Test hook (AC-N1-24): nl.test_apply_raise = on and svix_id = 'test-raise' makes the apply raise.
create or replace function private.nl_apply_event(p_svix_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); e private.nl_provider_events; h bytea; v_id uuid;
begin
  select * into e from private.nl_provider_events x where x.svix_id = p_svix_id for update;
  if not found or e.applied_at is not null then return; end if;
  if coalesce(current_setting('nl.test_apply_raise', true), '') = 'on' and e.svix_id = 'test-raise' then
    raise exception 'nl_test_apply_raise';
  end if;
  if e.type = 'email.complained' then
    foreach h in array e.email_hashes loop perform private.nl_suppress_apply(h, 'complaint'); end loop;
  elsif e.type = 'email.bounced' and e.bounce_kind = 'permanent' then
    foreach h in array e.email_hashes loop perform private.nl_suppress_apply(h, 'bounce'); end loop;
  elsif e.type in ('email.sent', 'email.delivered') and e.send_ref ~ '^ob:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    -- an 'nl:' ref (issue rows) is stored and applied as a no-op here
    v_id := substr(e.send_ref, 4)::uuid;
    update private.nl_outbox o
       set provider_accepted_at = coalesce(o.provider_accepted_at, v_now),
           provider_id = coalesce(o.provider_id, e.provider_id),
           state = case when o.state = 'ambiguous' then 'sent' else o.state end,
           done_at = case when o.state = 'ambiguous' then coalesce(o.done_at, v_now) else o.done_at end,
           error_code = case when o.state = 'ambiguous' then null else o.error_code end
     where o.id = v_id;
  end if;
  update private.nl_provider_events set applied_at = v_now, apply_error = null where svix_id = e.svix_id;
end $$;

create or replace function public.svc_nl_provider_event(p_svix_id text, p_type text, p_bounce_kind text, p_email_hashes bytea[], p_provider_id text, p_send_ref text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); v_new integer;
begin
  if p_svix_id is null or p_svix_id !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'invalid_input' using errcode = '22023', detail = 'svix_id'; end if;
  if p_type is null or p_type not in ('email.sent', 'email.delivered', 'email.bounced', 'email.complained', 'email.delivery_delayed') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'type';
  end if;
  if p_bounce_kind is not null and p_bounce_kind not in ('permanent', 'transient', 'undetermined') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'bounce_kind';
  end if;
  insert into private.nl_provider_events (svix_id, type, bounce_kind, email_hashes, provider_id, send_ref, received_at)
    values (p_svix_id, p_type, p_bounce_kind, coalesce(p_email_hashes, '{}'::bytea[]),
            case when p_provider_id ~ '^[A-Za-z0-9-]{1,64}$' then p_provider_id end,
            case when p_send_ref ~ '^(ob|nl):[0-9a-f-]{36}$' then p_send_ref end, v_now)
    on conflict (svix_id) do nothing;
  get diagnostics v_new = row_count;
  if v_new = 0 then return 'dup'; end if;
  begin
    perform private.nl_apply_event(p_svix_id);
  exception when others then
    update private.nl_provider_events set apply_error = 'apply_failed', apply_attempts = apply_attempts + 1 where svix_id = p_svix_id;
  end;
  return 'new';
end $$;

-- 10 Wake, public reads and the admin stats.
-- Due-work counts. N1 reads only the outbox and returns issues = 0.
create or replace function public.svc_nl_wake_due() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'outbox', (select count(*) from private.nl_outbox o
                where (o.state = 'queued' and o.not_before <= private.nl_now())
                   or (o.state = 'attempting' and o.lease_until < private.nl_now())),
    'issues', 0)
$$;

create or replace function public.public_nl_enroll_open() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.enroll_open from private.nl_settings s where s.id = 1), false)
$$;

create or replace function public.public_nl_next_sends() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('weekly', null::timestamptz, 'monthly', null::timestamptz)
$$;

-- Counts only: never an address, never a key containing "email".
create or replace function public.admin_nl_stats() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_now timestamptz := private.nl_now(); v_day date := (private.nl_now() at time zone 'UTC')::date; v_month date; s private.nl_settings;
begin
  if not private.is_admin() then return '{"ok":false,"code":"forbidden"}'::jsonb; end if;
  v_month := date_trunc('month', v_day)::date;
  select * into s from private.nl_settings x where x.id = 1;
  return jsonb_build_object(
    'ok', true,
    'subscribers', coalesce((select jsonb_object_agg(x.status, x.n)
                               from (select t.status, count(*) as n from private.nl_subscribers t group by t.status) x), '{}'::jsonb),
    'outbox', coalesce((select jsonb_object_agg(x.state, x.n)
                          from (select t.state, count(*) as n from private.nl_outbox t group by t.state) x), '{}'::jsonb),
    'switches', jsonb_build_object('enroll_open', s.enroll_open, 'send_on', s.send_on,
                                   'budget_senders_confirmed', s.budget_senders_confirmed),
    'budget', jsonb_build_object(
      'utc_day', v_day, 'limit_day', s.limit_day, 'limit_month', s.limit_month, 'confirm_cap_day', s.confirm_cap_day,
      'other_senders_day', s.other_senders_day, 'other_senders_month', s.other_senders_month,
      'day_used', coalesce((select jsonb_object_agg(b.class, b.used) from private.nl_mail_budget b
                             where b.period_kind = 'day' and b.period = v_day), '{}'::jsonb),
      'month_used', coalesce((select jsonb_object_agg(b.class, b.used) from private.nl_mail_budget b
                               where b.period_kind = 'month' and b.period = v_month), '{}'::jsonb)),
    'provider_backlog', (select count(*) from private.nl_provider_events p where p.applied_at is null),
    'complaints_30d', (select count(*) from private.nl_suppressions z where z.reason = 'complaint' and z.at > v_now - interval '30 days'),
    'bounces_30d', (select count(*) from private.nl_suppressions z where z.reason = 'bounce' and z.at > v_now - interval '30 days'));
end $$;

-- 11 Staff functions (owner postgres; no grants).
-- Switches: enroll or send true is refused unless budget_senders_confirmed; send true also unless content_note_accepted_at is set.
-- A null argument keeps the current value.
create or replace function private.nl_set_switches(p_enroll boolean, p_send boolean, p_by text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s private.nl_settings;
begin
  if p_by is null or p_by !~ '^[a-z_]{2,20}$' then raise exception 'invalid_input' using errcode = '22023', detail = 'by'; end if;
  select * into s from private.nl_settings x where x.id = 1 for update;
  if not found then return '{"ok":false,"code":"no_settings"}'::jsonb; end if;
  if (p_enroll is true or p_send is true) and not s.budget_senders_confirmed then
    return '{"ok":false,"code":"budget_unconfirmed"}'::jsonb;
  end if;
  if p_send is true and s.content_note_accepted_at is null then
    return '{"ok":false,"code":"content_note"}'::jsonb;
  end if;
  update private.nl_settings x
     set enroll_open = coalesce(p_enroll, x.enroll_open), send_on = coalesce(p_send, x.send_on), updated_at = private.nl_now()
   where x.id = 1 returning * into s;
  return jsonb_build_object('ok', true, 'enroll_open', s.enroll_open, 'send_on', s.send_on);
end $$;

-- Settings: whitelisted keys (every §3.1 setting except id; rehearsal_hashes as an array of 64-hex sha256 strings), strict value
-- types, table checks as the final word; anything invalid changes nothing and returns {"ok":false,"code":"bad_setting"}.
-- The two switches are better changed through nl_set_switches, which carries the confirmation guards.
create or replace function private.nl_set_settings(p jsonb, p_by text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare k text; v jsonb; s private.nl_settings; v_bad jsonb := '{"ok":false,"code":"bad_setting"}'::jsonb;
begin
  if p_by is null or p_by !~ '^[a-z_]{2,20}$' then raise exception 'invalid_input' using errcode = '22023', detail = 'by'; end if;
  if p is null or jsonb_typeof(p) <> 'object' then return v_bad; end if;
  for k, v in select e.key, e.value from jsonb_each(p) e loop
    if k in ('enroll_open', 'send_on') then return v_bad;
    elsif k in ('budget_senders_confirmed', 'trust_xff', 'require_owner_ok', 'commercial_content') then
      if jsonb_typeof(v) <> 'boolean' then return v_bad; end if;
    elsif k in ('limit_day', 'limit_month', 'confirm_cap_day', 'other_senders_day', 'other_senders_month') then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric <> trunc((v #>> '{}')::numeric) then return v_bad; end if;
    elsif k = 'send_rate_per_s' then
      if jsonb_typeof(v) <> 'number' then return v_bad; end if;
    elsif k in ('postal_address', 'content_note_accepted_at', 'wording_version') then
      if jsonb_typeof(v) not in ('string', 'null') then return v_bad; end if;
    elsif k = 'rehearsal_hashes' then
      if jsonb_typeof(v) <> 'array'
         or exists (select 1 from jsonb_array_elements(v) a where jsonb_typeof(a) <> 'string' or (a #>> '{}') !~ '^[0-9a-f]{64}$') then
        return v_bad;
      end if;
    else
      return v_bad;
    end if;
  end loop;
  insert into private.nl_settings (id) values (1) on conflict (id) do nothing;
  begin
    update private.nl_settings x set
      rehearsal_hashes = case when (p -> 'rehearsal_hashes') is not null
                              then coalesce((select array_agg(decode(a.value #>> '{}', 'hex') order by a.ord)
                                               from jsonb_array_elements(p -> 'rehearsal_hashes') with ordinality a(value, ord)),
                                            '{}'::bytea[])
                              else x.rehearsal_hashes end,
      limit_day = case when (p -> 'limit_day') is not null then ((p ->> 'limit_day')::numeric)::int else x.limit_day end,
      limit_month = case when (p -> 'limit_month') is not null then ((p ->> 'limit_month')::numeric)::int else x.limit_month end,
      confirm_cap_day = case when (p -> 'confirm_cap_day') is not null then ((p ->> 'confirm_cap_day')::numeric)::int else x.confirm_cap_day end,
      other_senders_day = case when (p -> 'other_senders_day') is not null then ((p ->> 'other_senders_day')::numeric)::int else x.other_senders_day end,
      other_senders_month = case when (p -> 'other_senders_month') is not null then ((p ->> 'other_senders_month')::numeric)::int else x.other_senders_month end,
      budget_senders_confirmed = case when (p -> 'budget_senders_confirmed') is not null then (p ->> 'budget_senders_confirmed')::boolean else x.budget_senders_confirmed end,
      send_rate_per_s = case when (p -> 'send_rate_per_s') is not null then (p ->> 'send_rate_per_s')::numeric else x.send_rate_per_s end,
      trust_xff = case when (p -> 'trust_xff') is not null then (p ->> 'trust_xff')::boolean else x.trust_xff end,
      require_owner_ok = case when (p -> 'require_owner_ok') is not null then (p ->> 'require_owner_ok')::boolean else x.require_owner_ok end,
      postal_address = case when (p -> 'postal_address') is not null then p ->> 'postal_address' else x.postal_address end,
      commercial_content = case when (p -> 'commercial_content') is not null then (p ->> 'commercial_content')::boolean else x.commercial_content end,
      content_note_accepted_at = case when (p -> 'content_note_accepted_at') is not null
                                      then (p ->> 'content_note_accepted_at')::timestamptz else x.content_note_accepted_at end,
      wording_version = case when (p -> 'wording_version') is not null then p ->> 'wording_version' else x.wording_version end,
      updated_at = private.nl_now()
     where x.id = 1 returning * into s;
  exception when check_violation or not_null_violation or data_exception then
    return v_bad;
  end;
  return jsonb_build_object('ok', true, 'settings', to_jsonb(s) - 'rehearsal_hashes');
end $$;

-- Alert markers, one per channel and never crossing: email sets emailed_at, queue sets queued_at, on exactly the listed keys whose
-- marker for that channel is null. Any other channel raises bad_channel. Returns rows changed.
create or replace function private.nl_alerts_take(p_channel text, p_keys text[]) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  if p_channel is null or p_channel not in ('email', 'queue') then
    raise exception 'bad_channel' using errcode = '22023', detail = 'channel';
  end if;
  if p_channel = 'email' then
    update private.nl_alerts a set emailed_at = private.nl_now() where a.dedupe_key = any (coalesce(p_keys, '{}'::text[])) and a.emailed_at is null;
  else
    update private.nl_alerts a set queued_at = private.nl_now() where a.dedupe_key = any (coalesce(p_keys, '{}'::text[])) and a.queued_at is null;
  end if;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Idempotent Vault writer for the two newsletter secrets (update if present, else create); the URL must pass nl_url_ok.
create or replace function private.set_nl_secret(p_name text, p_value text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_name is null or p_name not in ('nl_function_url', 'nl_cron_secret') or p_value is null or p_value = '' then
    raise exception 'invalid_input' using errcode = '22023', detail = 'nl_secret';
  end if;
  if p_name = 'nl_function_url' and not private.nl_url_ok(p_value) then
    raise exception 'invalid_input' using errcode = '22023', detail = 'nl_function_url';
  end if;
  select id into v_id from vault.secrets where name = p_name;
  if found then perform vault.update_secret(v_id, p_value);
  else perform vault.create_secret(p_value, p_name); end if;
end $$;

-- 12 Retention (§3.6, N1 tables only). Sets nl.retention = on locally so the consent-log delete is allowed, off again at the end.
create or replace function private.nl_retention() returns void
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); d record;
begin
  perform set_config('nl.retention', 'on', true);
  -- pending subscribers whose newest challenge expired more than 24 h ago: lock subscriber first, re-check, then delete
  for d in
    select s.id, s.email_hash from private.nl_subscribers s
     where s.status = 'pending'
       and coalesce((select max(c.expires_at) from private.nl_challenges c where c.email_hash = s.email_hash), s.created_at)
           < v_now - interval '24 hours'
     for update skip locked
  loop
    if exists (select 1 from private.nl_subscribers s where s.id = d.id and s.status = 'pending'
               and coalesce((select max(c.expires_at) from private.nl_challenges c where c.email_hash = s.email_hash), s.created_at)
                   < v_now - interval '24 hours') then
      delete from private.nl_challenges c where c.email_hash = d.email_hash
        and not exists (select 1 from private.nl_subscribers s2 where s2.email_hash = c.email_hash and s2.id <> d.id);
      delete from private.nl_subscribers s where s.id = d.id;
    end if;
  end loop;
  -- challenges: 7 days after they expired (consumed and superseded rows included)
  delete from private.nl_challenges c where c.expires_at < v_now - interval '7 days';
  -- outbox
  update private.nl_outbox o set state = 'expired', done_at = v_now where o.state = 'awaiting_payload' and o.created_at < v_now - interval '10 minutes';
  update private.nl_outbox o set payload_text = null where o.payload_text is not null and o.done_at < v_now - interval '7 days';
  delete from private.nl_outbox o where o.created_at < v_now - interval '30 days';
  delete from private.nl_abuse_counters a where a.hour_start < v_now - interval '30 days';
  delete from private.nl_mail_reservations r where r.at < v_now - interval '40 days';
  delete from private.nl_provider_events e where e.received_at < v_now - interval '90 days';
  delete from private.nl_consent_log l where l.at < v_now - interval '5 years';
  delete from private.nl_alerts a where a.created_at < v_now - interval '90 days';
  perform set_config('nl.retention', 'off', true);
end $$;

-- 13 The cron entry point (§4.5, N1 version: touches only N1 tables). (1) provider-event replay of at most 50 unapplied rows
-- (each in its own savepoint; at most 10 attempts; a row unapplied for over an hour raises provider_backlog:<utc date>);
-- (2) once per Pacific day nl_retention(); (3) return when svc_nl_wake_due() is all zero, else net.http_post to nl_function_url
-- from Vault with the bearer nl_cron_secret, only when the URL is exactly this project's newsletter-send function.
create or replace function private.run_newsletter_send() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := private.nl_now(); v_today date := (private.nl_now() at time zone 'America/Los_Angeles')::date;
  r record; v_wake jsonb; v_url text; v_key text;
begin
  for r in
    select e.svix_id from private.nl_provider_events e where e.applied_at is null and e.apply_attempts < 10
     order by e.received_at, e.svix_id limit 50
  loop
    begin
      perform private.nl_apply_event(r.svix_id);
    exception when others then
      update private.nl_provider_events set apply_error = 'apply_failed', apply_attempts = apply_attempts + 1 where svix_id = r.svix_id;
    end;
  end loop;
  if exists (select 1 from private.nl_provider_events e where e.applied_at is null and e.received_at < v_now - interval '1 hour') then
    perform private.nl_alert('provider_backlog:' || (v_now at time zone 'UTC')::date, 'provider_backlog', '{}'::jsonb);
  end if;
  begin
    insert into private.nl_worker (id) values (1) on conflict (id) do nothing;
    update private.nl_worker w set retention_day = v_today where w.id = 1 and (w.retention_day is null or w.retention_day < v_today);
    if found then perform private.nl_retention(); end if;
  exception when others then
    perform private.nl_alert('retention_failed:' || v_today::text, 'retention_failed', '{}'::jsonb);
    null;   -- the claim of today's run rolls back with the failed retention; the next minute tries again
  end;
  v_wake := public.svc_nl_wake_due();
  if coalesce((v_wake ->> 'outbox')::integer, 0) + coalesce((v_wake ->> 'issues')::integer, 0) = 0 then return; end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'nl_function_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'nl_cron_secret';
  if coalesce(v_url, '') = '' or coalesce(v_key, '') = '' then
    perform private.nl_alert('send_config:' || (v_now at time zone 'UTC')::date::text, 'send_config',
      jsonb_build_object('code', case when coalesce(v_url, '') = '' then 'url_missing' else 'secret_missing' end));
    return;
  end if;
  if not private.nl_url_ok(v_url) then
    perform private.nl_alert('send_config:' || (v_now at time zone 'UTC')::date::text, 'send_config', '{"code":"url_bad"}'::jsonb);
    return;
  end if;
  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_key, 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000);
end $$;

select cron.unschedule(j.jobid) from cron.job j where j.jobname = 'tv-newsletter-send';
select cron.schedule('tv-newsletter-send', '* * * * *', $$select private.run_newsletter_send()$$);

-- 14 Grants: deny everything, then the exact cumulative allowlist (20261201000100_autopilot.sql + the newsletter N1 functions).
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
