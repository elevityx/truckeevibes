-- Organizer event and calendar submissions (Spec_Organizer_Submissions, amendment 2026-12-16).
-- Idempotent: tables if not exists, create or replace, cron unschedule/reschedule, canonical grant block last. A database that ran
-- an earlier draft of this file (staging) reaches the same schema by running it again.
-- No URL fetch; no public.sources insert on intake. Edge Functions call service_role RPCs only.

-- =============================================================================
-- 1 Schema
-- =============================================================================
alter table public.series alter column source_id drop not null;
alter table public.series add column if not exists submission_id uuid unique;
alter table public.series add column if not exists stopped_at timestamptz;
alter table public.series drop constraint if exists series_source_xor_submission;
alter table public.series add constraint series_source_xor_submission check (
  (source_id is not null and submission_id is null) or (source_id is null and submission_id is not null));

create table if not exists private.submission_settings (
  id boolean primary key default true check (id),
  submission_terms_version text not null default 'submission-2026-12-28',
  pending_cap smallint not null default 40 check (pending_cap between 1 and 200),
  global_cap_10m smallint not null default 30,
  ip_hour_cap smallint not null default 3,
  ip_day_cap smallint not null default 6,
  rights_wording_version text not null default '2026-12-16',
  updated_at timestamptz not null default now());
alter table private.submission_settings alter column submission_terms_version set default 'submission-2026-12-28';
insert into private.submission_settings (id) values (true) on conflict (id) do nothing;
update private.submission_settings set submission_terms_version = 'submission-2026-12-28', updated_at = now()
 where submission_terms_version = '2026-12-16';

-- One line of plain text: length, no angle brackets, no line break or other control character (a line break in a title could
-- fake a line in the staff email).
create or replace function private.submission_line_ok(p text, p_min int, p_max int) returns boolean
language sql immutable set search_path = '' as $$
  select char_length(p) between p_min and p_max and btrim(p) <> ''
     and p !~ ('[<>[:cntrl:]' || chr(133) || chr(8232) || chr(8233) || ']')
$$;

