-- Vibes Autopilot M1 (Spec_Vibes_Autopilot §M1). The maintainer's operator runs on the maintainer's own machine and reaches the
-- database as `postgres`; nothing here is granted to anon or authenticated, and only three svc_* routines go to service_role (the
-- weekly-email Edge Function). Data is staff-only. Idempotent: safe to re-run.
-- 1 tables (switch, reports, decision log); 2 set_autopilot; 3 autopilot_decide (the only autonomous mutator); 4 autopilot_undo;
-- 5 autopilot_submit; 6 svc_autopilot_claim / _mark / _state; 7 run_notify replaced (kinds daily, autopilot_down);
-- 8 check_autopilot + cron tv-autopilot-watch; 9 retention_sweep + 400-day retention of the new tables; 10 canonical block (+3 grants).

-- 1 Tables: RLS enabled and forced, no policies, no grants.
create table if not exists private.autopilot_control (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  mode text not null default 'dry_run' check (mode in ('live', 'dry_run')),
  reason text check (char_length(reason) <= 200),
  changed_by text not null default 'migration' check (changed_by ~ '^(owner_chat|cc|runner|watchdog|conductor|migration)$'),
  changed_at timestamptz not null default now());
insert into private.autopilot_control (id, enabled, mode, changed_by) values (true, false, 'dry_run', 'migration') on conflict do nothing;

create table if not exists private.autopilot_reports (
  id bigint generated always as identity primary key,
  day date not null,
  subject text not null check (char_length(subject) between 1 and 200),
  body_md text not null check (octet_length(body_md) <= 102400),
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'unconfirmed')),
  send_code text check (send_code ~ '^[a-z0-9_]{1,40}$'),
  created_at timestamptz not null default now(),
  sent_at timestamptz);
create index if not exists autopilot_reports_day_idx on private.autopilot_reports (day, created_at desc);

-- One row per autopilot_decide call (caps, undo and the report read it). target/action/rule are NULL only when the caller passed a
-- value outside their closed sets (result bad_rule), so a refused call is still logged.
create table if not exists private.autopilot_log (
  id bigint generated always as identity primary key,
  day date not null,
  at timestamptz not null default now(),
  target text check (target in ('event', 'card', 'held_run')),
  target_id uuid,
  action text check (action in ('publish', 'reject', 'hide', 'dismiss', 'accept')),
  rule text check (rule ~ '^[a-z]{1,20}$'),
  source_id uuid,
  result text not null check (result ~ '^[a-z_]{1,30}$'),
  prev_status text check (char_length(prev_status) <= 20),
  prev_reason text check (char_length(prev_reason) <= 200),
  undone_at timestamptz);
create index if not exists autopilot_log_day_idx on private.autopilot_log (day, result);

alter table private.autopilot_control enable row level security; alter table private.autopilot_control force row level security;
alter table private.autopilot_reports enable row level security; alter table private.autopilot_reports force row level security;
alter table private.autopilot_log     enable row level security; alter table private.autopilot_log     force row level security;

