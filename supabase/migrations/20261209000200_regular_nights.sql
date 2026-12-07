-- Regular nights (#192, Spec_Food_Drink_S3): owner-approved standing deals on Food & drink.
-- Anyone on the internet (no account) reads visible entries through list_regular_nights(); staff-only writes as postgres.
-- Idempotent: safe to re-run (create/replace only).

create or replace function private.rn_url_ok(p text) returns boolean language sql immutable set search_path = '' as $$
  select p is not null and char_length(p) <= 300
     and p ~ '^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(/[^[:space:]]*)?$' $$;
create or replace function private.rn_phrases_ok(p text[]) returns boolean language sql immutable set search_path = '' as $$
  select p is not null and cardinality(p) between 1 and 5
     and not exists (select 1 from unnest(p) x where x is null or char_length(btrim(x)) not between 4 and 80) $$;
create or replace function private.rn_pacific_today() returns date language sql stable set search_path = '' as $$
  select (now() at time zone 'America/Los_Angeles')::date $$;

create table if not exists private.regular_nights (
  id bigint generated always as identity primary key,
  candidate_no int check (candidate_no between 1 and 999),
  venue text not null check (char_length(venue) between 2 and 80),
  town text not null check (char_length(town) between 2 and 40),
  area text not null references public.areas(slug),
  weekdays text[] not null check (cardinality(weekdays) = 1 and weekdays <@ array['mon','tue','wed','thu','fri','sat','sun']::text[]),
  start_time time, end_time time,
  label text not null check (char_length(label) between 2 and 40),
  detail text check (detail is null or char_length(detail) between 2 and 80),
  host_url text not null check (private.rn_url_ok(host_url)),
  verify_url text check (verify_url is null or private.rn_url_ok(verify_url)),
  phrases text[] not null check (private.rn_phrases_ok(phrases)),
  approved_by_owner date not null,
  approval_ref text not null check (char_length(approval_ref) between 3 and 200),
  last_verified_at date not null,
  next_check_on date not null,
  last_checked_on date,
  last_outcome text check (last_outcome is null or char_length(last_outcome) <= 40),
  misses int not null default 0 check (misses >= 0),
  transient int not null default 0 check (transient >= 0),
  state text not null default 'active' check (state in ('active','needs_human','hidden')),
  human_reason text check (human_reason is null or human_reason in ('transient','blocked','needs_js','redirect','private_ip','http_other','crawl_delay')),
  hide_reason text check (hide_reason is null or hide_reason in ('host_dropped','robots','owner_drop','expired')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint regular_nights_times check (end_time is null or (start_time is not null and end_time > start_time)),
  constraint regular_nights_verified check (last_verified_at >= approved_by_owner),
  constraint regular_nights_hidden check ((state = 'hidden') = (hide_reason is not null)),
  constraint regular_nights_human check ((state = 'needs_human') = (human_reason is not null)),
  constraint regular_nights_one unique (host_url, label));
alter table private.regular_nights enable row level security;
alter table private.regular_nights force row level security;
revoke all on table private.regular_nights from public, anon, authenticated, service_role;
revoke all on sequence private.regular_nights_id_seq from public, anon, authenticated, service_role;

create or replace function private.regular_night_insert(p jsonb, p_today date default null) returns jsonb language plpgsql set search_path = '' as $$
declare k text; v_id bigint; v_on date; v_today date := coalesce(p_today, private.rn_pacific_today());
begin
  if p is null or jsonb_typeof(p) <> 'object' or jsonb_typeof(p -> 'phrases') is distinct from 'array' then
    raise exception 'rn_bad_input' using errcode = '22023', detail = 'shape'; end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('candidate_no','venue','town','area','weekday','start_time','end_time','label','detail','host_url','verify_url',
                 'phrases','approved_by_owner','approval_ref','verified_on') then
      raise exception 'rn_bad_input' using errcode = '22023', detail = k; end if;
  end loop;
  v_on := (p ->> 'verified_on')::date;
  if v_on is null or v_on > v_today then raise exception 'rn_bad_input' using errcode = '22023', detail = 'verified_on'; end if;
  select r.id into v_id from private.regular_nights r where r.host_url = p ->> 'host_url' and r.label = p ->> 'label';
  if found then return jsonb_build_object('id', v_id, 'result', 'exists'); end if;
  insert into private.regular_nights (candidate_no, venue, town, area, weekdays, start_time, end_time, label, detail, host_url, verify_url,
      phrases, approved_by_owner, approval_ref, last_verified_at, next_check_on, last_checked_on, last_outcome, misses, transient, state)
  values ((p ->> 'candidate_no')::int, p ->> 'venue', p ->> 'town', p ->> 'area', array[p ->> 'weekday'],
          nullif(p ->> 'start_time', '')::time, nullif(p ->> 'end_time', '')::time, p ->> 'label', nullif(p ->> 'detail', ''), p ->> 'host_url', nullif(p ->> 'verify_url', ''),
          array(select jsonb_array_elements_text(p -> 'phrases')), (p ->> 'approved_by_owner')::date, p ->> 'approval_ref',
          v_on, v_on + 30, v_on, 'found', 0, 0, 'active')
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'result', 'inserted');
end $$;

create or replace function private.regular_nights_visible(p_today date)
returns table (weekday text, start_time text, end_time text, label text, detail text, venue text, town text, area text, host_url text)
language sql stable set search_path = '' as $$
  select r.weekdays[1], to_char(r.start_time, 'HH24:MI'), to_char(r.end_time, 'HH24:MI'), r.label, r.detail, r.venue, r.town, r.area, r.host_url
    from private.regular_nights r
   where r.state in ('active', 'needs_human') and r.last_verified_at >= p_today - 45
   order by array_position(array['mon','tue','wed','thu','fri','sat','sun']::text[], r.weekdays[1]), r.start_time nulls first, r.venue, r.label
   limit 60 $$;
create or replace function public.list_regular_nights()
returns table (weekday text, start_time text, end_time text, label text, detail text, venue text, town text, area text, host_url text)
language sql stable security definer set search_path = '' as $$ select * from private.regular_nights_visible(private.rn_pacific_today()) $$;

create or replace function private.regular_nights_due(p_today date, p_limit int default 50)
returns table (id bigint, url text, phrases text[]) language sql stable set search_path = '' as $$
  select r.id, coalesce(r.verify_url, r.host_url), r.phrases
    from private.regular_nights r
   where r.state = 'active' and r.next_check_on <= p_today
   order by r.next_check_on, r.id
   limit least(greatest(coalesce(p_limit, 50), 1), 50) $$;

create or replace function private.regular_nights_expire(p_today date) returns int language plpgsql set search_path = '' as $$
declare n int;
begin
  update private.regular_nights r
     set state = 'hidden', hide_reason = 'expired', human_reason = null, updated_at = now()
   where r.state in ('active', 'needs_human') and r.last_verified_at < p_today - 45;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function private.regular_night_verdict(p_id bigint, p_outcome text, p_today date) returns text language plpgsql set search_path = '' as $$
declare r private.regular_nights%rowtype; v_m int; v_t int;
begin
  if p_today is null then raise exception 'rn_bad_input' using errcode = '22023', detail = 'p_today'; end if;
  if p_outcome is null then raise exception 'rn_bad_input' using errcode = '22023', detail = 'p_outcome'; end if;
  if p_outcome not in ('found','missing','gone','transient','blocked','needs_js','robots','redirect','private_ip','http_other','crawl_delay') then
    raise exception 'rn_bad_outcome' using errcode = '22023', detail = p_outcome; end if;
  select * into r from private.regular_nights where id = p_id for update;
  if not found then return 'not_found'; end if;
  if r.state <> 'active' then return 'ignored'; end if;
  update private.regular_nights set last_checked_on = p_today, last_outcome = p_outcome, updated_at = now() where id = p_id;
  if p_outcome = 'found' then
    update private.regular_nights set state = 'active', last_verified_at = greatest(last_verified_at, p_today),
      misses = 0, transient = 0, next_check_on = p_today + 30, hide_reason = null, human_reason = null where id = p_id;
  elsif p_outcome in ('missing', 'gone') then
    select misses into v_m from private.regular_nights where id = p_id;
    v_m := coalesce(v_m, 0) + 1;
    if v_m >= 2 then
      update private.regular_nights set state = 'hidden', hide_reason = 'host_dropped', human_reason = null,
        misses = v_m, transient = 0 where id = p_id;
    else
      update private.regular_nights set misses = v_m, transient = 0, next_check_on = p_today + 7 where id = p_id;
    end if;
  elsif p_outcome = 'transient' then
    select transient into v_t from private.regular_nights where id = p_id;
    v_t := coalesce(v_t, 0) + 1;
    if v_t >= 3 then
      update private.regular_nights set state = 'needs_human', human_reason = 'transient', transient = v_t,
        hide_reason = null where id = p_id;
    else
      update private.regular_nights set transient = v_t, next_check_on = p_today + 1 where id = p_id;
    end if;
  elsif p_outcome = 'robots' then
    update private.regular_nights set state = 'hidden', hide_reason = 'robots', human_reason = null where id = p_id;
  else
    update private.regular_nights set state = 'needs_human', human_reason = p_outcome, hide_reason = null where id = p_id;
  end if;
  select state into r.state from private.regular_nights where id = p_id;
  return r.state;
end $$;

create or replace function private.regular_night_owner(p_id bigint, p_action text, p_by text, p_today date default null) returns text language plpgsql set search_path = '' as $$
declare d date := coalesce(p_today, private.rn_pacific_today()); r private.regular_nights%rowtype;
begin
  if p_action is null or p_by is null or p_action not in ('ok', 'drop') or p_by not in ('owner_chat', 'conductor') then
    raise exception 'rn_bad_input' using errcode = '22023', detail = 'action'; end if;
  select * into r from private.regular_nights where id = p_id;
  if not found then return 'not_found'; end if;
  if p_action = 'ok' then
    update private.regular_nights set state = 'active', hide_reason = null, human_reason = null,
      last_verified_at = greatest(last_verified_at, d), misses = 0, transient = 0, next_check_on = d + 30,
      last_outcome = 'owner_ok:' || p_by, updated_at = now() where id = p_id;
    return 'active';
  else
    update private.regular_nights set state = 'hidden', hide_reason = 'owner_drop', human_reason = null,
      last_outcome = 'owner_drop:' || p_by, updated_at = now() where id = p_id;
    return 'hidden';
  end if;
end $$;

create or replace function private.regular_nights_needs()
returns table (id bigint, venue text, label text, host_url text, reason text, last_verified_at date) language sql stable set search_path = '' as $$
  select r.id, r.venue, r.label, r.host_url, r.human_reason, r.last_verified_at
    from private.regular_nights r where r.state = 'needs_human' order by r.id $$;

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

do $$ begin
  if not exists (select 1 from pg_class where oid = 'private.regular_nights'::regclass) then
    raise exception 'regular_nights_state' using detail = 'table'; end if;
  if not exists (select 1 from pg_class where oid = 'private.regular_nights'::regclass and relrowsecurity and relforcerowsecurity) then
    raise exception 'regular_nights_state' using detail = 'rls'; end if;
  if exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) r(role),
              (values ('select'), ('insert'), ('update'), ('delete'), ('truncate'), ('references'), ('trigger')) p(priv)
              where has_table_privilege(r.role, 'private.regular_nights', p.priv)) then
    raise exception 'regular_nights_state' using detail = 'table_priv'; end if;
  if not (select p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=""']
            from pg_proc p where p.oid = 'public.list_regular_nights()'::regprocedure) then
    raise exception 'regular_nights_state' using detail = 'list_fn'; end if;
  if not (has_function_privilege('anon', 'public.list_regular_nights()', 'execute')
      and has_function_privilege('authenticated', 'public.list_regular_nights()', 'execute')) then
    raise exception 'regular_nights_state' using detail = 'list_grant'; end if;
  if has_function_privilege('service_role', 'public.list_regular_nights()', 'execute')
     or has_function_privilege('public', 'public.list_regular_nights()', 'execute') then
    raise exception 'regular_nights_state' using detail = 'list_grant_bad'; end if;
  if exists (select 1 from pg_proc p where p.pronamespace = 'private'::regnamespace
              and p.proname in ('regular_night_insert','regular_night_verdict','regular_night_owner','regular_nights_due',
                'regular_nights_expire','regular_nights_needs','regular_nights_visible','rn_url_ok','rn_phrases_ok','rn_pacific_today')
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
                or has_function_privilege('service_role', p.oid, 'execute'))) then
    raise exception 'regular_nights_state' using detail = 'private_exec'; end if;
  if private.rn_url_ok('http://x.test/') or not private.rn_url_ok('https://www.palisadestahoe.com/a?b=1&c=2') then
    raise exception 'regular_nights_state' using detail = 'rn_url_ok'; end if;
end $$;