create table if not exists private.organizer_submissions (
  id uuid primary key default gen_random_uuid(),
  client_request_id uuid not null unique,
  kind text not null check (kind in ('event', 'calendar')),
  status text not null default 'pending'
    check (status in ('uploading', 'pending', 'approved', 'declined', 'mapped', 'abandoned')),
  finalize_token_hash bytea,
  organization_name text,
  submitter_email text check (char_length(submitter_email) between 3 and 254 and submitter_email !~ '[[:space:][:cntrl:]<>]'),
  title text,
  description text,
  venue_name text,
  area text references public.areas(slug),
  starts_at timestamptz,
  ends_at timestamptz,
  end_next_day boolean not null default false,
  all_day boolean not null default false,
  start_date date,
  end_date date,
  time_known boolean not null default true,
  recurrence_kind text not null default 'none' check (recurrence_kind in ('none', 'weekly')),
  recurrence_weekdays smallint[],
  recurrence_until date,
  excluded_dates date[] not null default '{}' check (cardinality(excluded_dates) <= 30),
  price_text text check (price_text is null or char_length(price_text) <= 120),
  organizer_url text check (organizer_url is null or private.valid_event_url(organizer_url)),
  ticket_url text check (ticket_url is null or private.valid_event_url(ticket_url)),
  calendar_url text check (calendar_url is null or private.valid_event_url(calendar_url)),
  calendar_permission boolean,
  calendar_disposition text not null default 'none'
    check (calendar_disposition in ('none', 'mapped_existing', 'queued_terms_review', 'declined')),
  mapped_source_id uuid references public.sources(id),
  terms_version text not null,
  opt_out_match boolean not null default false,
  suppression_match boolean not null default false,
  series_id uuid references public.series(id),
  series_extended_through date,        -- ongoing series: the last day the extender has already covered
  contact_erased_at timestamptz,       -- set by private.submission_erase_contact
  rights_site_granted boolean not null default false,
  rights_social_granted boolean not null default false,
  rights_wording_version text,
  resolved_at timestamptz,
  resolution_note text check (resolution_note is null or char_length(resolution_note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (cardinality(recurrence_weekdays) is null or cardinality(recurrence_weekdays) between 1 and 7));

create index if not exists organizer_submissions_open_idx on private.organizer_submissions (status, created_at desc);

-- The network fingerprint lives only in private.submission_abuse, never on an entry.
alter table private.organizer_submissions drop column if exists ip_key;
alter table private.organizer_submissions add column if not exists series_extended_through date;
alter table private.organizer_submissions add column if not exists contact_erased_at timestamptz;
alter table private.organizer_submissions alter column organization_name drop not null;
alter table private.organizer_submissions alter column submitter_email drop not null;
alter table private.organizer_submissions
  drop constraint if exists organizer_submissions_check,
  drop constraint if exists organizer_submissions_organization_name_check,
  drop constraint if exists organizer_submissions_title_check,
  drop constraint if exists organizer_submissions_description_check,
  drop constraint if exists organizer_submissions_venue_name_check,
  drop constraint if exists organizer_submissions_contact_check;
alter table private.organizer_submissions
  add constraint organizer_submissions_organization_name_check check (private.submission_line_ok(organization_name, 1, 100)),
  add constraint organizer_submissions_title_check check (private.submission_line_ok(title, 3, 80)),
  add constraint organizer_submissions_venue_name_check check (private.submission_line_ok(venue_name, 1, 80)),
  add constraint organizer_submissions_description_check
    check (char_length(description) between case when kind = 'event' then 10 else 1 end and 2000 and description !~ '[<>]'),
  add constraint organizer_submissions_contact_check check (
    (kind <> 'event' or title is not null)
    and (contact_erased_at is not null
         or (submitter_email is not null and organization_name is not null and (kind <> 'event' or description is not null))));

create table if not exists private.submission_media (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references private.organizer_submissions(id) on delete cascade,
  slot smallint not null check (slot between 1 and 3),
  storage_path text not null unique,
  declared_name text not null check (char_length(declared_name) between 1 and 200),
  declared_mime text not null check (declared_mime in ('image/jpeg', 'image/png')),
  declared_bytes integer not null check (declared_bytes between 1 and 5242880),
  verified_mime text check (verified_mime in ('image/jpeg', 'image/png')),
  verified_bytes integer check (verified_bytes is null or verified_bytes between 1 and 5242880),
  width integer check (width is null or width between 1 and 8192),
  height integer check (height is null or height between 1 and 8192),
  sha256 bytea check (sha256 is null or octet_length(sha256) = 32),
  rights_site_granted boolean not null check (rights_site_granted = true),
  rights_social_granted boolean not null default false,
  rights_wording_version text not null,
  status text not null default 'reserved'
    check (status in ('reserved', 'uploaded', 'approved', 'declined', 'purged')),
  retain_original_until timestamptz,
  unique (submission_id, slot));

create table if not exists private.submission_notify_outbox (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null unique references private.organizer_submissions(id) on delete cascade,
  idempotency_key text not null unique check (idempotency_key ~ '^sub:[0-9a-f-]{36}(:v[0-9]+)?$'),
  retry_epoch integer not null default 0 check (retry_epoch >= 0),
  status text not null default 'queued'
    check (status in ('queued', 'attempting', 'sent', 'failed', 'ambiguous')),
  attempts smallint not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9_]{1,40}$'),
  sent_at timestamptz,
  lease_until timestamptz,
  worker_token uuid,
  provider_accepted_at timestamptz,
  first_attempt_at timestamptz);

create index if not exists submission_notify_due_idx on private.submission_notify_outbox (status, next_attempt_at);

alter table private.organizer_submissions add column if not exists end_next_day boolean not null default false;
alter table private.submission_notify_outbox add column if not exists first_attempt_at timestamptz;

create table if not exists private.submission_storage_jobs (
  id uuid primary key default gen_random_uuid(),
  bucket text not null check (bucket in ('submission-uploads', 'event-media')),
  object_path text not null,
  reason text not null check (reason ~ '^[a-z_]{1,40}$'),
  status text not null default 'queued' check (status in ('queued', 'attempting', 'done', 'failed')),
  attempts smallint not null default 0,
  next_attempt_at timestamptz not null default now(),
  unique (bucket, object_path, reason));

create table if not exists private.submission_abuse (
  ip_key bytea primary key,
  hour_start timestamptz not null,
  hour_count smallint not null default 0,
  day_start date not null,
  day_count smallint not null default 0,
  updated_at timestamptz not null default now());

create table if not exists public.event_media (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  series_id uuid references public.series(id) on delete set null,
  submission_media_id uuid references private.submission_media(id) on delete set null,
  public_path text not null unique check (public_path ~ '^v1/[0-9a-f-]{36}\.(jpg|png)$'),
  width integer not null check (width between 1 and 8192),
  height integer not null check (height between 1 and 8192),
  alt_text text check (alt_text is null or char_length(alt_text) <= 160),
  social_cleared boolean not null default false,
  status text not null default 'active' check (status in ('active', 'removed')),
  approved_by uuid,
  approved_at timestamptz not null default now());

create index if not exists event_media_event_idx on public.event_media (event_id) where status = 'active';

alter table private.organizer_submissions enable row level security;
alter table private.organizer_submissions force row level security;
alter table private.submission_media enable row level security;
alter table private.submission_media force row level security;
alter table private.submission_notify_outbox enable row level security;
alter table private.submission_notify_outbox force row level security;
alter table private.submission_storage_jobs enable row level security;
alter table private.submission_storage_jobs force row level security;
alter table private.submission_abuse enable row level security;
alter table private.submission_abuse force row level security;
alter table private.submission_settings enable row level security;
alter table private.submission_settings force row level security;
alter table public.event_media enable row level security;
alter table public.event_media force row level security;

create unique index if not exists events_community_series_day_uidx on public.events (series_id, start_day)
  where series_id is not null and merged_into is null and origin = 'community';

-- Storage buckets (fail-closed size/mime on write)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('submission-uploads', 'submission-uploads', false, 5242880, array['image/jpeg', 'image/png'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('event-media', 'event-media', true, 5242880, array['image/jpeg', 'image/png'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Public read for event-media only
drop policy if exists event_media_public_read on storage.objects;
create policy event_media_public_read on storage.objects for select to public
  using (bucket_id = 'event-media');

-- =============================================================================
-- 2 Helpers (private)
-- =============================================================================
create or replace function private.submission_now() returns timestamptz
language sql stable security definer set search_path = '' as $$ select now() $$;

create or replace function private.submission_enqueue_notify(p_sub uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.submission_notify_outbox (submission_id, idempotency_key)
  values (p_sub, 'sub:' || p_sub::text)
  on conflict (submission_id) do nothing;
end $$;

create or replace function private.submission_host_flags(p_url text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_host text; v_opt boolean := false; v_sup boolean := false;
begin
  if p_url is null then return jsonb_build_object('opt_out', false, 'suppression', false); end if;
  v_host := private.takedown_host(p_url);
  if v_host is not null then
    v_opt := exists (select 1 from public.sources s where s.enabled = false and s.opt_out = true
                      and private.takedown_host(s.homepage_url) = v_host);
  end if;
  v_sup := exists (select 1 from public.suppressions x where
    (x.kind = 'url_prefix' and left(p_url, char_length(x.value)) = x.value)
    or (x.kind = 'host' and v_host is not null and (
         v_host = x.value or right(v_host, char_length(x.value) + 1) = '.' || x.value)));
  return jsonb_build_object('opt_out', v_opt, 'suppression', v_sup);
end $$;

create or replace function private.submission_price_kind(p_text text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_text is null or btrim(p_text) = '' then 'unknown'
    when lower(p_text) ~ '(^|\W)(free|no charge|no cover)($|\W)' then 'free'
    when lower(p_text) ~ '(^|\W)(donation|suggested donation)($|\W)' then 'donation'
    when p_text ~ '\$[0-9]' then 'paid'
    else 'unknown' end
$$;

create or replace function private.submission_pacific_date(p_ts timestamptz) returns date
language sql stable security definer set search_path = '' as $$
  select (p_ts at time zone 'America/Los_Angeles')::date
$$;

create or replace function private.submission_weekly_dates(p_start date, p_weekdays int[], p_until date, p_excl date[], p_horizon_days int)
returns date[] language plpgsql stable security definer set search_path = '' as $$
declare v_d date := p_start; v_end date; v_out date[] := '{}'; v_w int; v_hit boolean;
begin
  v_end := least(coalesce(p_until, p_start + p_horizon_days), p_start + p_horizon_days);
  while v_d <= v_end loop
    v_w := extract(dow from v_d)::int;
    v_hit := v_w = any (p_weekdays) and not (v_d = any (coalesce(p_excl, '{}')));
    if v_hit then v_out := v_out || v_d; end if;
    v_d := v_d + 1;
  end loop;
  return v_out;
end $$;

create or replace function private.submission_resolve_venue(p_name text, p_area text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_town text; v_norm text;
begin
  select label into v_town from public.areas where slug = p_area;
  v_norm := private.normalize_title(p_name);
  select v.id into v_id from public.venues v where v.normalized_name = v_norm and v.town is not distinct from v_town limit 1;
  if v_id is not null then
    if p_area is not null then update public.venues set area = coalesce(area, p_area) where id = v_id and area is null; end if;
    return v_id;
  end if;
  insert into public.venues (name, normalized_name, town, area)
  values (p_name, v_norm, v_town, p_area) returning id into v_id;
  return v_id;
end $$;

create or replace function private.submission_build_times(
  p_date date, p_start text, p_end text, p_all_day boolean, p_end_next boolean)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_sa timestamptz; v_ea timestamptz; v_sd date; v_ed date; v_tk boolean := true;
begin
  if p_all_day then
    v_sd := p_date; v_ed := p_date + 1;
    v_sa := (p_date::timestamp at time zone 'America/Los_Angeles');
    v_ea := v_ed::timestamp at time zone 'America/Los_Angeles';
    v_tk := false;
  else
    v_sa := ((p_date::text || ' ' || coalesce(p_start, '00:00'))::timestamp at time zone 'America/Los_Angeles');
    v_ea := case when p_end is null then null else
      ((p_date + case when p_end_next or p_end < p_start then 1 else 0 end) + p_end::time)
      at time zone 'America/Los_Angeles' end;
    v_sd := null; v_ed := null;
  end if;
  return jsonb_build_object('starts_at', v_sa, 'ends_at', v_ea, 'start_date', v_sd, 'end_date', v_ed, 'time_known', v_tk, 'all_day', p_all_day);
end $$;

-- Adds the next dates of an approved ongoing series (a series with an end date gets all its dates at approval).
-- A takedown holds: no new date once the series is stopped, once a takedown hid any of its dates (undoing the takedown resumes it),
-- or once no published date is left from today on. Only days after series_extended_through are added, so a date that was hidden,
-- moved or merged never comes back.
create or replace function private.submission_extend_series() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  s record; sub private.organizer_submissions; v_dates date[]; v_d date; v_t jsonb; v_n int := 0; v_added int; v_eid uuid;
  v_today date := (private.submission_now() at time zone 'America/Los_Angeles')::date;
  v_horizon date := v_today + 90;
  v_region uuid := private.region_id();
  v_locked text[] := array['title','summary','starts_at','ends_at','all_day','start_date','end_date','time_known',
    'venue_id','categories','price_kind','price_min','price_max','age','organizer_url','ticket_url'];
  v_start text; v_end text; v_from date;
begin
  perform pg_advisory_xact_lock(7311046402);
  for s in select ser.* from public.series ser
            join private.organizer_submissions os on os.series_id = ser.id
           where ser.submission_id is not null and ser.stopped_at is null and os.status = 'approved'
             and os.recurrence_kind = 'weekly' and os.recurrence_until is null
             and exists (select 1 from public.events e where e.series_id = ser.id and e.merged_into is null
                          and e.status = 'published' and e.start_day >= v_today)
             and not exists (select 1 from public.events e where e.series_id = ser.id
                              and e.status in ('hidden', 'rejected') and e.reject_reason like 'takedown #%') loop
    select * into sub from private.organizer_submissions where id = s.submission_id;
    v_start := to_char(sub.starts_at at time zone 'America/Los_Angeles', 'HH24:MI');
    v_end := case when sub.ends_at is null then null else to_char(sub.ends_at at time zone 'America/Los_Angeles', 'HH24:MI') end;
    v_from := greatest(coalesce(sub.series_extended_through, sub.start_date + 90) + 1, v_today);
    continue when v_from > v_horizon;
    v_dates := private.submission_weekly_dates(
      v_from, array(select x::int from unnest(sub.recurrence_weekdays) x), null, sub.excluded_dates, v_horizon - v_from);
    foreach v_d in array v_dates loop
      v_t := private.submission_build_times(v_d, v_start, v_end, sub.all_day, sub.end_next_day);
      insert into public.events (region_id, title, summary, starts_at, ends_at, all_day, start_date, end_date, time_known,
          venue_id, area, price_kind, organizer_url, ticket_url, series_id, status, origin, status_by_admin, published_at,
          locked_fields, field_sources)
        select v_region, sub.title, e0.summary, (v_t->>'starts_at')::timestamptz, (v_t->>'ends_at')::timestamptz,
          (v_t->>'all_day')::boolean, (v_t->>'start_date')::date, (v_t->>'end_date')::date, (v_t->>'time_known')::boolean,
          e0.venue_id, e0.area, e0.price_kind, e0.organizer_url, e0.ticket_url, s.id, 'published', 'community', true,
          coalesce(e0.published_at, private.submission_now()), v_locked, e0.field_sources
          from public.events e0 where e0.series_id = s.id order by e0.created_at limit 1
        on conflict do nothing
        returning id into v_eid;
      get diagnostics v_added = row_count;
      if v_added > 0 and v_eid is not null then
        insert into public.event_categories (event_id, category)
        select v_eid, ec.category from public.event_categories ec
        where ec.event_id = (select e0.id from public.events e0 where e0.series_id = s.id order by e0.created_at limit 1)
        on conflict do nothing;
      end if;
      v_n := v_n + v_added;
    end loop;
    update private.organizer_submissions set series_extended_through = v_horizon where id = sub.id;
  end loop;
  return v_n;
end $$;

create or replace function private.submission_abuse_bump(p_ip bytea) returns text
language plpgsql security definer set search_path = '' as $$
declare
  st private.submission_settings; v_now timestamptz := private.submission_now();
  v_hour timestamptz := date_trunc('hour', v_now); v_day date := (v_now at time zone 'America/Los_Angeles')::date;
  a private.submission_abuse;
begin
  select * into st from private.submission_settings where id = true;
  select * into a from private.submission_abuse where ip_key = p_ip for update;
  if not found then
    insert into private.submission_abuse (ip_key, hour_start, hour_count, day_start, day_count)
    values (p_ip, v_hour, 1, v_day, 1);
    return 'ok';
  end if;
  if a.hour_start < v_hour then a.hour_start := v_hour; a.hour_count := 0; end if;
  if a.day_start < v_day then a.day_start := v_day; a.day_count := 0; end if;
  if a.hour_count >= st.ip_hour_cap or a.day_count >= st.ip_day_cap then return 'rate_limited'; end if;
  update private.submission_abuse set hour_start = a.hour_start, day_start = a.day_start,
    hour_count = a.hour_count + 1, day_count = a.day_count + 1, updated_at = v_now
   where ip_key = p_ip;
  return 'ok';
end $$;

-- =============================================================================
-- 3 service_role RPCs
-- =============================================================================
create or replace function public.svc_submission_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  st private.submission_settings; v_existing private.organizer_submissions; v_id uuid; v_status text;
  v_token text; v_hash bytea; v_media jsonb; v_el jsonb; v_slot int; v_opt boolean; v_sup boolean; v_ab text;
  v_global int; v_pending int; v_crid uuid; v_ip bytea; v_terms text; v_times jsonb;
  v_uploads jsonb := '[]'::jsonb; v_kind text; v_refresh boolean := coalesce((p->>'refresh_uploads')::boolean, false);
begin
  select * into st from private.submission_settings where id = true;
  if p is null or jsonb_typeof(p) <> 'object' then return jsonb_build_object('ok', false, 'code', 'invalid_input'); end if;
  p := jsonb_strip_nulls(p);
  v_crid := (p->>'client_request_id')::uuid;
  if v_crid is null then return jsonb_build_object('ok', false, 'code', 'invalid_input'); end if;
  perform pg_advisory_xact_lock(7311046401);
  select * into v_existing from private.organizer_submissions where client_request_id = v_crid for update;
  if found then
    if v_existing.status = 'uploading' and (v_refresh or coalesce((p->>'renew_existing')::boolean, false)) then
      if v_existing.created_at < private.submission_now() - interval '30 minutes' then
        return jsonb_build_object('ok', false, 'code', 'upload_expired');
      end if;
      v_token := encode(extensions.gen_random_bytes(16), 'hex');
      v_hash := extensions.digest(v_token, 'sha256');
      update private.organizer_submissions set finalize_token_hash = v_hash, updated_at = private.submission_now()
       where id = v_existing.id;
      select coalesce(jsonb_agg(jsonb_build_object('slot', m.slot, 'path', m.storage_path) order by m.slot), '[]'::jsonb)
        into v_uploads from private.submission_media m where m.submission_id = v_existing.id;
      return jsonb_build_object('ok', true, 'replay', true, 'submission_id', v_existing.id, 'status', v_existing.status,
                                'finalize_token', v_token, 'uploads', v_uploads);
    end if;
    return jsonb_build_object('ok', true, 'replay', true, 'submission_id', v_existing.id, 'status', v_existing.status);
  end if;
  -- Upload recovery is scoped to an existing request. It can never create a submission.
  if v_refresh then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  v_terms := p->>'terms_version';
  if v_terms is distinct from st.submission_terms_version then return jsonb_build_object('ok', false, 'code', 'terms_stale'); end if;
  begin v_ip := decode(p->>'ip_key', 'hex'); exception when others then return jsonb_build_object('ok', false, 'code', 'invalid_input'); end;
  if v_ip is null or octet_length(v_ip) <> 32 then return jsonb_build_object('ok', false, 'code', 'invalid_input'); end if;
  select count(*) into v_global from private.organizer_submissions where created_at > private.submission_now() - interval '10 minutes';
  if v_global >= st.global_cap_10m then return jsonb_build_object('ok', false, 'code', 'global_cap'); end if;
  select count(*) into v_pending from private.organizer_submissions where status in ('uploading', 'pending');
  if v_pending >= st.pending_cap then return jsonb_build_object('ok', false, 'code', 'pending_cap'); end if;
  v_ab := private.submission_abuse_bump(v_ip);
  if v_ab <> 'ok' then return jsonb_build_object('ok', false, 'code', 'rate_limited'); end if;
  v_kind := p->>'kind';
  if v_kind not in ('event', 'calendar') then return jsonb_build_object('ok', false, 'code', 'invalid_input'); end if;
  if nullif(btrim(p->>'organizer'),'') is null
    or coalesce(p->>'contact_email','') !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    or (v_kind = 'calendar' and nullif(p->>'calendar_url','') is null)
    or (nullif(p->>'calendar_url','') is not null and (p->>'calendar_permission')::boolean is distinct from true)
    or (v_kind = 'calendar' and jsonb_array_length(coalesce(p->'media','[]')) > 0)
  then return jsonb_build_object('ok',false,'code','invalid_input'); end if;
  if v_kind = 'event' then
    if nullif(btrim(p->>'venue_name'),'') is null or (p->>'start_date')::date is null
      or (not coalesce((p->>'all_day')::boolean,false) and nullif(p->>'start_time','') is null)
    then return jsonb_build_object('ok',false,'code','invalid_input'); end if;
    if (p->>'start_date')::date < private.submission_pacific_date(private.submission_now()) then
      return jsonb_build_object('ok', false, 'code', 'past_date');
    end if;
    if coalesce((p->>'weekly')::boolean,false) then
      if jsonb_array_length(coalesce(p->'weekdays','[]')) not between 1 and 7
        or exists(select 1 from jsonb_array_elements_text(p->'weekdays') d where d::int not between 0 and 6)
        or (p->>'until')::date < (p->>'start_date')::date or (p->>'until')::date > (p->>'start_date')::date + 180
        or exists(select 1 from jsonb_array_elements_text(coalesce(p->'excluded_dates','[]')) d
          where d::date < (p->>'start_date')::date or d::date > (p->>'until')::date
          or not (p->'weekdays' @> jsonb_build_array(extract(dow from d::date)::int)))
      then return jsonb_build_object('ok',false,'code','invalid_input'); end if;
      if p ? 'until' and cardinality(private.submission_weekly_dates((p->>'start_date')::date,
        array(select d::int from jsonb_array_elements_text(p->'weekdays') d),(p->>'until')::date,
        array(select d::date from jsonb_array_elements_text(coalesce(p->'excluded_dates','[]')) d),180)) not between 1 and 26
      then return jsonb_build_object('ok',false,'code','invalid_input'); end if;
    end if;
    v_times := private.submission_build_times((p->>'start_date')::date, p->>'start_time', p->>'end_time',
      coalesce((p->>'all_day')::boolean, false), coalesce((p->>'end_next_day')::boolean, false));
  else
    v_times := null;
  end if;
  v_opt := coalesce((private.submission_host_flags(p->>'event_url')->>'opt_out')::boolean, false)
        or coalesce((private.submission_host_flags(p->>'calendar_url')->>'opt_out')::boolean, false)
        or coalesce((private.submission_host_flags(p->>'ticket_url')->>'opt_out')::boolean, false);
  v_sup := coalesce((private.submission_host_flags(p->>'event_url')->>'suppression')::boolean, false)
        or coalesce((private.submission_host_flags(p->>'calendar_url')->>'suppression')::boolean, false)
        or coalesce((private.submission_host_flags(p->>'ticket_url')->>'suppression')::boolean, false);
  insert into private.organizer_submissions (
    client_request_id, kind, status, organization_name, submitter_email, title, description, venue_name, area,
    starts_at, ends_at, end_next_day, all_day, start_date, end_date, time_known, recurrence_kind, recurrence_weekdays, recurrence_until,
    excluded_dates, price_text, organizer_url, ticket_url, calendar_url, calendar_permission, terms_version,
    opt_out_match, suppression_match, rights_site_granted, rights_social_granted, rights_wording_version)
  values (
    v_crid, v_kind,
    case when p ? 'media' and jsonb_array_length(p->'media') > 0 then 'uploading' else 'pending' end,
    p->>'organizer', p->>'contact_email',
    case when v_kind = 'event' then p->>'title' end,
    p->>'description', p->>'venue_name', nullif(p->>'area', ''),
    (v_times->>'starts_at')::timestamptz, (v_times->>'ends_at')::timestamptz,
    case when coalesce((p->>'all_day')::boolean, false) then false else coalesce((p->>'end_next_day')::boolean, false) end,
    coalesce((p->>'all_day')::boolean, false),
    coalesce((v_times->>'start_date')::date, (p->>'start_date')::date),
    (v_times->>'end_date')::date,
    coalesce((v_times->>'time_known')::boolean, true),
    case when coalesce((p->>'weekly')::boolean, false) then 'weekly' else 'none' end,
    case when p ? 'weekdays' then array(select (x::text)::int from jsonb_array_elements(p->'weekdays') x) else null end,
    nullif(p->>'until', '')::date,
    coalesce(array(select (x::text)::date from jsonb_array_elements_text(coalesce(p->'excluded_dates', '[]'::jsonb)) x), '{}'),
    p->>'price', nullif(p->>'event_url', ''), nullif(p->>'ticket_url', ''), nullif(p->>'calendar_url', ''),
    (p->>'calendar_permission')::boolean, v_terms,
    v_opt, v_sup,
    coalesce((p->>'site_rights')::boolean, false), coalesce((p->>'social_rights')::boolean, false), st.rights_wording_version)
  returning id, status into v_id, v_status;
  if p ? 'media' and jsonb_array_length(p->'media') > 0 then
    if not coalesce((p->>'site_rights')::boolean, false) then
      raise exception 'site_rights_required' using errcode = '22023';
    end if;
    for v_el in select e from jsonb_array_elements(p->'media') e loop
      v_slot := (v_el->>'slot')::int;
      insert into private.submission_media (submission_id, slot, storage_path, declared_name, declared_mime, declared_bytes,
        rights_site_granted, rights_social_granted, rights_wording_version)
      values (v_id, v_slot, 'submission-uploads/' || v_id::text || '/' || v_slot::text,
        v_el->>'name', v_el->>'mime', (v_el->>'bytes')::int, true, coalesce((p->>'social_rights')::boolean, false),
        st.rights_wording_version);
      v_uploads := v_uploads || jsonb_build_object('slot', v_slot, 'path', 'submission-uploads/' || v_id::text || '/' || v_slot::text);
    end loop;
    v_token := encode(extensions.gen_random_bytes(16), 'hex');
    update private.organizer_submissions set finalize_token_hash = extensions.digest(v_token, 'sha256') where id = v_id;
    return jsonb_build_object('ok', true, 'submission_id', v_id, 'status', v_status, 'finalize_token', v_token, 'uploads', v_uploads);
  end if;
  perform private.submission_enqueue_notify(v_id);
  return jsonb_build_object('ok', true, 'submission_id', v_id, 'status', v_status);
exception when check_violation or not_null_violation or foreign_key_violation or invalid_text_representation
  or datetime_field_overflow or invalid_datetime_format or invalid_parameter_value then
  return jsonb_build_object('ok',false,'code','invalid_input');
end $$;

-- Confirm possession of the upload receipt before reading or decoding any objects.
create or replace function public.svc_submission_upload_slots(p_submission_id uuid, p_token text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select (select jsonb_agg(jsonb_build_object('slot',m.slot,'path',m.storage_path) order by m.slot)
          from private.submission_media m where m.submission_id=s.id)
  from private.organizer_submissions s where s.id=p_submission_id and s.status='uploading'
    and s.finalize_token_hash=extensions.digest(p_token,'sha256')
$$;

create or replace function public.svc_submission_media_verify(p_submission_id uuid, p_slot smallint, p_verified jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare m private.submission_media;
begin
  select * into m from private.submission_media where submission_id = p_submission_id and slot = p_slot for update;
  if not found or m.status not in ('reserved','uploaded') or m.declared_mime <> p_verified->>'mime'
     or m.declared_bytes <> (p_verified->>'bytes')::int then return false; end if;
  update private.submission_media set
    verified_mime = p_verified->>'mime', verified_bytes = (p_verified->>'bytes')::int,
    width = (p_verified->>'width')::int, height = (p_verified->>'height')::int,
    sha256 = decode(p_verified->>'sha256', 'hex'), status = 'uploaded'
  where id = m.id;
  return true;
end $$;

create or replace function public.svc_submission_finalize(p_submission_id uuid, p_finalize_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s private.organizer_submissions; v_tok bytea; v_n int; v_tot int;
begin
  select * into s from private.organizer_submissions where id = p_submission_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'invalid_input'); end if;
  if s.status <> 'uploading' then return jsonb_build_object('ok', false, 'code', 'not_uploading'); end if;
  v_tok := extensions.digest(p_finalize_token, 'sha256');
  if s.finalize_token_hash is distinct from v_tok then return jsonb_build_object('ok', false, 'code', 'bad_token'); end if;
  select count(*) filter (where status = 'uploaded'), count(*) into v_n, v_tot from private.submission_media where submission_id = s.id;
  if v_tot = 0 or v_n <> v_tot then return jsonb_build_object('ok', false, 'code', 'media_incomplete'); end if;
  if exists (select 1 from private.submission_media m where m.submission_id = s.id
              and (m.verified_mime is null or m.verified_bytes > 5242880)) then
    return jsonb_build_object('ok', false, 'code', 'media_invalid');
  end if;
  update private.organizer_submissions set status = 'pending', finalize_token_hash = null, updated_at = private.submission_now()
   where id = s.id;
  perform private.submission_enqueue_notify(s.id);
  return jsonb_build_object('ok', true, 'status', 'pending');
end $$;

create or replace function public.svc_submission_notify_claim(p_worker uuid, p_limit integer)
returns table (submission_id uuid, outbox_id uuid, idempotency_key text)
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := private.submission_now(); v_id uuid; v_lim int := greatest(1, least(coalesce(p_limit, 5), 20));
begin
  if p_worker is null then return; end if;
  for v_id in select o.id from private.submission_notify_outbox o
     where (o.status = 'queued' and o.next_attempt_at <= v_now)
        or (o.status = 'attempting' and o.lease_until < v_now)
        or (o.status = 'ambiguous' and o.next_attempt_at <= v_now and o.first_attempt_at is not null
            and v_now < o.first_attempt_at + interval '23 hours')
     order by o.next_attempt_at, o.id limit v_lim for update skip locked
  loop
    update private.submission_notify_outbox o set worker_token = p_worker, lease_until = v_now + interval '90 seconds',
      status = 'attempting', next_attempt_at = v_now
     where o.id = v_id
     returning o.submission_id, o.id, o.idempotency_key into submission_id, outbox_id, idempotency_key;
    return next;
  end loop;
end $$;

create or replace function public.svc_submission_notify_prepare(p_outbox_id uuid, p_worker uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o private.submission_notify_outbox; v_now timestamptz := private.submission_now();
begin
  if p_worker is null or p_outbox_id is null then return '{"go":false,"code":"lease"}'::jsonb; end if;
  select * into o from private.submission_notify_outbox where id = p_outbox_id for update;
  if not found or o.worker_token is distinct from p_worker or o.lease_until is null or o.lease_until <= v_now
     or o.status <> 'attempting' then
    return '{"go":false,"code":"lease"}'::jsonb;
  end if;
  if o.first_attempt_at is not null and v_now >= o.first_attempt_at + interval '23 hours' then
    update private.submission_notify_outbox set status = 'ambiguous', lease_until = null, worker_token = null,
      last_error_code = 'late' where id = o.id;
    return '{"go":false,"code":"late"}'::jsonb;
  end if;
  if not public.svc_nl_budget_reserve('report', o.idempotency_key) then
    update private.submission_notify_outbox set status = 'queued', lease_until = null, worker_token = null,
      next_attempt_at = v_now + interval '1 hour' where id = o.id;
    return '{"go":false,"code":"cap"}'::jsonb;
  end if;
  update private.submission_notify_outbox set attempts = attempts + 1,
    first_attempt_at = coalesce(first_attempt_at, v_now) where id = o.id;
  return (select jsonb_build_object('go',true,'submission_id',s.id,'idempotency_key',o.idempotency_key,'kind',s.kind,'title',coalesce(s.title, s.organization_name),'organizer',s.organization_name) from private.organizer_submissions s where s.id = o.submission_id);
end $$;

create or replace function public.svc_submission_notify_payload(p_submission_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('submission_id',s.id,'kind',s.kind,'title',coalesce(s.title, s.organization_name),'organizer',s.organization_name,
    'contact_email',s.submitter_email,'summary_lines',to_jsonb(array_remove(array[s.venue_name,s.start_date::text,s.calendar_url],null)))
  from private.organizer_submissions s where s.id = p_submission_id and s.contact_erased_at is null
$$;

create or replace function public.svc_submission_notify_mark(
  p_outbox_id uuid, p_worker uuid, p_result text, p_error text, p_retry_after_s integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  o private.submission_notify_outbox; v_now timestamptz := private.submission_now();
  v_backoff interval[] := array['1 minute','5 minutes','15 minutes','1 hour','4 hours']::interval[];
  v_err text := case when p_error ~ '^[a-z0-9_]{1,40}$' then p_error end;
  v_wait interval := make_interval(secs => greatest(0, least(coalesce(p_retry_after_s, 2), 60)));
  v_idx int;
begin
  if p_result not in ('sent', 'failed', 'ambiguous', 'rate_limited') then return; end if;
  select * into o from private.submission_notify_outbox where id = p_outbox_id for update;
  if not found or o.worker_token is distinct from p_worker then return; end if;
  if p_result = 'sent' or (p_result = 'ambiguous' and o.provider_accepted_at is not null) then
    update private.submission_notify_outbox set status = 'sent', sent_at = v_now, lease_until = null, worker_token = null,
      last_error_code = null, provider_accepted_at = coalesce(provider_accepted_at, v_now) where id = o.id;
  elsif p_result = 'failed' then
    update private.submission_notify_outbox set status = 'failed', lease_until = null, worker_token = null,
      last_error_code = coalesce(v_err, 'failed') where id = o.id;
  elsif p_result = 'ambiguous' then
    update private.submission_notify_outbox set status = 'ambiguous', lease_until = null, worker_token = null,
      last_error_code = coalesce(v_err, 'ambiguous') where id = o.id;
  else
    v_idx := least(greatest(o.attempts, 1), array_length(v_backoff, 1));
    if o.attempts >= array_length(v_backoff, 1)
       or (o.first_attempt_at is not null and v_now >= o.first_attempt_at + interval '24 hours') then
      update private.submission_notify_outbox set status = 'failed', lease_until = null, worker_token = null,
        last_error_code = coalesce(v_err, 'rate_limited') where id = o.id;
    else
      update private.submission_notify_outbox set status = 'queued',
        next_attempt_at = v_now + case
          when p_result = 'rate_limited' then v_wait
          else v_backoff[v_idx] end,
        lease_until = null, worker_token = null where id = o.id;
    end if;
  end if;
end $$;

create or replace function public.svc_submission_approve(p_submission_id uuid, p_body jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s private.organizer_submissions; v_series uuid; v_region uuid := private.region_id();
  v_summary text; v_cats text[]; v_venue uuid; v_locked text[] := array[
    'title','summary','starts_at','ends_at','all_day','start_date','end_date','time_known','venue_id','categories',
    'price_kind','price_min','price_max','age','organizer_url','ticket_url'];
  v_fs jsonb; v_pk text; v_dates date[]; v_d date; v_t jsonb; v_eid uuid; v_first uuid;
  v_start text; v_end text; v_horizon int;
begin
  perform pg_advisory_xact_lock(7311046402);
  select * into s from private.organizer_submissions where id = p_submission_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if s.status <> 'pending' or s.kind <> 'event' then return jsonb_build_object('ok', false, 'code', 'not_pending'); end if;
  if s.opt_out_match or s.suppression_match then return jsonb_build_object('ok', false, 'code', 'flags_pending'); end if;
  v_summary := p_body->>'summary';
  if v_summary is null or char_length(v_summary) not between 10 and 600 or v_summary ~ '[<>]' or private.has_blocked_term(v_summary) then
    return jsonb_build_object('ok', false, 'code', 'bad_summary');
  end if;
  v_cats := array(select c from jsonb_array_elements_text(coalesce(p_body->'categories', '["community"]'::jsonb)) c
                 join public.categories k on k.slug = c);
  if cardinality(v_cats) = 0 then v_cats := array['community']; end if;
  v_venue := private.submission_resolve_venue(coalesce(s.venue_name, 'TBA'), s.area);
  v_pk := private.submission_price_kind(s.price_text);
  v_fs := (select coalesce(jsonb_object_agg(k, 'admin'), '{}'::jsonb) from unnest(v_locked) k);
  v_start := to_char(s.starts_at at time zone 'America/Los_Angeles', 'HH24:MI');
  v_end := case when s.ends_at is null then null else to_char(s.ends_at at time zone 'America/Los_Angeles', 'HH24:MI') end;
  if s.recurrence_kind = 'weekly' then
    insert into public.series (source_id, submission_id, source_uid, title)
    values (null, s.id, s.id::text, s.title) returning id into v_series;
    v_horizon := case when s.recurrence_until is not null then 180 else 90 end;
    v_dates := private.submission_weekly_dates(
      s.start_date, array(select x::int from unnest(s.recurrence_weekdays) x),
      s.recurrence_until, s.excluded_dates, v_horizon);
    if s.recurrence_until is not null and cardinality(v_dates) > 26 then
      v_dates := v_dates[1:26];
    end if;
  else
    v_dates := array[s.start_date];
    v_series := null;
  end if;
  foreach v_d in array v_dates loop
    v_t := private.submission_build_times(v_d, v_start, v_end, s.all_day, s.end_next_day);
    insert into public.events (region_id, title, summary, starts_at, ends_at, all_day, start_date, end_date, time_known,
        venue_id, area, price_kind, organizer_url, ticket_url, series_id, status, origin, status_by_admin, published_at,
        locked_fields, field_sources)
      values (v_region, s.title, v_summary, (v_t->>'starts_at')::timestamptz, (v_t->>'ends_at')::timestamptz,
        s.all_day, (v_t->>'start_date')::date, (v_t->>'end_date')::date, (v_t->>'time_known')::boolean,
        v_venue, s.area, v_pk, s.organizer_url, coalesce(s.ticket_url, s.organizer_url), v_series,
        'published', 'community', true, private.submission_now(), v_locked, v_fs)
      returning id into v_eid;
    insert into public.event_categories (event_id, category) select v_eid, unnest(v_cats);
    v_first := coalesce(v_first, v_eid);
  end loop;
  if p_body ? 'media' and v_first is not null then
    insert into public.event_media (event_id, series_id, submission_media_id, public_path, width, height, alt_text, social_cleared)
    select v_first, v_series, m.id, x->>'public_path', (x->>'width')::int, (x->>'height')::int,
      nullif(x->>'alt_text', ''),
      (m.rights_site_granted and m.rights_social_granted)
      from jsonb_array_elements(p_body->'media') x
      join private.submission_media m on m.id = (x->>'submission_media_id')::uuid and m.submission_id = s.id and m.status in ('uploaded', 'approved')
     where x->>'public_path' ~ '^v1/';
    update private.submission_media m set status = 'approved'
     where m.submission_id = s.id and m.id in (select (x->>'submission_media_id')::uuid from jsonb_array_elements(p_body->'media') x);
  end if;
  update private.organizer_submissions set status = 'approved', series_id = v_series, resolved_at = private.submission_now(),
    series_extended_through = case when v_series is not null then coalesce(s.recurrence_until, s.start_date + v_horizon) end,
    updated_at = private.submission_now() where id = s.id;
  update private.submission_media set retain_original_until =
    case when status = 'approved' and rights_social_granted then
      coalesce(s.recurrence_until, (case when s.recurrence_kind = 'weekly' then s.start_date + 90 else s.start_date end))::timestamp
         at time zone 'America/Los_Angeles'
    else private.submission_now() end
    where submission_id = s.id;
  update private.submission_media set retain_original_until = retain_original_until + interval '30 days'
    where submission_id = s.id and rights_social_granted and status = 'approved';
  return jsonb_build_object('ok', true, 'status', 'approved', 'series_id', v_series, 'event_ids', array[v_first]);
end $$;

create or replace function public.svc_submission_decline(p_submission_id uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s private.organizer_submissions;
begin
  perform pg_advisory_xact_lock(7311046402);
  select * into s from private.organizer_submissions where id = p_submission_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if s.status <> 'pending' then return jsonb_build_object('ok', false, 'code', 'not_pending'); end if;
  update private.organizer_submissions set status = 'declined', resolution_note = p_note, resolved_at = private.submission_now(),
    updated_at = private.submission_now() where id = s.id;
  insert into private.submission_storage_jobs (bucket, object_path, reason)
  select 'submission-uploads', m.storage_path, 'declined_original' from private.submission_media m where m.submission_id = s.id
  on conflict do nothing;
  update private.submission_media set status = 'declined' where submission_id = s.id;
  return jsonb_build_object('ok', true, 'status', 'declined');
end $$;

create or replace function public.svc_submission_map_calendar(p_submission_id uuid, p_action text, p_source_slug text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s private.organizer_submissions; v_src uuid;
begin
  if p_action not in ('mapped_existing', 'queued_terms_review', 'declined') then
    return jsonb_build_object('ok', false, 'code', 'invalid_input');
  end if;
  select * into s from private.organizer_submissions where id = p_submission_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if s.calendar_url is null or s.calendar_permission is not true then return jsonb_build_object('ok',false,'code','no_calendar'); end if;
  if p_action = 'mapped_existing' then
    select id into v_src from public.sources where slug = p_source_slug and enabled and not opt_out;
    if v_src is null then return jsonb_build_object('ok', false, 'code', 'bad_source'); end if;
    update private.organizer_submissions set calendar_disposition = 'mapped_existing', mapped_source_id = v_src,
      updated_at = private.submission_now() where id = s.id;
  elsif p_action = 'queued_terms_review' then
    update private.organizer_submissions set calendar_disposition = 'queued_terms_review', updated_at = private.submission_now()
     where id = s.id;
  else
    update private.organizer_submissions set calendar_disposition = 'declined', updated_at = private.submission_now() where id = s.id;
  end if;
  if s.kind = 'calendar' and s.status in ('pending','mapped') then
    update private.organizer_submissions set status = case when p_action = 'declined' then 'declined' else 'mapped' end where id = s.id;
  end if;
  return jsonb_build_object('ok', true, 'calendar_disposition', p_action);
end $$;

-- Stop a series. p_remove_future also takes down every date from today on (past dates stay).
drop function if exists public.svc_submission_stop_series(uuid);
create or replace function public.svc_submission_stop_series(p_submission_id uuid, p_remove_future boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s private.organizer_submissions; e public.events; v_now timestamptz := private.submission_now(); v_n int := 0;
begin
  perform pg_advisory_xact_lock(7311046402);
  select * into s from private.organizer_submissions where id = p_submission_id for update;
  if not found or s.series_id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  update public.series set stopped_at = coalesce(stopped_at, v_now) where id = s.series_id and submission_id = p_submission_id;
  if p_remove_future is true then
    for e in select * from public.events x where x.series_id = s.series_id and x.merged_into is null and x.status = 'published'
                and x.start_day >= private.submission_pacific_date(v_now) order by x.id for update loop
      update public.events set status = 'hidden', status_by_admin = true, moderated_at = v_now where id = e.id;
      insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
        values (e.id, 'status', to_jsonb(e.status::text), '"hidden"'::jsonb, 'rule:submission_stop');
      v_n := v_n + 1;
    end loop;
  end if;
  update private.organizer_submissions set updated_at = v_now where id = s.id;
  return jsonb_build_object('ok', true, 'status', 'stopped', 'removed', v_n);
end $$;

create or replace function public.svc_submission_storage_claim(p_limit integer)
returns table (id uuid, bucket text, object_path text, reason text)
language plpgsql security definer set search_path = '' as $$
declare v_lim int := greatest(1, least(coalesce(p_limit, 10), 50)); v_id uuid;
begin
  for v_id in select j.id from private.submission_storage_jobs j where j.status in ('queued','attempting') and j.next_attempt_at <= private.submission_now()
             order by j.next_attempt_at limit v_lim for update skip locked
  loop
    update private.submission_storage_jobs j set status = 'attempting', next_attempt_at = now() + interval '5 minutes' where j.id = v_id
     returning j.id, j.bucket, j.object_path, j.reason into id, bucket, object_path, reason;
    return next;
  end loop;
end $$;

create or replace function public.svc_submission_storage_mark(p_id uuid, p_result text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_result not in ('done', 'failed') then return; end if;
  if p_result = 'done' then
    update private.submission_media m set status = 'purged' from private.submission_storage_jobs j
     where j.id = p_id and j.bucket = 'submission-uploads' and j.object_path = m.storage_path;
  end if;
  update private.submission_storage_jobs set status = case when p_result = 'failed' and attempts < 8 then 'queued' else p_result end, next_attempt_at = now() + interval '5 minutes', attempts = attempts + 1 where id = p_id;
end $$;

create or replace function public.svc_submission_sweep() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_abandon int; v_ext int;
begin
  update private.organizer_submissions set status = 'abandoned', finalize_token_hash = null, updated_at = private.submission_now()
   where status = 'uploading' and created_at < private.submission_now() - interval '2 hours 35 minutes';
  get diagnostics v_abandon = row_count;
  insert into private.submission_storage_jobs (bucket, object_path, reason)
  select 'submission-uploads', m.storage_path, 'abandoned_original' from private.submission_media m
   join private.organizer_submissions s on s.id = m.submission_id where s.status = 'abandoned'
  on conflict do nothing;
  insert into private.submission_storage_jobs (bucket, object_path, reason)
  select 'submission-uploads', m.storage_path, 'original_expired' from private.submission_media m
   where m.retain_original_until <= private.submission_now() and m.status <> 'purged'
  on conflict do nothing;
  -- A fingerprint is needed only while its hour or its Pacific day still counts toward a limit.
  delete from private.submission_abuse where day_start < private.submission_pacific_date(private.submission_now())
    and hour_start < date_trunc('hour', private.submission_now());
  v_ext := private.submission_extend_series();
  return jsonb_build_object('abandoned', v_abandon, 'extended', v_ext);
end $$;

-- Deletes one person's contact details on request (staff-only: no grants, run as postgres; docs/agents/submissions.md).
-- Without p_apply it only counts. Published events, their photos and their dates stay. Undecided entries are closed.
create or replace function private.submission_erase_contact(p_email text, p_apply boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_mail text := lower(btrim(p_email)); v_now timestamptz := private.submission_now(); v_ids uuid[]; v_out jsonb;
begin
  if v_mail is null or v_mail !~ '^[^[:space:]@]+@[^[:space:]@]+$' then raise exception 'invalid_input' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(7311046401);   -- no new entry and no staff decision while this runs
  perform pg_advisory_xact_lock(7311046402);
  perform 1 from private.organizer_submissions s where lower(s.submitter_email) = v_mail order by s.id for update;
  v_ids := array(select s.id from private.organizer_submissions s where lower(s.submitter_email) = v_mail);
  v_out := jsonb_build_object('applied', p_apply is true, 'entries', cardinality(v_ids),
    'undecided_closed', (select count(*) from private.organizer_submissions s where s.id = any (v_ids) and s.status in ('uploading', 'pending')),
    'published_kept', (select count(*) from private.organizer_submissions s where s.id = any (v_ids) and s.status = 'approved'),
    'uploads_deleted', (select count(*) from private.submission_media m where m.submission_id = any (v_ids) and m.status <> 'purged'),
    'mail_cancelled', (select count(*) from private.submission_notify_outbox o where o.submission_id = any (v_ids) and o.status <> 'sent'));
  if p_apply is not true then return v_out; end if;
  -- An unfinished upload can still arrive until its signed link expires, so its delete waits as long as the sweep does.
  insert into private.submission_storage_jobs (bucket, object_path, reason, next_attempt_at)
    select 'submission-uploads', m.storage_path, 'person_request',
           case when s.status = 'uploading' then greatest(v_now, s.created_at + interval '2 hours 35 minutes') else v_now end
      from private.submission_media m join private.organizer_submissions s on s.id = m.submission_id
     where s.id = any (v_ids) and m.status <> 'purged'
    on conflict do nothing;
  update private.submission_media set declared_name = 'erased' where submission_id = any (v_ids);
  delete from private.submission_notify_outbox where submission_id = any (v_ids);
  update private.organizer_submissions set
      status = case status when 'uploading' then 'abandoned' when 'pending' then 'declined' else status end,
      resolved_at = coalesce(resolved_at, v_now), finalize_token_hash = null, submitter_email = null, organization_name = null,
      description = null, resolution_note = null, contact_erased_at = v_now, updated_at = v_now
    where id = any (v_ids);
  return v_out;
end $$;

-- =============================================================================
-- 4 Admin RPCs
-- =============================================================================
create or replace function public.admin_submissions_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', s.id, 'kind', s.kind, 'status', s.status, 'title', coalesce(s.title, s.organization_name, 'Contact deleted on request'),
    'organizer', coalesce(s.organization_name, ''), 'created_at', s.created_at,
    'notify_status', (select o.status from private.submission_notify_outbox o where o.submission_id = s.id),
    'calendar_disposition', s.calendar_disposition) order by s.created_at desc)
    from private.organizer_submissions s), '[]'::jsonb);
end $$;

create or replace function public.admin_submission_detail(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s private.organizer_submissions;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into s from private.organizer_submissions where id = p_id;
  if not found then return '{"ok":false,"code":"not_found"}'::jsonb; end if;
  return jsonb_build_object(
    'id', s.id, 'kind', s.kind, 'status', s.status,
    'payload', jsonb_strip_nulls(jsonb_build_object(
      'title', s.title, 'description', s.description, 'venue_name', s.venue_name, 'area', s.area,
      'organizer', s.organization_name, 'contact_email', s.submitter_email, 'site_rights', s.rights_site_granted, 'social_rights', s.rights_social_granted, 'start_date', s.start_date, 'starts_at', s.starts_at, 'ends_at', s.ends_at,
      'end_next_day', s.end_next_day,
      'all_day', s.all_day, 'weekly', s.recurrence_kind = 'weekly', 'weekdays', s.recurrence_weekdays,
      'until', s.recurrence_until, 'excluded_dates', s.excluded_dates, 'price', s.price_text,
      'event_url', s.organizer_url, 'ticket_url', s.ticket_url, 'calendar_url', s.calendar_url,
      'calendar_permission', s.calendar_permission)),
    'media', coalesce((select jsonb_agg(jsonb_build_object(
      'id', m.id, 'path', m.storage_path, 'name', m.declared_name, 'type', coalesce(m.verified_mime, m.declared_mime),
      'size', coalesce(m.verified_bytes, m.declared_bytes), 'slot', m.slot, 'status', m.status) order by m.slot)
      from private.submission_media m where m.submission_id = s.id), '[]'::jsonb),
    'notify_status', (select o.status from private.submission_notify_outbox o where o.submission_id = s.id),
    'calendar_disposition', s.calendar_disposition,
    'contact_erased', s.contact_erased_at is not null,
    'series', (select jsonb_build_object('stopped', ser.stopped_at is not null, 'upcoming',
                 (select count(*) from public.events e where e.series_id = ser.id and e.merged_into is null and e.status = 'published'
                    and e.start_day >= private.submission_pacific_date(private.submission_now())))
                 from public.series ser where ser.id = s.series_id),
    'warnings', jsonb_build_object('opt_out_match', s.opt_out_match, 'suppression_match', s.suppression_match));
end $$;

create or replace function public.admin_retry_submission_notify(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o private.submission_notify_outbox;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into o from private.submission_notify_outbox where submission_id = p_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if o.status <> 'failed' then return jsonb_build_object('ok', false, 'code', 'not_failed'); end if;
  update private.submission_notify_outbox set status = 'queued', retry_epoch = o.retry_epoch + 1,
    idempotency_key = 'sub:' || p_id::text || ':v' || (o.retry_epoch + 1)::text,
    attempts = 0, first_attempt_at = null, provider_accepted_at = null, sent_at = null,
    next_attempt_at = private.submission_now(), last_error_code = null, lease_until = null, worker_token = null
  where submission_id = p_id;
  return jsonb_build_object('ok', true);
end $$;

-- =============================================================================
-- 5 Ingest isolation + event_media cascade + reads
-- =============================================================================
create or replace function private.cluster_and_publish(p_limit int) returns jsonb
language plpgsql set search_path = '' as $$
declare
  se public.source_events; src public.sources; best record; v_new uuid; v_area text; v_lat double precision; v_lng double precision;
  v_twin uuid; v_join uuid; v_vu uuid; v_vu_n int;   -- D1/D2: v_join, v_vu, v_vu_n
  v_changed boolean := false; v_processed int := 0; v_remaining int; v_region uuid := private.region_id();
begin
  perform pg_advisory_xact_lock(7311046001);   -- cluster drain lock (A5-2); held to commit, re-entrant inside one transaction
  for se in select * from public.source_events x where x.needs_cluster order by x.id limit least(greatest(coalesce(p_limit, 500), 1), 500)
              for update skip locked
  loop
    v_processed := v_processed + 1;
    select * into src from public.sources s where s.id = se.source_id;
    if src.trust = 'link_only' then
      update public.source_events set needs_cluster = false where id = se.id;
      continue;
    end if;
    if se.cluster_id is null then
      select v.area, v.lat, v.lng into v_area, v_lat, v_lng from public.venues v where v.id = se.venue_id;
      -- A12 begin: a TTUSD item joins only an exact-key twin (private.ttusd_twin); it never uses similarity or the 30-minute window.
      if src.slug like 'ttusd-%' then
        v_twin := private.ttusd_twin(se);
        if v_twin is not null then
          update public.source_events set cluster_id = v_twin where id = se.id;
          se.cluster_id := v_twin;
        else
            insert into public.events (region_id, title, summary, starts_at, ends_at, all_day, start_date, end_date, time_known, venue_id,
                area, price_kind, price_min, price_max, age, organizer_url, ticket_url, series_id, status, origin)
              values (v_region, se.title, 'Details on the organizer''s site.', se.starts_at, se.ends_at, se.all_day, se.start_date,
                      se.end_date, se.time_known, se.venue_id, v_area, se.price_kind, se.price_min, se.price_max, se.age, se.url,
                      se.ticket_url, se.series_id, 'pending', 'ingest')
              returning id into v_new;
            update public.source_events set cluster_id = v_new where id = se.id;
            se.cluster_id := v_new;
        end if;
      else
      -- A12 end
      select e.id, e.normalized_title, extensions.similarity(e.normalized_title, se.normalized_title) as sim into best
        from public.events e left join public.venues ev on ev.id = e.venue_id
       where e.merged_into is null and e.origin <> 'community' and e.start_day = se.start_day
         and ev.area is not distinct from v_area   -- D1: the venue's live area, not the event's cached copy (stale after a late geocode)
         and (e.venue_id = se.venue_id or private.dist_m(ev.lat, ev.lng, v_lat, v_lng) <= 150)
         and ((e.all_day and se.all_day) or abs(extract(epoch from e.starts_at - se.starts_at)) <= 1800)
         -- G1 (A1-P1): listed rows only, except a row a PERSON hid or rejected at the same venue with an identical title
         --   (newest status journal row admin:%), so a re-list of it stays hidden. Autopilot (rule:autopilot_*) and notice
         --   (rule:notice) hides, and rows at another venue within 150 m, never take the join.
         --   T2 (#193): or a takedown (rule:takedown_hide / rule:takedown_stop; never rule:takedown_undo).
         and (e.status in ('pending', 'published')
              or (e.status in ('hidden', 'rejected') and e.status_by_admin
                  and e.venue_id = se.venue_id and e.normalized_title = se.normalized_title
                  and (select (ec.decided_by like 'admin:%' or ec.decided_by in ('rule:takedown_hide', 'rule:takedown_stop'))
                         from public.event_changes ec where ec.event_id = e.id and ec.field = 'status'
                        order by ec.at desc, ec.id desc limit 1)))
         -- G2: never pair a negated title with a plain one ("No Live Music Tonight" / "Live Music"): no join, no card
         and private.dedupe_negated(e.normalized_title) = private.dedupe_negated(se.normalized_title)
       order by case when e.status in ('pending', 'published') and e.normalized_title = se.normalized_title then 0  -- G1 rank:
                     when e.status in ('hidden', 'rejected') then 1     -- the person-hidden identical title (arm above) beats
                     else 2 end,                                        -- any other listed neighbor
                sim desc, e.created_at, e.id limit 1;
      v_join := null;
      if found and (best.sim >= 0.6
                    or (private.token_contained(best.normalized_title, se.normalized_title)        -- G3: containment needs >= 3 words,
                        and least(private.word_count(best.normalized_title), private.word_count(se.normalized_title)) >= 3)) then  -- checked HERE only
        v_join := best.id;
      else
        -- D2 begin: venue-unknown join. When this copy or an existing event has no venue, the place rules above can never match.
        -- Same normalized title (>= 4 words), exact start, a listed live non-TTUSD event, and exactly one such event.
        select (array_agg(e.id order by e.id))[1], count(*) into v_vu, v_vu_n
          from public.events e
         where e.merged_into is null and e.origin <> 'community' and e.start_day = se.start_day
           and (se.venue_id is null or e.venue_id is null)
           and e.normalized_title = se.normalized_title
           and cardinality(regexp_split_to_array(btrim(se.normalized_title), '\s+')) >= 4
           and e.status in ('pending', 'published')
           and ((e.all_day and se.all_day and e.end_date is not distinct from se.end_date)
                or (not e.all_day and not se.all_day and e.starts_at = se.starts_at))
           and exists (select 1 from public.source_events z where z.cluster_id = e.id and z.source_status = 'live')
           and not exists (select 1 from public.source_events z join public.sources zs on zs.id = z.source_id
                            where z.cluster_id = e.id and zs.slug like 'ttusd-%');
        if v_vu_n = 1 then v_join := v_vu; end if;
        -- D2 end
      end if;
      if v_join is not null then
        update public.source_events set cluster_id = v_join where id = se.id;
        se.cluster_id := v_join;
      else
        insert into public.events (region_id, title, summary, starts_at, ends_at, all_day, start_date, end_date, time_known, venue_id,
            area, price_kind, price_min, price_max, age, organizer_url, ticket_url, series_id, status, origin)
          values (v_region, se.title, 'Details on the organizer''s site.', se.starts_at, se.ends_at, se.all_day, se.start_date,
                  se.end_date, se.time_known, se.venue_id, v_area, se.price_kind, se.price_min, se.price_max, se.age, se.url,
                  se.ticket_url, se.series_id, 'pending', 'ingest')
          returning id into v_new;
        update public.source_events set cluster_id = v_new where id = se.id;
        se.cluster_id := v_new;
        if best.id is not null and best.sim between 0.45 and 0.6 then
          insert into public.review_cards (kind, event_id, other_event_id, source_id, match)      -- G4: never stacks, never rolls back a drain
            values ('possible_duplicate', v_new, best.id, se.source_id, left('ingest · title ' || round(best.sim::numeric, 2), 80))
            on conflict do nothing;
        end if;
      end if;
      end if;   -- A12
    end if;
    v_changed := private.recompute_event(se.cluster_id) or v_changed;
    update public.source_events set needs_cluster = false where id = se.id;
  end loop;
  select count(*) into v_remaining from public.source_events x where x.needs_cluster;
  return jsonb_build_object('processed', v_processed, 'remaining', v_remaining, 'public_changed', v_changed);
end $$;

create or replace function private.events_media_cascade() returns trigger
language plpgsql set search_path = '' as $$
declare v_remaining int;
begin
  if tg_op = 'UPDATE' and new.status in ('hidden', 'rejected') and old.status is distinct from new.status then
    if new.series_id is not null then
      select count(*) into v_remaining from public.events e
       where e.series_id = new.series_id and e.merged_into is null and e.status = 'published' and e.id <> new.id
         and e.start_day >= private.submission_pacific_date(private.submission_now());   -- past dates do not keep the photos
      if v_remaining > 0 then return new; end if;
      with gone as (
        update public.event_media em set status = 'removed'
         where em.series_id = new.series_id and em.status = 'active'
         returning em.public_path
      )
      insert into private.submission_storage_jobs (bucket, object_path, reason)
      select 'event-media', g.public_path, 'event_removed' from gone g on conflict do nothing;
    else
      with gone as (
        update public.event_media em set status = 'removed'
         where em.event_id = new.id and em.status = 'active'
         returning em.public_path
      )
      insert into private.submission_storage_jobs (bucket, object_path, reason)
      select 'event-media', g.public_path, 'event_removed' from gone g on conflict do nothing;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists events_media_cascade on public.events;
create trigger events_media_cascade after update of status on public.events
  for each row execute function private.events_media_cascade();

create or replace function private.event_primary_image(p_event uuid) returns text
language sql stable security definer set search_path = '' as $$
  select em.public_path from public.event_media em join public.events e on e.id = em.event_id
   where em.event_id = p_event and em.status = 'active' and e.status = 'published'
   order by em.approved_at limit 1
$$;

-- Organizer media is queried separately on event details; preserve the existing catalog contract.

create or replace function private.run_submission_sweep() returns void
language plpgsql security definer set search_path = '' as $$
declare _j jsonb;
begin
  _j := public.svc_submission_sweep();
  raise notice 'submission_sweep %', _j;
end $$;

select cron.unschedule(jobid) from cron.job where jobname = 'tv-submission-sweep';
select cron.schedule('tv-submission-sweep', '15 * * * *', $$select private.run_submission_sweep()$$);

-- =============================================================================
-- 6 Grants (cumulative allowlist tail)
-- =============================================================================
revoke all on all tables    in schema public, private from service_role;
revoke all on all sequences in schema public, private from service_role;
revoke execute on all functions in schema public  from public, anon, authenticated, service_role;
revoke execute on all functions in schema private from public, anon, authenticated, service_role;

grant execute on function public.svc_ingest_nonce(text) to service_role;
grant execute on function public.svc_issue_run_grants() to service_role;
grant execute on function public.svc_ingest_batch(text, jsonb, jsonb) to service_role;
grant execute on function public.svc_set_venue_geocode(uuid, double precision, double precision, text) to service_role;
grant execute on function public.svc_cluster_and_publish(integer) to service_role;
grant execute on function public.svc_weekly_report() to service_role;
grant execute on function public.svc_manual_grant(text) to service_role;
grant execute on function public.svc_manual_grant_requested(text) to service_role;
grant execute on function public.svc_autopilot_claim(bigint) to service_role;
grant execute on function public.svc_autopilot_mark(bigint, text, text) to service_role;
grant execute on function public.svc_autopilot_state() to service_role;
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
grant execute on function public.svc_takedown_ack_claim(bigint) to service_role;
grant execute on function public.svc_takedown_ack_mark(bigint, text, text) to service_role;
grant execute on function public.svc_takedown_ack_event(text, text, uuid, text) to service_role;
grant execute on function public.svc_submission_create(jsonb) to service_role;
grant execute on function public.svc_submission_upload_slots(uuid,text) to service_role;
grant execute on function public.svc_submission_media_verify(uuid, smallint, jsonb) to service_role;
grant execute on function public.svc_submission_finalize(uuid, text) to service_role;
grant execute on function public.svc_submission_notify_claim(uuid, integer) to service_role;
grant execute on function public.svc_submission_notify_payload(uuid) to service_role;
grant execute on function public.svc_submission_notify_prepare(uuid, uuid) to service_role;
grant execute on function public.svc_submission_notify_mark(uuid, uuid, text, text, integer) to service_role;
grant execute on function public.svc_submission_approve(uuid, jsonb) to service_role;
grant execute on function public.svc_submission_decline(uuid, text) to service_role;
grant execute on function public.svc_submission_map_calendar(uuid, text, text) to service_role;
grant execute on function public.svc_submission_stop_series(uuid, boolean) to service_role;
grant execute on function public.svc_submission_storage_claim(integer) to service_role;
grant execute on function public.svc_submission_storage_mark(uuid, text) to service_role;
grant execute on function public.svc_submission_sweep() to service_role;

grant execute on function public.admin_owner_minutes_7d() to authenticated;
grant execute on function public.list_event_pages() to anon, authenticated;
grant execute on function public.api_events_v1(text, text, integer, date, date, text[], text[], integer, text) to anon, authenticated;
grant execute on function public.admin_set_force_due(text, boolean) to authenticated;
grant execute on function public.admin_set_read_request(text, boolean) to authenticated;
grant execute on function public.admin_jobs(integer) to authenticated;
grant execute on function public.public_nl_enroll_open() to anon, authenticated;
grant execute on function public.public_nl_next_sends() to anon, authenticated;
grant execute on function public.public_nl_latest_picks() to anon, authenticated;
grant execute on function public.admin_nl_stats() to authenticated;
grant execute on function public.admin_unmerge_event(uuid) to authenticated;
grant execute on function public.admin_forget_not_duplicate(uuid, uuid) to authenticated;
grant execute on function public.list_regular_nights() to anon, authenticated;
grant execute on function public.admin_nl_overview(boolean) to authenticated;
grant execute on function public.admin_nl_subscribers(text, text, boolean, text, integer) to authenticated;
grant execute on function public.admin_nl_remove(uuid) to authenticated;
grant execute on function public.admin_nl_issues(boolean, text, integer) to authenticated;
grant execute on function public.admin_nl_issue(text) to authenticated;
grant execute on function public.admin_nl_health() to authenticated;
grant execute on function public.admin_submissions_list() to authenticated;
grant execute on function public.admin_submission_detail(uuid) to authenticated;
grant execute on function public.admin_retry_submission_notify(uuid) to authenticated;
grant execute on function public.list_sources_public() to anon, authenticated;
grant execute on function public.list_events(integer) to anon, authenticated;
grant execute on function public.admin_whoami() to authenticated;
grant execute on function public.admin_list_sources() to authenticated;
grant execute on function public.admin_set_source_enabled(text, boolean) to authenticated;
grant execute on function public.admin_set_source_trust(text, text) to authenticated;
grant execute on function public.admin_merge_events(uuid, uuid) to authenticated;
grant execute on function public.admin_add_suppression(text, text, text) to authenticated;
grant execute on function public.admin_card_open(uuid) to authenticated;
grant execute on function public.admin_decide_card(uuid, text, text, integer) to authenticated;
grant execute on function public.admin_queue(text, integer) to authenticated;
grant execute on function public.admin_set_event_status(uuid, text, text) to authenticated;
grant execute on function public.admin_unlock_field(uuid, text) to authenticated;
grant execute on function public.admin_update_event(uuid, jsonb) to authenticated;
grant execute on function public.admin_log_activity(text, integer) to authenticated;
grant execute on function public.admin_source_health() to authenticated;