-- 2 The switch. A null mode keeps the mode; bad input -> 22023; returns the row.
create or replace function private.set_autopilot(p_enabled boolean, p_mode text, p_reason text, p_by text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r private.autopilot_control;
begin
  if p_enabled is null then raise exception 'invalid_input' using errcode = '22023', detail = 'enabled'; end if;
  if p_mode is not null and p_mode not in ('live', 'dry_run') then raise exception 'invalid_input' using errcode = '22023', detail = 'mode'; end if;
  if p_by is null or p_by !~ '^(owner_chat|cc|runner|watchdog|conductor|migration)$' then
    raise exception 'invalid_input' using errcode = '22023', detail = 'by';
  end if;
  if char_length(p_reason) > 200 then raise exception 'invalid_input' using errcode = '22023', detail = 'reason'; end if;
  insert into private.autopilot_control (id) values (true) on conflict do nothing;
  update private.autopilot_control x
     set enabled = p_enabled, mode = coalesce(p_mode, x.mode), reason = p_reason, changed_by = p_by, changed_at = now()
   where x.id
  returning * into r;
  return to_jsonb(r);
end $$;

-- 3 The only autonomous mutator. One call = one decision = one autopilot_log row with its result. The body runs in its own
--   subtransaction: any error rolls back that decision only and returns 'error', so one bad row never aborts a batch statement.
--   Codes: ok | off | bad_rule | cap_day | cap_source | not_found | merged | owner_row | bad_state | no_link | past | no_dup_card |
--   has_effects | stale | error.
create or replace function private.autopilot_decide(p_target text, p_id uuid, p_action text, p_rule text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_day date := (now() at time zone 'America/Los_Angeles')::date;
  v_res text; v_src uuid; v_prev_status text; v_prev_reason text; v_last text; v_state_ok boolean; v_dup uuid;
  v_new public.event_status; v_held_at timestamptz;
  ctl private.autopilot_control; e public.events; h public.held_runs; c public.review_cards;
begin
  perform pg_advisory_xact_lock(7311046101);   -- serializes decisions, so the caps hold under concurrency
  begin
    select * into ctl from private.autopilot_control x where x.id;
    if not found or not (ctl.enabled and ctl.mode = 'live') then
      v_res := 'off';
    elsif not coalesce((p_target, p_action, p_rule) in (
            ('event', 'publish', 'linked'), ('event', 'publish', 'opening'), ('event', 'publish', 'regional'),
            ('event', 'reject', 'nolink'), ('event', 'reject', 'tv'), ('event', 'reject', 'promo'), ('event', 'reject', 'closed'),
            ('event', 'hide', 'dup'), ('card', 'dismiss', 'dup'), ('held_run', 'accept', 'noop')), false) then
      v_res := 'bad_rule';
    elsif (select count(*) from private.autopilot_log l where l.day = v_day and l.result = 'ok') >= 50 then
      v_res := 'cap_day';

    elsif p_target = 'event' then
      select * into e from public.events x where x.id = p_id for update;
      if not found then
        v_res := 'not_found';
      elsif e.merged_into is not null then
        v_res := 'merged';
      else
        v_prev_status := e.status::text; v_prev_reason := e.reject_reason;
        -- the winning contributor (svc_weekly_report uncarded_pending lateral)
        select se.source_id into v_src
          from public.source_events se join public.sources s2 on s2.id = se.source_id
         where se.cluster_id = e.id and se.source_status <> 'gone'
         order by s2.priority desc, se.first_seen_at, se.id limit 1;
        select ec.decided_by into v_last from public.event_changes ec
         where ec.event_id = e.id and ec.field = 'status' order by ec.at desc, ec.id desc limit 1;
        v_state_ok := coalesce(case p_action
            when 'publish' then case when p_rule = 'regional' then e.status = 'rejected' and e.reject_reason = 'out_of_region'
                                     else e.status = 'pending' end
            when 'reject' then e.status = 'pending'
            else e.status in ('pending', 'published') end, false);
        if v_last like 'admin:%' then
          v_res := 'owner_row';
        elsif not v_state_ok then
          v_res := 'bad_state';
        elsif p_action = 'publish' and e.organizer_url is null and e.ticket_url is null then
          v_res := 'no_link';
        elsif p_action = 'publish' and coalesce(e.ends_at, e.starts_at) <= now() then
          v_res := 'past';
        elsif p_action = 'reject' and (select count(*) from private.autopilot_log l
                                        where l.day = v_day and l.result = 'ok' and l.action = 'reject' and l.source_id = v_src) >= 10 then
          v_res := 'cap_source';
        else
          if p_action = 'hide' then
            select x.id into v_dup from public.review_cards x
             where x.kind = 'possible_duplicate' and x.status = 'open' and (x.event_id = e.id or x.other_event_id = e.id)
             order by x.created_at, x.id limit 1 for update;
            if v_dup is null then v_res := 'no_dup_card'; end if;
          end if;
          if v_res is null then
            v_new := case p_action when 'publish' then 'published' when 'reject' then 'rejected' else 'hidden' end;
            if v_dup is not null then
              update public.review_cards set status = 'closed', decision = 'autopilot_dup', decided_at = now() where id = v_dup;
            end if;
            -- published_at only on publish (the R2a trigger refuses it otherwise); status_by_admin keeps recompute_event off the row
            update public.events
               set status = v_new, status_by_admin = true,
                   reject_reason = case when p_action in ('reject', 'hide') then 'autopilot_' || p_rule end,
                   moderated_by = null, moderated_at = now(),
                   published_at = case when p_action = 'publish' then coalesce(published_at, now()) else published_at end
             where id = e.id;
            insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
              values (e.id, 'status', to_jsonb(e.status::text), to_jsonb(v_new::text), 'rule:autopilot_' || p_rule);
            update public.review_cards set status = 'closed', decision = 'autopilot_' || p_rule, decided_at = now()
             where event_id = e.id and kind = 'event' and status = 'open';
            v_res := 'ok';
          end if;
        end if;
      end if;

    elsif p_target = 'held_run' then
      select * into h from public.held_runs x where x.run_id = p_id for update;
      if not found then
        v_res := 'not_found';
      else
        v_src := h.source_id; v_prev_status := h.status;
        if h.status <> 'pending' then
          v_res := 'bad_state';
        elsif not coalesce(h.summary -> 'new' = '0'::jsonb and h.summary -> 'changed' = '0'::jsonb
                           and h.summary -> 'gone_candidates' = '0'::jsonb, false) then
          v_res := 'has_effects';
        else
          select r0.finished_at into v_held_at from public.source_runs r0 where r0.id = h.run_id;
          if exists (select 1 from public.source_runs r
                      where r.source_id = h.source_id and r.id <> h.run_id and r.status in ('anomaly', 'ok')
                        and r.finished_at >= v_held_at) then
            v_res := 'stale';
          else
            -- accepted without applying anything: no apply_items, no cluster drain
            update public.held_runs set status = 'accepted', decided_at = now(), decided_by = null where run_id = h.run_id;
            update public.review_cards set status = 'closed', decision = 'autopilot_noop', decided_at = now()
             where held_run_id = h.run_id and kind = 'held_run' and status = 'open';
            v_res := 'ok';
          end if;
        end if;
      end if;

    else   -- card: dismiss an open possible_duplicate card
      select * into c from public.review_cards x where x.id = p_id for update;
      if not found then
        v_res := 'not_found';
      else
        v_src := c.source_id; v_prev_status := c.status;
        if c.kind <> 'possible_duplicate' or c.status <> 'open' then
          v_res := 'bad_state';
        else
          update public.review_cards set status = 'closed', decision = 'autopilot_dup', decided_at = now() where id = c.id;
          v_res := 'ok';
        end if;
      end if;
    end if;
  exception when others then
    v_res := 'error';
  end;
  insert into private.autopilot_log (day, target, target_id, action, rule, source_id, result, prev_status, prev_reason)
    values (v_day,
            case when p_target in ('event', 'card', 'held_run') then p_target end, p_id,
            case when p_action in ('publish', 'reject', 'hide', 'dismiss', 'accept') then p_action end,
            case when p_rule ~ '^[a-z]{1,20}$' then p_rule end,
            v_src, v_res, v_prev_status, v_prev_reason);
  return v_res;
end $$;

-- 4 Undo a day: newest first over its ok, not yet undone rows. An event is reverted only while it still holds the status the
--   decision set and no status journal row is newer than the decision; the cards that decision closed are reopened (an event card
--   only if none is open). A card is reopened if it is still closed autopilot_dup. A held run is kept (nothing was applied).
--   Everything else is a conflict (ids). Every processed row gets undone_at, so a second undo reverts nothing.
create or replace function private.autopilot_undo(p_day date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare l private.autopilot_log; e public.events; v_set text; v_reverted int := 0; v_kept int := 0; v_conflicts jsonb := '[]'::jsonb;
begin
  if p_day is null then raise exception 'invalid_input' using errcode = '22023', detail = 'day'; end if;
  perform pg_advisory_xact_lock(7311046101);
  for l in
    select * from private.autopilot_log x where x.day = p_day and x.result = 'ok' and x.undone_at is null order by x.at desc, x.id desc for update
  loop
    if l.target = 'held_run' then
      v_kept := v_kept + 1;
    elsif l.target = 'card' then
      update public.review_cards set status = 'open', decision = null, decided_at = null
       where id = l.target_id and kind = 'possible_duplicate' and status = 'closed' and decision = 'autopilot_dup';
      if found then v_reverted := v_reverted + 1; else v_conflicts := v_conflicts || to_jsonb(l.target_id); end if;
    else
      v_set := case l.action when 'publish' then 'published' when 'reject' then 'rejected' else 'hidden' end;
      select * into e from public.events x where x.id = l.target_id for update;
      if found and e.status::text = v_set
         and not exists (select 1 from public.event_changes ec where ec.event_id = e.id and ec.field = 'status' and ec.at > l.at) then
        update public.events set status = l.prev_status::public.event_status, reject_reason = l.prev_reason, status_by_admin = false
         where id = e.id;
        insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
          values (e.id, 'status', to_jsonb(e.status::text), to_jsonb(l.prev_status), 'rule:autopilot_undo');
        update public.review_cards set status = 'open', decision = null, decided_at = null
         where id = (select c.id from public.review_cards c
                      where c.event_id = e.id and c.kind = 'event' and c.status = 'closed' and c.decision = 'autopilot_' || l.rule
                        and c.decided_at = l.at order by c.created_at desc, c.id limit 1)
           and not exists (select 1 from public.review_cards o where o.event_id = e.id and o.kind = 'event' and o.status = 'open');
        if l.action = 'hide' then
          update public.review_cards set status = 'open', decision = null, decided_at = null
           where id = (select c.id from public.review_cards c
                        where c.kind = 'possible_duplicate' and c.status = 'closed' and c.decision = 'autopilot_dup' and c.decided_at = l.at
                          and (c.event_id = e.id or c.other_event_id = e.id) order by c.created_at, c.id limit 1);
        end if;
        v_reverted := v_reverted + 1;
      else
        v_conflicts := v_conflicts || to_jsonb(l.target_id);
      end if;
    end if;
    update private.autopilot_log set undone_at = now() where id = l.id;
  end loop;
  return jsonb_build_object('reverted', v_reverted, 'conflicts', v_conflicts, 'kept', v_kept);
end $$;

-- 5 Queue the daily report and ask weekly-email to send it. Off (and not a test) -> skipped, no row; dry_run still sends.
create or replace function private.autopilot_submit(p_day date, p_subject text, p_body text, p_test boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_on boolean; v_id bigint;
begin
  select x.enabled into v_on from private.autopilot_control x where x.id;
  if not coalesce(v_on, false) and not coalesce(p_test, false) then return jsonb_build_object('skipped', 'off'); end if;
  if p_day is null then raise exception 'invalid_input' using errcode = '22023', detail = 'day'; end if;
  if p_subject is null or char_length(p_subject) not between 1 and 200
     or (coalesce(p_test, false) and p_subject !~ '^\[test\] ') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'subject';
  end if;
  if p_body is null or octet_length(p_body) > 102400 then raise exception 'invalid_input' using errcode = '22023', detail = 'body'; end if;
  insert into private.autopilot_reports (day, subject, body_md) values (p_day, p_subject, p_body) returning id into v_id;
  return jsonb_build_object('id', v_id, 'request_id', private.run_notify('daily', v_id));
end $$;

-- 6 The weekly-email Edge Function's three routines (service_role only).
create or replace function public.svc_autopilot_claim(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r private.autopilot_reports;
begin
  update private.autopilot_reports set status = 'sending' where id = p_id and status = 'queued' returning * into r;
  if not found then return null; end if;
  return jsonb_build_object('subject', r.subject, 'body_md', r.body_md, 'day', r.day);
end $$;

create or replace function public.svc_autopilot_mark(p_id bigint, p_status text, p_code text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_status is null or p_status not in ('sent', 'failed', 'unconfirmed') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'status';
  end if;
  if p_code is not null and p_code !~ '^[a-z0-9_]{1,40}$' then raise exception 'invalid_input' using errcode = '22023', detail = 'code'; end if;
  update private.autopilot_reports
     set status = p_status, send_code = p_code, sent_at = case when p_status = 'sent' then now() else sent_at end
   where id = p_id and status = 'sending';
  return found;
end $$;

create or replace function public.svc_autopilot_state() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('enabled', c.enabled, 'mode', c.mode, 'reason', c.reason, 'changed_at', c.changed_at)
    from private.autopilot_control c where c.id
$$;

-- 7 run_notify replaced, not overloaded (an overload would make run_notify('weekly') ambiguous): the cron text and
--   check_heartbeat() resolve through the defaults. Body {kind} + report (daily) + reason (autopilot_down); anything else -> null.
--   The URL pin is the 20261020000400_jobs.sql one, unchanged; no new Vault secret.
drop function if exists private.run_notify(text);
create or replace function private.run_notify(p_kind text, p_report bigint default null, p_reason text default null) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_url text; v_key text; v_body jsonb;
begin
  if p_kind is null or p_kind not in ('weekly', 'heartbeat', 'daily', 'autopilot_down') then return null; end if;
  if p_kind in ('weekly', 'heartbeat') and (p_report is not null or p_reason is not null) then return null; end if;
  if p_kind = 'daily' and (p_report is null or p_report < 1 or p_reason is not null) then return null; end if;
  if p_kind = 'autopilot_down' and (p_reason is null or p_reason not in ('no_report', 'failed', 'stuck')
                                    or (p_report is not null and p_report < 1)) then
    return null;
  end if;
  v_body := jsonb_build_object('kind', p_kind);
  if p_report is not null then v_body := v_body || jsonb_build_object('report', p_report); end if;
  if p_reason is not null then v_body := v_body || jsonb_build_object('reason', p_reason); end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'notify_function_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'notify_cron_secret';
  if coalesce(v_url, '') = '' or coalesce(v_key, '') = '' then return null; end if;   -- not configured: no-op
  if not private.notify_url_ok(v_url) then return null; end if;                        -- only ever this project's function
  return net.http_post(
    url := v_url,
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_key, 'Content-Type', 'application/json'),
    body := v_body,
    timeout_milliseconds := 30000);
end $$;

-- 8 The watchdog: at 08:30 Pacific (15:30 UTC in PDT, 16:30 UTC in PST; the other fire returns not_due), an enabled switch needs a
--   report for the Pacific day that is not failed and not stuck in queued/sending for more than 30 minutes. Alarm at most once per
--   20 h (notify_log kind autopilot_down).
create or replace function private.check_autopilot(p_now timestamptz default now()) returns text
language plpgsql security definer set search_path = '' as $$
declare v_local timestamp := p_now at time zone 'America/Los_Angeles'; v_on boolean; r private.autopilot_reports; v_reason text;
begin
  if p_now is null or extract(hour from v_local) <> 8 then return 'not_due'; end if;
  select x.enabled into v_on from private.autopilot_control x where x.id;
  if not coalesce(v_on, false) then return 'off'; end if;
  select * into r from private.autopilot_reports x where x.day = v_local::date order by x.created_at desc, x.id desc limit 1;
  if not found then v_reason := 'no_report';
  elsif r.status = 'failed' then v_reason := 'failed';
  elsif r.status in ('queued', 'sending') and r.created_at < p_now - interval '30 minutes' then v_reason := 'stuck';
  else return 'ok';
  end if;
  if exists (select 1 from private.notify_log n where n.kind = 'autopilot_down' and n.sent_at > p_now - interval '20 hours') then
    return 'suppressed';
  end if;
  insert into private.notify_log (kind, sent_at) values ('autopilot_down', p_now);
  perform private.run_notify('autopilot_down', r.id, v_reason);
  return v_reason;
end $$;

select cron.schedule('tv-autopilot-watch', '30 15,16 * * *', $$select private.check_autopilot()$$);

-- 9 The 20261020000400_jobs.sql body plus the two autopilot tables (400 days).
create or replace function private.retention_sweep() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform set_config('tv.retention', 'on', true);
  delete from public.review_cards c
   where (c.status = 'closed' and c.created_at < now() - interval '400 days')
      or c.held_run_id in (select h.run_id from public.held_runs h where h.created_at < now() - interval '400 days');
  delete from public.held_runs h where h.created_at < now() - interval '400 days';
  delete from public.source_runs r
   where r.finished_at < now() - interval '90 days'
     and not exists (select 1 from public.held_runs h where h.run_id = r.id);
  delete from private.ingest_grants g where g.issued_at < now() - interval '30 days';
  delete from private.ingest_nonces n where n.seen_at < now() - interval '1 day';
  delete from public.source_event_versions v where v.accepted_at < now() - interval '400 days';
  delete from public.event_changes ec where ec.at < now() - interval '400 days';
  delete from public.source_events se where se.source_status = 'gone' and se.starts_at < now() - interval '30 days';
  delete from private.autopilot_reports ar where ar.created_at < now() - interval '400 days';
  delete from private.autopilot_log al where al.at < now() - interval '400 days';
  perform set_config('tv.retention', 'off', true);
end $$;

-- 10 Grants: deny everything, then the exact cumulative allowlist (20261101000100_sources_v2.sql + the three svc_autopilot_*).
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
