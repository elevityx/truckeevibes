-- TruckeeVibes Newsletter N3 issue sending (Spec_Newsletter r4.2 §7, §6.2 issue rows, §3.5 fences on nl_sends, §6.3 complaint
-- alerts, §9; amendments §16.6–§16.15). Idempotent (§0 rule 5): table if not exists, functions create or replace, the canonical
-- grant block at the end. Nothing here sends mail: the newsletter-send Edge Function does, and only while send_on is true (an
-- ordinary issue) or for rehearsal issues to rehearsal subscribers.
-- 1 table nl_sends (1); 2 fences (unsubscribe, suppression, pause, delete) cover nl_sends; 3 worker RPCs (release, prepare, mark)
-- for 'nl:' refs; 4 provider events for 'nl:' refs and complaint alerts; 5 issue RPCs (issue_due, materialize, issue_claim,
-- store_payload, issue_skip, issue_finalize) and wake_due; 6 rehearsal issues; 7 issue retention; 8 admin stats; 9 grants.
-- Global lock order (Amendment N3a-1 #2): settings row -> subscriber row -> send row. Every path that touches more than one of
-- them takes them in that order (prepare, mark, provider events, finalize, the fences), so none of them can deadlock another.
-- Amendment N3a-2: outbox reconciliation also takes the subscriber first; the provider-event replay never lets a later event wait on
-- a lock while it holds an earlier event's rows; a complaint stop, once decided, persists until the owner reopens sending.

-- 1 Table (§7.1): RLS enabled and forced, no grants.
create table if not exists private.nl_sends (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null references private.nl_issues(id) on delete cascade,
  subscriber_id uuid null references private.nl_subscribers(id) on delete set null,
  sub_version int not null,
  state text not null default 'queued' check (state in ('queued','attempting','sent','failed','ambiguous','skipped_cap',
        'skipped_revoked','skipped_late')),
  ord bigint not null,
  not_before timestamptz not null default now(),
  lease_until timestamptz null, worker_token uuid null, payload_text text null, gate_ok_hash bytea null,
  check ((payload_text is null) = (gate_ok_hash is null)),
  provider_accepted_at timestamptz null,
  attempts smallint not null default 0, first_attempt_at timestamptz null, done_at timestamptz null,
  provider_id text null check (provider_id is null or provider_id ~ '^[A-Za-z0-9-]{1,64}$'),
  error_code text null check (error_code is null or error_code ~ '^[a-z0-9_]{1,40}$'),
  unique (issue_id, subscriber_id));
create index if not exists nl_sends_claim_idx on private.nl_sends (issue_id, state, ord);
create index if not exists nl_sends_subscriber_idx on private.nl_sends (subscriber_id);
alter table private.nl_sends enable row level security; alter table private.nl_sends force row level security;

-- 1b Complaint stop persistence (Amendment N3a-2 #2). A stop is pending while a complaints_stop alert exists that is not older than
-- the owner's last reopen; send_reopened_at is stamped whenever send_on turns from false to true (nl_set_switches or any update).
-- Nothing else writes it (nl_set_settings refuses unknown keys).
alter table private.nl_settings add column if not exists send_reopened_at timestamptz null;

create or replace function private.nl_settings_reopen() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.send_on and not old.send_on then new.send_reopened_at := private.nl_now(); end if;
  return new;
end $$;
drop trigger if exists nl_settings_reopen on private.nl_settings;
create trigger nl_settings_reopen before update of send_on on private.nl_settings
  for each row execute function private.nl_settings_reopen();

create or replace function private.nl_stop_pending(p_reopened timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.nl_alerts a
                  where a.kind = 'complaints_stop' and a.created_at >= coalesce(p_reopened, '-infinity'::timestamptz))
$$;

-- Records a stop decision as complaints_stop:<utc date>. A same-day alert from before the owner's last reopen is re-armed (new
-- instant, both channel markers cleared) so the new stop is pending and the owner hears about it again.
create or replace function private.nl_stop_record(p_c bigint, p_s bigint) returns void
language sql security definer set search_path = '' as $$
  insert into private.nl_alerts as a (dedupe_key, kind, detail, created_at)
  values ('complaints_stop:' || (private.nl_now() at time zone 'UTC')::date, 'complaints_stop',
          jsonb_build_object('complaints', p_c, 'sends', p_s), private.nl_now())
  on conflict (dedupe_key) do update
     set created_at = excluded.created_at, detail = excluded.detail, emailed_at = null, queued_at = null
   where a.created_at < coalesce((select x.send_reopened_at from private.nl_settings x where x.id = 1), '-infinity'::timestamptz)
$$;

-- 2 Fences (§3.5). Every payload-erasing statement nulls payload_text and gate_ok_hash together (§7.1 check, r4.1 B1).
create or replace function private.nl_fence_sends(p_sub uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  if p_sub is null then return 0; end if;
  update private.nl_sends x
     set state = 'skipped_revoked', payload_text = null, gate_ok_hash = null, lease_until = null, worker_token = null,
         done_at = coalesce(x.done_at, private.nl_now()), error_code = 'revoked'
   where x.subscriber_id = p_sub and x.state = 'queued';
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- N1 fence plus (N3) the subscriber's queued nl_sends rows; attempting rows are left to svc_nl_prepare's re-check.
create or replace function private.nl_fence(p_sub uuid, p_hash bytea) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer; v_m integer;
begin
  update private.nl_outbox o
     set state = 'skipped_revoked', payload_text = null, lease_until = null, worker_token = null,
         done_at = coalesce(o.done_at, private.nl_now())
   where o.state in ('awaiting_payload', 'queued')
     and ((p_sub is not null and o.subscriber_id = p_sub)
          or (p_hash is not null and o.challenge_id in (select c.id from private.nl_challenges c where c.email_hash = p_hash)));
  get diagnostics v_n = row_count;
  v_m := private.nl_fence_sends(case when p_sub is not null then p_sub
                                     else (select s.id from private.nl_subscribers s where s.email_hash = p_hash) end);
  return v_n + v_m;
end $$;

-- Pause (§3.5, N3): as N1, plus the fence of every queued nl_sends row of this subscriber.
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
  perform private.nl_fence_sends(sub.id);
  return private.nl_view(p_public_id);
end $$;

-- Delete (§3.5, N3): as N1, plus queued nl_sends rows deleted and every other nl_sends row of the subscriber erased (both payload
-- columns null); the FK then sets subscriber_id null on the survivors.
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
  delete from private.nl_sends x where x.subscriber_id = sub.id and x.state = 'queued';
  update private.nl_sends x set payload_text = null, gate_ok_hash = null where x.subscriber_id = sub.id;
  delete from private.nl_challenges c where c.email_hash = sub.email_hash;
  delete from private.nl_subscribers s where s.id = sub.id;
  return '{"ok":true}'::jsonb;
end $$;

-- 3 Worker RPCs for both refs. Clears the lease on this worker's claimed rows that are still queued (outbox and nl_sends).
create or replace function public.svc_nl_release(p_worker uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer; v_m integer;
begin
  if p_worker is null then return 0; end if;
  update private.nl_outbox o set lease_until = null, worker_token = null where o.worker_token = p_worker and o.state = 'queued';
  get diagnostics v_n = row_count;
  update private.nl_sends x set lease_until = null, worker_token = null where x.worker_token = p_worker and x.state = 'queued';
  get diagnostics v_m = row_count;
  return v_n + v_m;
end $$;

-- The N1 outbox body of svc_nl_prepare, unchanged (§6.2 outbox part).
create or replace function private.nl_prepare_outbox(p_ref text, p_worker uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := private.nl_now(); v_id uuid; s private.nl_settings; o private.nl_outbox; sub private.nl_subscribers;
  ch private.nl_challenges; v_has_sub boolean := false; v_revoke boolean := false; v_ch_found boolean;
begin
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
  else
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
  if not public.svc_nl_budget_reserve('confirm', p_ref) then
    update private.nl_outbox set state = 'skipped_cap', done_at = v_now, lease_until = null, worker_token = null where id = o.id;
    return '{"go":false,"code":"cap"}'::jsonb;
  end if;
  update private.nl_outbox set state = 'attempting', attempts = attempts + 1, first_attempt_at = coalesce(first_attempt_at, v_now)
   where id = o.id;
  return '{"go":true}'::jsonb;
end $$;

-- §6.2 issue rows. Lock order: settings for share, nl_issues row exclusive (the §5.1 issue-writer order), subscriber for update,
-- issue row, send row. Codes: lease | late | send_off | revoked | gate | cap.
create or replace function private.nl_prepare_send(p_ref text, p_worker uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := private.nl_now(); v_today date := (private.nl_now() at time zone 'America/Los_Angeles')::date; v_id uuid;
  s private.nl_settings; v_has_s boolean; r private.nl_sends; sub private.nl_subscribers; v_has_sub boolean := false;
  i private.nl_issues; v_pref boolean; v_revoke boolean; v_c bigint; v_s bigint;
begin
  v_id := substr(p_ref, 4)::uuid;
  select * into s from private.nl_settings x where x.id = 1 for share;
  v_has_s := found;
  lock table private.nl_issues in row exclusive mode;
  select * into r from private.nl_sends x where x.id = v_id;
  if not found then return '{"go":false,"code":"lease"}'::jsonb; end if;
  if r.subscriber_id is not null then
    select * into sub from private.nl_subscribers x where x.id = r.subscriber_id for update;
    v_has_sub := found;
  end if;
  select * into i from private.nl_issues x where x.id = r.issue_id for no key update;
  select * into r from private.nl_sends x where x.id = v_id for update;
  if not found then return '{"go":false,"code":"lease"}'::jsonb; end if;
  if r.worker_token is distinct from p_worker or r.lease_until is null or r.lease_until <= v_now
     or r.state not in ('queued', 'attempting') then
    return '{"go":false,"code":"lease"}'::jsonb;
  end if;
  -- retry window and the issue's effective cutoff
  if (r.first_attempt_at is not null and v_now >= r.first_attempt_at + interval '23 hours')
     or v_now >= private.nl_issue_effective_cutoff(i) then
    update private.nl_sends set state = 'skipped_late', done_at = v_now, error_code = 'late', lease_until = null, worker_token = null
     where id = r.id;
    return '{"go":false,"code":"late"}'::jsonb;
  end if;
  -- settings unreadable: nothing can be budgeted
  if not v_has_s then
    update private.nl_sends set state = 'skipped_cap', done_at = v_now, error_code = 'cap', lease_until = null, worker_token = null
     where id = r.id;
    return '{"go":false,"code":"cap"}'::jsonb;
  end if;
  -- send switch (re-read here on every attempt): an ordinary row waits queued and becomes skipped_late at the cutoff
  if not s.send_on and not i.rehearsal then return '{"go":false,"code":"send_off"}'::jsonb; end if;
  -- §6.3 complaint stop, read at every ordinary authorization (Amendment N3a-1 #3): a crossing of 300 sends between complaint
  -- events cannot slip through. The decision is recorded now (complaints_stop alert) and the row waits queued like send_off;
  -- send_on := false is applied by nl_complaint_check at finalize and on complaint events, or by run_newsletter_send on its next
  -- tick, all of which take the settings row first (this transaction holds it only for share, so it never upgrades it). A stop
  -- already decided is honored whatever the rate is now, until the owner reopens (Amendment N3a-2 #2).
  if not i.rehearsal then
    if private.nl_stop_pending(s.send_reopened_at) then return '{"go":false,"code":"send_off"}'::jsonb; end if;
    select count(*) into v_c from private.nl_provider_events e
     where e.type = 'email.complained' and e.received_at > v_now - interval '30 days';
    if v_c > 0 then
      select count(*) into v_s from private.nl_sends x where x.state = 'sent' and x.done_at > v_now - interval '30 days';
      if v_s >= 300 and v_c * 1000 >= 3 * v_s then
        perform private.nl_stop_record(v_c, v_s);
        return '{"go":false,"code":"send_off"}'::jsonb;
      end if;
    end if;
  end if;
  if v_has_sub then
    select coalesce(case when i.kind = 'weekly' then p.weekly else p.monthly end, true) into v_pref
      from private.nl_prefs p where p.subscriber_id = sub.id;
    v_pref := coalesce(v_pref, true);
  end if;
  v_revoke := not v_has_sub or i.status <> 'sending' or sub.status <> 'active' or sub.token_version is distinct from r.sub_version
              or not v_pref or (sub.paused_until is not null and sub.paused_until >= v_today)
              or exists (select 1 from private.nl_suppressions x where x.email_hash = sub.email_hash)
              -- a rehearsal send needs the current allowlist, not only the stored flag (Amendment N3a-1 #1)
              or (i.rehearsal and not (sub.rehearsal and sub.email_hash = any (coalesce(s.rehearsal_hashes, '{}'::bytea[]))));
  if v_revoke then
    update private.nl_sends set state = 'skipped_revoked', payload_text = null, gate_ok_hash = null, done_at = v_now,
           error_code = 'revoked', lease_until = null, worker_token = null
     where id = r.id;
    return '{"go":false,"code":"revoked"}'::jsonb;
  end if;
  -- nothing stored yet: the worker stores before it prepares; refuse without a change
  if r.payload_text is null then return '{"go":false,"code":"lease"}'::jsonb; end if;
  if extensions.digest(convert_to(r.payload_text, 'UTF8'), 'sha256') is distinct from r.gate_ok_hash then
    update private.nl_sends set state = 'skipped_revoked', payload_text = null, gate_ok_hash = null, done_at = v_now,
           error_code = 'gate_hash', lease_until = null, worker_token = null
     where id = r.id;
    perform private.nl_alert('gate_hash:' || lower(i.code), 'gate_hash', jsonb_build_object('code', i.code));
    return '{"go":false,"code":"gate"}'::jsonb;
  end if;
  if not public.svc_nl_budget_reserve('issue', p_ref) then
    update private.nl_sends set state = 'skipped_cap', done_at = v_now, error_code = 'cap', lease_until = null, worker_token = null
     where id = r.id;
    return '{"go":false,"code":"cap"}'::jsonb;
  end if;
  update private.nl_sends set state = 'attempting', attempts = attempts + 1, first_attempt_at = coalesce(first_attempt_at, v_now)
   where id = r.id;
  update private.nl_issues set first_attempt_at = coalesce(first_attempt_at, v_now) where id = i.id;
  return '{"go":true}'::jsonb;
end $$;

-- The single linearization point (§6.2): 'ob:<id>' -> nl_outbox, 'nl:<id>' -> nl_sends.
create or replace function public.svc_nl_prepare(p_ref text, p_worker uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_ref is null or p_worker is null
     or p_ref !~ '^(ob|nl):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return '{"go":false,"code":"lease"}'::jsonb;
  end if;
  if left(p_ref, 3) = 'ob:' then return private.nl_prepare_outbox(p_ref, p_worker); end if;
  return private.nl_prepare_send(p_ref, p_worker);
end $$;

-- Lease holder only (else no-op), both refs. An issue row marked sent stamps the subscriber's last_delivered_at. Issue rows take
-- the subscriber row before the send row (the global order; delete takes the same two in the same order).
create or replace function public.svc_nl_mark(p_ref text, p_worker uuid, p_result text, p_provider_id text, p_error text, p_retry_after_s integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := private.nl_now(); v_id uuid; o private.nl_outbox; r private.nl_sends; v_sub uuid;
  v_pid text := case when p_provider_id ~ '^[A-Za-z0-9-]{1,64}$' then p_provider_id end;
  v_err text := case when p_error ~ '^[a-z0-9_]{1,40}$' then p_error end;
  v_wait interval := make_interval(secs => greatest(0, least(coalesce(p_retry_after_s, 2), 60)));
begin
  if p_result is null or p_result not in ('sent', 'failed', 'ambiguous', 'rate_limited') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'result';
  end if;
  if p_ref is null or p_worker is null
     or p_ref !~ '^(ob|nl):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return;
  end if;
  v_id := substr(p_ref, 4)::uuid;
  if left(p_ref, 3) = 'ob:' then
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
      update private.nl_outbox set state = 'queued', not_before = v_now + v_wait, lease_until = null, worker_token = null where id = o.id;
    end if;
    return;
  end if;
  select x.subscriber_id into v_sub from private.nl_sends x where x.id = v_id;
  if not found then return; end if;
  if v_sub is not null then
    perform 1 from private.nl_subscribers x where x.id = v_sub for update;   -- gone after a committed delete: nothing to lock
  end if;
  select * into r from private.nl_sends x where x.id = v_id for update;
  if not found or r.worker_token is distinct from p_worker or r.state <> 'attempting' then return; end if;
  if p_result = 'sent' or (p_result = 'ambiguous' and r.provider_accepted_at is not null) then
    update private.nl_sends set state = 'sent', done_at = v_now, provider_id = coalesce(v_pid, provider_id), error_code = null,
           lease_until = null, worker_token = null where id = r.id;
    if r.subscriber_id is not null and r.subscriber_id = v_sub then
      update private.nl_subscribers set last_delivered_at = v_now where id = r.subscriber_id;
    end if;
  elsif p_result = 'failed' then
    update private.nl_sends set state = 'failed', done_at = v_now, error_code = coalesce(v_err, 'failed'),
           lease_until = null, worker_token = null where id = r.id;
  elsif p_result = 'ambiguous' then
    update private.nl_sends set state = 'ambiguous', done_at = v_now, error_code = coalesce(v_err, 'ambiguous'),
           lease_until = null, worker_token = null where id = r.id;
  else
    update private.nl_sends set state = 'queued', not_before = v_now + v_wait, lease_until = null, worker_token = null where id = r.id;
  end if;
end $$;

-- 4 Complaint rate (§6.3): complaints received in 30 days ÷ issue rows sent in 30 days, only with ≥ 300 sends.
-- ≥ 0.3% -> complaints_stop:<utc date> and send_on := false (the owner turns it back on); else ≥ 0.1% -> complaints_warn:<iso week>.
-- Counts are read at the moment of the call. Callers that also hold subscriber or send rows (provider events, finalize) take the
-- settings row first; svc_nl_prepare records a stop it sees between these checks (Amendment N3a-1 #2, #3). A stop already decided
-- (pending, Amendment N3a-2 #2) is applied as is: a later, lower rate never clears or overrides it.
create or replace function private.nl_complaint_check() returns void
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); v_c bigint; v_s bigint;
begin
  if private.nl_stop_pending((select x.send_reopened_at from private.nl_settings x where x.id = 1)) then
    update private.nl_settings set send_on = false, updated_at = v_now where id = 1 and send_on;
    return;
  end if;
  select count(*) into v_c from private.nl_provider_events e where e.type = 'email.complained' and e.received_at > v_now - interval '30 days';
  select count(*) into v_s from private.nl_sends x where x.state = 'sent' and x.done_at > v_now - interval '30 days';
  if v_s < 300 or v_c = 0 then return; end if;
  if v_c * 1000 >= 3 * v_s then
    perform private.nl_stop_record(v_c, v_s);
    update private.nl_settings set send_on = false, updated_at = v_now where id = 1 and send_on;
  elsif v_c * 1000 >= v_s then
    perform private.nl_alert('complaints_warn:' || to_char(v_now at time zone 'UTC', 'IYYY') || '-w' || to_char(v_now at time zone 'UTC', 'IW'),
      'complaints_warn', jsonb_build_object('complaints', v_c, 'sends', v_s));
  end if;
end $$;

-- Provider events (§4.4) for both refs: email.sent/delivered stamp provider_accepted_at and turn ambiguous into sent; a complaint
-- suppresses and re-checks the complaint rate. Lock order (Amendment N3a-1 #2): the settings row first (a complaint may turn
-- send_on off; the replay loop applies many events in one transaction), then subscribers, then outbox and send rows.
create or replace function private.nl_apply_event(p_svix_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); e private.nl_provider_events; h bytea; v_id uuid; v_sub uuid; v_cur uuid;
begin
  perform 1 from private.nl_settings x where x.id = 1 for no key update;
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
    v_id := substr(e.send_ref, 4)::uuid;
    -- subscriber before the outbox row (Amendment N3a-2 #1): the row's subscriber, or for a challenge row the subscriber of the
    -- challenge's address (delete removes both kinds of row while holding that subscriber)
    select coalesce(o.subscriber_id, (select s.id from private.nl_subscribers s join private.nl_challenges c on c.email_hash = s.email_hash
                                        where c.id = o.challenge_id))
      into v_sub from private.nl_outbox o where o.id = v_id;
    if v_sub is not null then
      perform 1 from private.nl_subscribers x where x.id = v_sub for update;
    end if;
    update private.nl_outbox o
       set provider_accepted_at = coalesce(o.provider_accepted_at, v_now),
           provider_id = coalesce(o.provider_id, e.provider_id),
           state = case when o.state = 'ambiguous' then 'sent' else o.state end,
           done_at = case when o.state = 'ambiguous' then coalesce(o.done_at, v_now) else o.done_at end,
           error_code = case when o.state = 'ambiguous' then null else o.error_code end
     where o.id = v_id;
  elsif e.type in ('email.sent', 'email.delivered') and e.send_ref ~ '^nl:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_id := substr(e.send_ref, 4)::uuid;
    select x.subscriber_id into v_sub from private.nl_sends x where x.id = v_id;
    if v_sub is not null then
      perform 1 from private.nl_subscribers x where x.id = v_sub for update;   -- subscriber before the send row
    end if;
    update private.nl_sends x
       set provider_accepted_at = coalesce(x.provider_accepted_at, v_now),
           provider_id = coalesce(x.provider_id, e.provider_id),
           state = case when x.state = 'ambiguous' then 'sent' else x.state end,
           done_at = case when x.state = 'ambiguous' then coalesce(x.done_at, v_now) else x.done_at end,
           error_code = case when x.state = 'ambiguous' then null else x.error_code end
     where x.id = v_id and x.state = 'ambiguous'
     returning x.subscriber_id into v_cur;
    if found then
      if v_cur is not null and v_cur = v_sub then
        update private.nl_subscribers set last_delivered_at = v_now where id = v_cur;
      end if;
    else
      update private.nl_sends x set provider_accepted_at = coalesce(x.provider_accepted_at, v_now),
             provider_id = coalesce(x.provider_id, e.provider_id)
       where x.id = v_id;
    end if;
  end if;
  update private.nl_provider_events set applied_at = v_now, apply_error = null where svix_id = e.svix_id;
  if e.type = 'email.complained' then perform private.nl_complaint_check(); end if;
end $$;

-- 5 Issue RPCs (§7.2). The sender's worklist with the frozen view: locked issues in their send window (send_on or rehearsal) and
-- every issue in sending (past_cutoff tells the worker to finalize). Read-only.
create or replace function public.svc_nl_issue_due()
returns table(issue_id uuid, code text, status text, rehearsal boolean, past_cutoff boolean, view jsonb)
language sql stable security definer set search_path = '' as $$
  select i.id, i.code, i.status, i.rehearsal, private.nl_now() >= private.nl_issue_effective_cutoff(i),
         case when i.status = 'sending' then (select ss.view from private.nl_sent_snapshots ss where ss.issue_id = i.id) end
    from private.nl_issues i
   where (i.status = 'locked'
          and private.nl_issue_effective_send(i) <= private.nl_now() and private.nl_now() < private.nl_issue_effective_cutoff(i)
          and (i.rehearsal or coalesce((select s.send_on from private.nl_settings s where s.id = 1), false)))
      or i.status = 'sending'
   order by private.nl_issue_effective_send(i), i.code
$$;

create or replace function public.svc_nl_wake_due() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'outbox', (select count(*) from private.nl_outbox o
                where (o.state = 'queued' and o.not_before <= private.nl_now())
                   or (o.state = 'attempting' and o.lease_until < private.nl_now())),
    'issues', (select count(*) from public.svc_nl_issue_due()))
$$;

-- Subject title cut (§6.4): at most 40 characters at a word boundary, an ellipsis when cut (the ellipsis counts).
create or replace function private.nl_subject_title(t text) returns text
language sql immutable security definer set search_path = '' as $$
  select case
    when char_length(t) <= 40 then t
    when substr(t, 40, 1) = ' ' then rtrim(left(t, 39), ' ,;:-') || '…'
    when position(' ' in left(t, 39)) > 0 then rtrim(regexp_replace(left(t, 39), '\s+\S*$', ''), ' ,;:-') || '…'
    else left(t, 39) || '…' end
$$;

-- §6.4 subject: "This week:" / "<Month> picks:" + the titles of the first three picks by rank, joined by ", "; over 110 characters
-- drops the third, then the second; a promo word anywhere -> the prefix plus "our picks".
create or replace function private.nl_issue_subject(p_kind text, p_period_start date, p_titles text[]) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v_prefix text; v_s text; n int;
begin
  v_prefix := case when p_kind = 'weekly' then 'This week:' else to_char(p_period_start, 'FMMonth') || ' picks:' end;
  n := least(3, coalesce(cardinality(p_titles), 0));
  loop
    v_s := v_prefix || ' ' || (select string_agg(private.nl_subject_title(t), ', ' order by o) from unnest(p_titles[1:n]) with ordinality u(t, o));
    exit when char_length(v_s) <= 110 or n <= 1;
    n := n - 1;
  end loop;
  if n = 0 or v_s is null or v_s ~* '\m(sale|discount|promo ?code|sponsored|buy now|deals?|coupon)\M' or v_s ~* '% off' then
    v_s := v_prefix || ' our picks';
  end if;
  return v_s;
end $$;

-- Materialization (§7.2, §7.4): locked, inside the effective send window, send_on or rehearsal. Builds the frozen render view from
-- the lock snapshot re-checked now (no later event edit changes it), then the audience in one statement. p_site is the sender's
-- configured site origin (SITE_URL, the origin of every other link in the mail): a pick without an organizer or ticket URL links
-- to <p_site>/?e=<slug> (Amendment N3a-1 #4). A malformed origin is refused before anything changes. Every site link (site-class
-- picks and the see-all cta_url) carries utm_source=newsletter&utm_medium=email&utm_campaign=<issue code without any -R<n>
-- rehearsal suffix>, frozen here so the payload hash and the content gate cover it; organizer/ticket links get none (N3a-3).
drop function if exists public.svc_nl_materialize(uuid);
create or replace function public.svc_nl_materialize(p_issue uuid, p_site text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := private.nl_now(); v_today date := (private.nl_now() at time zone 'America/Los_Angeles')::date;
  i private.nl_issues; s private.nl_settings; snap private.nl_lock_snapshots; p jsonb; e public.events; sv public.events;
  v_picks jsonb := '[]'::jsonb; v_removed jsonb := '[]'::jsonb; v_listed uuid[] := '{}'; v_snap_ids uuid[]; v_hops int;
  v_view jsonb; v_n int; v_titles text[]; v_cc text; v_none jsonb := '{"rows":0,"view":null}'::jsonb; v_reason text; v_utm text;
begin
  -- host: DNS labels ending in a letter-led label, or a dotted-quad IPv4; port 0-65535 (what new URL() accepts; Amendment N3a-2 #3)
  if p_site is null or p_site !~ '^https?://[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?$'
     or (substring(p_site from '^https?://([^:/]+)') !~ '^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$'
         and substring(p_site from '^https?://([^:/]+)')
             !~ '^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])$')
     or coalesce(substring(p_site from '^https?://[^:/]+:([0-9]{1,5})$')::int, 0) > 65535 then
    raise exception 'invalid_input' using errcode = '22023', detail = 'site';
  end if;
  if p_issue is null then return v_none; end if;
  lock table private.nl_issues in row exclusive mode;
  select * into i from private.nl_issues x where x.id = p_issue for update;
  if not found then return v_none; end if;
  select * into s from private.nl_settings x where x.id = 1;
  if i.status <> 'locked' or v_now < private.nl_issue_effective_send(i) or v_now >= private.nl_issue_effective_cutoff(i)
     or not (i.rehearsal or coalesce(s.send_on, false)) then
    return v_none;
  end if;
  select * into snap from private.nl_lock_snapshots x where x.issue_id = i.id;
  if not found then
    update private.nl_issues set status = 'skipped', skip_reason = 'thin', materialized_at = v_now where id = i.id;
    return v_none;
  end if;
  v_utm := 'utm_source=newsletter&utm_medium=email&utm_campaign=' || regexp_replace(i.code, '-R[0-9]+$', '');
  select coalesce(array_agg((x.value ->> 'event_id')::uuid), '{}') into v_snap_ids from jsonb_array_elements(snap.picks) x;
  for p in select x.value from jsonb_array_elements(snap.picks) x order by x.value ->> 'letter' loop
    select * into e from public.events ev where ev.id = (p ->> 'event_id')::uuid;
    v_reason := null;
    if not found then
      v_reason := 'hidden';
    elsif e.merged_into is not null then
      sv := e; v_hops := 0;
      while sv.merged_into is not null and v_hops < 10 loop
        select * into sv from public.events ev where ev.id = sv.merged_into;
        exit when not found;
        v_hops := v_hops + 1;
      end loop;
      if sv.merged_into is null and sv.status = 'published' and not (sv.id = any (v_listed)) and not (sv.id = any (v_snap_ids)) then
        e := sv;
      else
        v_reason := 'merged_dup';
      end if;
    elsif e.status <> 'published' then
      v_reason := e.status::text;
    end if;
    if v_reason is not null then
      v_removed := v_removed || jsonb_build_array(jsonb_build_object('event_id', p ->> 'event_id', 'reason', v_reason));
      continue;
    end if;
    v_listed := v_listed || e.id;
    select coalesce(pk.content_class, 'editorial') into v_cc from private.nl_picks pk
     where pk.issue_id = i.id and pk.event_id = (p ->> 'event_id')::uuid;
    v_picks := v_picks || jsonb_build_array(jsonb_build_object(
      'event_id', e.id, 'letter', p ->> 'letter', 'rank', (p ->> 'rank')::int, 'line', p ->> 'line',
      'headline', coalesce((p ->> 'headline')::boolean, false),
      'title', e.title, 'slug', e.slug,
      'starts_at', to_char(e.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'start_day', to_char(e.start_day, 'YYYY-MM-DD'), 'all_day', e.all_day, 'time_known', e.time_known,
      'venue_name', (select v.name from public.venues v where v.id = e.venue_id),
      'area_label', (select a.label from public.areas a where a.slug = e.area),
      'url', coalesce(e.organizer_url, e.ticket_url, p_site || '/?e=' || e.slug || '&' || v_utm),
      'url_class', case when e.organizer_url is not null then 'organizer' when e.ticket_url is not null then 'ticket' else 'site' end,
      'content_class', coalesce(v_cc, 'editorial')));
  end loop;
  select coalesce(array_agg(x.value ->> 'title' order by (x.value ->> 'rank')::int, x.value ->> 'letter'), '{}') into v_titles
    from jsonb_array_elements(v_picks) x;
  v_view := jsonb_build_object(
    'code', i.code, 'kind', i.kind, 'period_start', to_char(i.period_start, 'YYYY-MM-DD'), 'period_end', to_char(i.period_end, 'YYYY-MM-DD'),
    'intro', i.intro, 'subject', private.nl_issue_subject(i.kind, i.period_start, v_titles),
    'month_label', case when i.kind = 'monthly' then to_char(i.period_start, 'FMMonth YYYY') end,
    'postal', s.postal_address, 'commercial', coalesce(s.commercial_content, false), 'cta_url', p_site || '/?' || v_utm,
    'picks', v_picks);
  insert into private.nl_sent_snapshots (issue_id, view, removed, materialized_at)
    values (i.id, v_view, v_removed, v_now)
    on conflict (issue_id) do update set view = excluded.view, removed = excluded.removed, materialized_at = excluded.materialized_at,
                                         finalized_at = null;
  if jsonb_array_length(v_picks) < 3 then
    update private.nl_issues set status = 'skipped', skip_reason = 'thin', materialized_at = v_now where id = i.id;
    return v_none;
  end if;
  insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, not_before)
  select i.id, sub.id, sub.token_version, 'queued',
         row_number() over (order by sub.last_delivered_at nulls first, sub.created_at, sub.id), v_now
    from private.nl_subscribers sub left join private.nl_prefs pr on pr.subscriber_id = sub.id
   where sub.status = 'active'
     and coalesce(case when i.kind = 'weekly' then pr.weekly else pr.monthly end, true)
     and not exists (select 1 from private.nl_suppressions z where z.email_hash = sub.email_hash)
     and (sub.paused_until is null or sub.paused_until < v_today)
     and (not i.rehearsal or (sub.rehearsal and sub.email_hash = any (coalesce(s.rehearsal_hashes, '{}'::bytea[]))))
  on conflict (issue_id, subscriber_id) do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    update private.nl_issues set status = 'skipped', skip_reason = 'no_audience', materialized_at = v_now where id = i.id;
    return v_none;
  end if;
  update private.nl_issues set status = 'sending', materialized_at = v_now where id = i.id;
  return jsonb_build_object('rows', v_n, 'view', v_view);
end $$;

-- queued with not_before <= now (and not under another worker's live lease), or attempting with an expired lease; order by ord,
-- id; skip locked; lease 90 s. Rows whose
-- subscriber was deleted are never returned: queued ones are revoked, an expired attempting one becomes ambiguous (never resent).
create or replace function public.svc_nl_issue_claim(p_issue uuid, p_worker uuid, p_limit integer)
returns table(id uuid, public_id uuid, version integer, masked text, email text, payload_text text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v_now timestamptz := private.nl_now(); v_id uuid; v_limit integer := greatest(1, least(coalesce(p_limit, 1), 500));
begin
  if p_worker is null or p_issue is null then return; end if;
  if not exists (select 1 from private.nl_issues x where x.id = p_issue and x.status = 'sending') then return; end if;
  update private.nl_sends x set state = 'skipped_revoked', payload_text = null, gate_ok_hash = null, done_at = coalesce(x.done_at, v_now),
         error_code = 'revoked', lease_until = null, worker_token = null
   where x.issue_id = p_issue and x.subscriber_id is null and x.state = 'queued';
  update private.nl_sends x set state = 'ambiguous', payload_text = null, gate_ok_hash = null, done_at = coalesce(x.done_at, v_now),
         error_code = 'orphaned', lease_until = null, worker_token = null
   where x.issue_id = p_issue and x.subscriber_id is null and x.state = 'attempting' and x.lease_until < v_now;
  for v_id in
    select x.id from private.nl_sends x
     where x.issue_id = p_issue and x.subscriber_id is not null
       and ((x.state = 'queued' and x.not_before <= v_now
             and (x.worker_token is null or x.worker_token = p_worker or x.lease_until is null or x.lease_until < v_now))
            or (x.state = 'attempting' and x.lease_until < v_now))
     order by x.ord, x.id limit v_limit for update skip locked
  loop
    update private.nl_sends x set worker_token = p_worker, lease_until = v_now + interval '90 seconds' where x.id = v_id;
    return query
      select x.id, sub.public_id, x.sub_version, private.nl_mask(sub.email), sub.email, x.payload_text
        from private.nl_sends x join private.nl_subscribers sub on sub.id = x.subscriber_id where x.id = v_id;
  end loop;
end $$;

-- Lease holder only, payload not yet stored (immutable once stored); the text must parse as a JSON object and its UTF-8 sha256
-- must equal p_gate_hash. Else false and nothing stored.
create or replace function public.svc_nl_store_payload(p_ref text, p_worker uuid, p_payload_text text, p_gate_hash bytea) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); r private.nl_sends; j jsonb;
begin
  if p_ref is null or p_worker is null or p_payload_text is null or p_gate_hash is null
     or p_ref !~ '^nl:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  select * into r from private.nl_sends x where x.id = substr(p_ref, 4)::uuid for update;
  if not found or r.worker_token is distinct from p_worker or r.lease_until is null or r.lease_until <= v_now
     or r.state not in ('queued', 'attempting') or r.payload_text is not null then
    return false;
  end if;
  begin
    j := p_payload_text::jsonb;
    if jsonb_typeof(j) <> 'object' then return false; end if;
  exception when others then
    return false;
  end;
  if extensions.digest(convert_to(p_payload_text, 'UTF8'), 'sha256') <> p_gate_hash then return false; end if;
  update private.nl_sends set payload_text = p_payload_text, gate_ok_hash = p_gate_hash where id = r.id;
  return true;
end $$;

-- Content gate refusal (§7.3): every queued row -> skipped_revoked; the issue -> skipped content_gate if no row was ever attempted.
create or replace function public.svc_nl_issue_skip(p_issue uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); i private.nl_issues;
begin
  if p_reason is null or p_reason <> 'content_gate' then raise exception 'invalid_input' using errcode = '22023', detail = 'reason'; end if;
  if p_issue is null then return; end if;
  lock table private.nl_issues in row exclusive mode;
  select * into i from private.nl_issues x where x.id = p_issue for update;
  if not found or i.status <> 'sending' then return; end if;
  update private.nl_sends x set state = 'skipped_revoked', payload_text = null, gate_ok_hash = null, done_at = v_now,
         error_code = 'content_gate', lease_until = null, worker_token = null
   where x.issue_id = i.id and x.state = 'queued';
  if not exists (select 1 from private.nl_sends x where x.issue_id = i.id and (x.attempts > 0 or x.first_attempt_at is not null)) then
    update private.nl_issues set status = 'skipped', skip_reason = 'content_gate' where id = i.id;
  end if;
end $$;

-- Completion (§7.2): before the cutoff only when nothing is queued or attempting; at or after it, queued and lease-expired attempting
-- rows -> skipped_late and live leases are waited out. sent + ambiguous ≥ 1 -> sent, else skipped none_delivered. The complaint
-- rate is checked on every call of a sending issue, pending or not, with the count at that moment (Amendment N3a-1 #3); the
-- settings row is taken first (global lock order).
create or replace function public.svc_nl_issue_finalize(p_issue uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); i private.nl_issues; v_counts jsonb; v_ok bigint; v_status text;
begin
  if p_issue is null then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  perform 1 from private.nl_settings x where x.id = 1 for no key update;
  lock table private.nl_issues in row exclusive mode;
  select * into i from private.nl_issues x where x.id = p_issue for update;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  if i.status <> 'sending' then return '{"ok":false,"code":"not_sending"}'::jsonb; end if;
  perform private.nl_complaint_check();
  if v_now >= private.nl_issue_effective_cutoff(i) then
    update private.nl_sends x set state = 'skipped_late', done_at = v_now, error_code = 'late', lease_until = null, worker_token = null
     where x.issue_id = i.id and (x.state = 'queued' or (x.state = 'attempting' and (x.lease_until is null or x.lease_until < v_now)));
  end if;
  if exists (select 1 from private.nl_sends x where x.issue_id = i.id and x.state in ('queued', 'attempting')) then
    return '{"ok":false,"code":"pending"}'::jsonb;
  end if;
  select coalesce(jsonb_object_agg(z.state, z.n), '{}'::jsonb) into v_counts
    from (select x.state, count(*) as n from private.nl_sends x where x.issue_id = i.id group by x.state) z;
  select count(*) into v_ok from private.nl_sends x where x.issue_id = i.id and x.state in ('sent', 'ambiguous');
  v_status := case when v_ok >= 1 then 'sent' else 'skipped' end;
  update private.nl_issues
     set status = v_status, skip_reason = case when v_ok >= 1 then null else 'none_delivered' end,
         counts = coalesce(counts, '{}'::jsonb) || v_counts
   where id = i.id;
  update private.nl_sent_snapshots set finalized_at = v_now where issue_id = i.id;
  if not i.rehearsal then
    perform private.nl_alert('issue_done:' || lower(i.code), 'issue_done', v_counts);
  end if;
  return jsonb_build_object('ok', true, 'status', v_status, 'counts', v_counts);
end $$;

-- 6 Rehearsal issues (§7.6): a copy of the latest locked ordinary issue of the kind, born locked/primary with every instant set.
create or replace function private.nl_make_rehearsal(p_kind text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now(); src private.nl_issues; snap private.nl_lock_snapshots; n int; v_code text; v_id uuid;
begin
  if p_kind is null or p_kind not in ('weekly', 'monthly') then return '{"ok":false,"code":"bad_kind"}'::jsonb; end if;
  lock table private.nl_issues in row exclusive mode;
  select i.* into src from private.nl_issues i join private.nl_lock_snapshots ls on ls.issue_id = i.id
   where i.kind = p_kind and not i.rehearsal and i.locked_at is not null and i.locked_at <= v_now
   order by i.locked_at desc, i.code desc limit 1;
  if not found then return '{"ok":false,"code":"no_source"}'::jsonb; end if;
  select * into snap from private.nl_lock_snapshots x where x.issue_id = src.id;
  select 1 + count(*) into n from private.nl_issues x where left(x.code, char_length(src.code) + 2) = src.code || '-R';
  if n > 99 then return '{"ok":false,"code":"too_many"}'::jsonb; end if;
  v_code := src.code || '-R' || n;
  insert into private.nl_issues (kind, code, rehearsal, period_start, period_end, draft_at, stage, lock_at, send_at, cutoff_at,
      fb_lock_at, fb_send_at, fb_cutoff_at, status, revision, locked_at, intro, fresh_ratio)
    values (src.kind, v_code, true, src.period_start, src.period_end, v_now, 'primary', v_now, v_now + interval '2 minutes',
      v_now + interval '2 hours', v_now, v_now + interval '2 minutes', v_now + interval '2 hours', 'locked', snap.revision, v_now,
      src.intro, src.fresh_ratio)
    returning id into v_id;
  insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, headline, score, reason)
    select v_id, p.event_id, p.letter, p.rank, p.line, p.chosen_by, p.content_class, p.line_by, p.headline, p.score, p.reason
      from private.nl_picks p where p.issue_id = src.id;
  insert into private.nl_lock_snapshots (issue_id, revision, picks, locked_at) values (v_id, snap.revision, snap.picks, v_now);
  insert into private.nl_pick_journal (issue_id, revision, op, by, at) values (v_id, snap.revision, 'rehearsal_copy', 'owner', v_now);
  return jsonb_build_object('ok', true, 'code', v_code, 'send_at', v_now + interval '2 minutes');
end $$;

-- 7 Issue retention (§7.2, replaced in N3): nl_sends payloads (both columns) nulled 7 days after done_at, or 7 days after the
-- issue's effective cutoff for rows never finished; rows deleted 90 days after the issue's send. Journal and snapshots kept.
create or replace function private.nl_retention_issues() returns void
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.nl_now();
begin
  perform set_config('nl.retention', 'on', true);
  update private.nl_sends x set payload_text = null, gate_ok_hash = null
    from private.nl_issues i
   where i.id = x.issue_id and x.payload_text is not null
     and coalesce(x.done_at, private.nl_issue_effective_cutoff(i)) < v_now - interval '7 days';
  delete from private.nl_sends x using private.nl_issues i
   where i.id = x.issue_id and private.nl_issue_effective_send(i) < v_now - interval '90 days';
  perform set_config('nl.retention', 'off', true);
end $$;

-- 8 Admin stats (N1 + issue send counts). Counts only: never an address.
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
    'sends', coalesce((select jsonb_object_agg(x.state, x.n)
                         from (select t.state, count(*) as n from private.nl_sends t group by t.state) x), '{}'::jsonb),
    'issue_sends_30d', (select count(*) from private.nl_sends t where t.state = 'sent' and t.done_at > v_now - interval '30 days'),
    'complaint_events_30d', (select count(*) from private.nl_provider_events e
                              where e.type = 'email.complained' and e.received_at > v_now - interval '30 days'),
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

-- 8b The cron entry point (§4.5), replacing the N1 version (Amendment N3a-2 #1, #2). Same steps as N1, plus:
-- (0) a pending complaint stop is applied (send_on := false; settings row first), so it never waits for a finalize or a complaint;
-- (1) replay: each event in its own savepoint, as before. A savepoint's row locks stay held until the transaction ends, so after
-- the first event the loop waits at most lock_timeout = 50 ms for a lock; an event that cannot get one is left unapplied and
-- uncounted for the next tick, and the loop stops there (no later event waits while earlier events' rows are held).
create or replace function private.run_newsletter_send() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := private.nl_now(); v_today date := (private.nl_now() at time zone 'America/Los_Angeles')::date;
  r record; v_wake jsonb; v_url text; v_key text; v_lt text := current_setting('lock_timeout'); v_first boolean := true;
begin
  update private.nl_settings x set send_on = false, updated_at = v_now
   where x.id = 1 and x.send_on and private.nl_stop_pending(x.send_reopened_at);
  for r in
    select e.svix_id from private.nl_provider_events e where e.applied_at is null and e.apply_attempts < 10
     order by e.received_at, e.svix_id limit 50
  loop
    begin
      perform private.nl_apply_event(r.svix_id);
    exception when lock_not_available then
      exit;
    when others then
      update private.nl_provider_events set apply_error = 'apply_failed', apply_attempts = apply_attempts + 1 where svix_id = r.svix_id;
    end;
    if v_first then perform set_config('lock_timeout', '50ms', true); v_first := false; end if;
  end loop;
  perform set_config('lock_timeout', v_lt, true);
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

-- 9 Grants (cumulative): deny everything, then the exact cumulative allowlist (N2 block + the six N3 svc_nl_* RPCs).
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
