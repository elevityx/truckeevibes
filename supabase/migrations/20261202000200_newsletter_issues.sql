-- Newsletter N2 curation (Spec_Newsletter r4.2 §5, §6.3, §9; Amendments N2a-1 §16.12, N2a-2 §16.14). Issue tables, schedule columns, selection,
-- owner operations, lock, projection and the tv-newsletter cron runner. Idempotent (§0 rule 5).
alter table private.nl_settings
  add column if not exists weekly_send_time time not null default time '18:00',
  add column if not exists weekly_lock_lead interval not null default interval '1 hour',
  add column if not exists weekly_draft_lead interval not null default interval '37 hours 30 minutes',
  add column if not exists weekly_cutoff interval not null default interval '4 hours',
  add column if not exists weekly_fb_send interval not null default interval '13 hours',
  add column if not exists weekly_fb_lock_lead interval not null default interval '30 minutes',
  add column if not exists weekly_fb_cutoff interval not null default interval '4 hours',
  add column if not exists monthly_send_time time not null default time '18:00',
  add column if not exists monthly_draft_lead interval not null default interval '61 hours 30 minutes',
  add column if not exists monthly_lock_lead interval not null default interval '1 hour',
  add column if not exists monthly_cutoff interval not null default interval '5 hours',
  add column if not exists monthly_fb_send interval not null default interval '18 hours',
  add column if not exists monthly_fb_lock_lead interval not null default interval '30 minutes',
  add column if not exists monthly_fb_cutoff interval not null default interval '4 hours',
  add column if not exists min_spacing interval not null default interval '4 hours';
alter table private.nl_worker add column if not exists issues_retention_day date null;

create table if not exists private.nl_issues (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('weekly','monthly')),
  code text not null unique check (code ~ '^(W-\d{4}-\d{2}-\d{2}|M-\d{4}-\d{2})(-R\d{1,2})?$'),
  rehearsal boolean not null default false,
  check (rehearsal = (code ~ '-R\d{1,2}$')),
  period_start date not null,
  period_end date not null check (period_end > period_start),
  draft_at timestamptz not null,
  stage text not null default 'primary' check (stage in ('primary','fallback')),
  lock_at timestamptz not null,
  send_at timestamptz not null,
  cutoff_at timestamptz not null,
  fb_lock_at timestamptz not null,
  fb_send_at timestamptz not null,
  fb_cutoff_at timestamptz not null,
  status text not null default 'planned' check (status in ('planned','proposed','locked','sending','sent','skipped')),
  skip_reason text null check (skip_reason in ('thin','no_sweep','owner_skip','send_off','late','owner_not_ok',
                                               'content_gate','no_audience','none_delivered')),
  revision int not null default 0,
  owner_ok_revision int null,
  locked_at timestamptz null,
  fresh_ratio numeric(4,3) null,
  first_attempt_at timestamptz null,
  intro text null check (char_length(intro) <= 280),
  materialized_at timestamptz null,
  counts jsonb not null default '{}');
create unique index if not exists nl_issues_ordinary_uq on private.nl_issues (kind, period_start) where not rehearsal;

create table if not exists private.nl_picks (
  issue_id uuid not null references private.nl_issues(id) on delete cascade,
  event_id uuid not null references public.events(id),
  letter char(1) not null check (letter ~ '^[A-L]$'),
  rank smallint not null,
  line text not null check (char_length(line) between 10 and 160 and line !~ '[<>]' and line !~* '(https?://|www\.)'),
  chosen_by text not null check (chosen_by in ('sql','autopilot','owner')),
  content_class text not null check (content_class in ('editorial','sponsored')),
  line_by text not null default 'sql' check (line_by in ('sql','autopilot','owner')),
  headline boolean not null default false,
  score int not null,
  reason text not null check (char_length(reason) <= 300),
  primary key (issue_id, event_id),
  unique (issue_id, letter));

create table if not exists private.nl_pick_exclusions (
  issue_id uuid references private.nl_issues(id) on delete cascade,
  event_id uuid not null,
  at timestamptz not null default now(),
  primary key (issue_id, event_id));

create table if not exists private.nl_owner_buzz (
  issue_id uuid references private.nl_issues(id) on delete cascade,
  event_id uuid not null references public.events(id),
  note text not null check (char_length(note) between 1 and 80 and note !~ '[<>]'),
  at timestamptz not null default now(),
  primary key (issue_id, event_id));

create table if not exists private.nl_pick_journal (
  id bigint generated always as identity primary key,
  issue_id uuid not null,
  revision int not null,
  op text not null check (op ~ '^[a-z_]{2,20}$'),
  event_id uuid null,
  by text not null check (by in ('sql','autopilot','owner')),
  at timestamptz not null default now());

create table if not exists private.nl_lock_snapshots (
  issue_id uuid primary key references private.nl_issues(id) on delete cascade,
  revision int not null,
  picks jsonb not null,
  locked_at timestamptz not null);

create table if not exists private.nl_sent_snapshots (
  issue_id uuid primary key references private.nl_issues(id) on delete cascade,
  view jsonb not null,
  removed jsonb not null default '[]',
  materialized_at timestamptz not null,
  finalized_at timestamptz null);

alter table private.nl_issues enable row level security; alter table private.nl_issues force row level security;
alter table private.nl_picks enable row level security; alter table private.nl_picks force row level security;
alter table private.nl_pick_exclusions enable row level security; alter table private.nl_pick_exclusions force row level security;
alter table private.nl_owner_buzz enable row level security; alter table private.nl_owner_buzz force row level security;
alter table private.nl_pick_journal enable row level security; alter table private.nl_pick_journal force row level security;
alter table private.nl_lock_snapshots enable row level security; alter table private.nl_lock_snapshots force row level security;
alter table private.nl_sent_snapshots enable row level security; alter table private.nl_sent_snapshots force row level security;

create or replace function private.nl_pick_journal_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('nl.retention', true), '') = 'on' then return old; end if;
  raise exception 'nl_pick_journal_append_only' using errcode = '55000';
end $$;
drop trigger if exists nl_pick_journal_append_only on private.nl_pick_journal;
create trigger nl_pick_journal_append_only before update or delete on private.nl_pick_journal
  for each row execute function private.nl_pick_journal_guard();
drop trigger if exists nl_pick_journal_no_truncate on private.nl_pick_journal;
create trigger nl_pick_journal_no_truncate before truncate on private.nl_pick_journal
  for each statement execute function private.nl_pick_journal_guard();
-- 3 Issue time helpers
create or replace function private.nl_at(p_d date, p_t time) returns timestamptz
language sql immutable security definer set search_path = '' as $$
  select (p_d + p_t) at time zone 'America/Los_Angeles'
$$;

create or replace function private.nl_issue_effective_lock(i private.nl_issues) returns timestamptz
language sql immutable security definer set search_path = '' as $$
  select case when i.stage = 'primary' then i.lock_at else i.fb_lock_at end
$$;
create or replace function private.nl_issue_effective_send(i private.nl_issues) returns timestamptz
language sql immutable security definer set search_path = '' as $$
  select case when i.stage = 'primary' then i.send_at else i.fb_send_at end
$$;
create or replace function private.nl_issue_effective_cutoff(i private.nl_issues) returns timestamptz
language sql immutable security definer set search_path = '' as $$
  select case when i.stage = 'primary' then i.cutoff_at else i.fb_cutoff_at end
$$;

create or replace function private.nl_month_send_wednesday(p_first date) returns date
language sql immutable security definer set search_path = '' as $$
  select d::date from generate_series(p_first - interval '8 days', p_first - interval '29 days', interval '-1 day') g(d)
   where extract(dow from g.d::date) = 3
   order by g.d desc limit 1
$$;

create or replace function private.nl_week_issue_times(s private.nl_settings, p_monday date)
returns table (draft_at timestamptz, lock_at timestamptz, send_at timestamptz, cutoff_at timestamptz,
               fb_lock_at timestamptz, fb_send_at timestamptz, fb_cutoff_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with x as (
    select private.nl_at(p_monday - 1, s.weekly_send_time) as send_at)
  select x.send_at - s.weekly_draft_lead, x.send_at - s.weekly_lock_lead, x.send_at, x.send_at + s.weekly_cutoff,
         x.send_at + s.weekly_fb_send - s.weekly_fb_lock_lead,
         x.send_at + s.weekly_fb_send,
         x.send_at + s.weekly_fb_send + s.weekly_fb_cutoff
    from x
$$;

create or replace function private.nl_month_issue_times(s private.nl_settings, p_first date)
returns table (draft_at timestamptz, lock_at timestamptz, send_at timestamptz, cutoff_at timestamptz,
               fb_lock_at timestamptz, fb_send_at timestamptz, fb_cutoff_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with w as (select private.nl_month_send_wednesday(p_first) as wed),
       x as (select private.nl_at((select wed from w), s.monthly_send_time) as send_at)
  select x.send_at - s.monthly_draft_lead, x.send_at - s.monthly_lock_lead, x.send_at, x.send_at + s.monthly_cutoff,
         x.send_at + s.monthly_fb_send - s.monthly_fb_lock_lead,
         x.send_at + s.monthly_fb_send,
         x.send_at + s.monthly_fb_send + s.monthly_fb_cutoff
    from x
$$;

create or replace function private.nl_plan_issues() returns void
language plpgsql security definer set search_path = '' as $$
declare
  s private.nl_settings; t0 date; t1 date; d date; m date; t record; v_send date;
begin
  lock table private.nl_issues in row exclusive mode;
  select * into s from private.nl_settings where id = 1;
  if not found then return; end if;
  t0 := (private.nl_now() at time zone 'America/Los_Angeles')::date;
  t1 := t0 + 34;
  for d in select g::date from generate_series(t0, t1, interval '1 day') g(d) where extract(dow from g.d) = 1 loop
    select * into t from private.nl_week_issue_times(s, d);
    insert into private.nl_issues (kind, code, rehearsal, period_start, period_end,
      draft_at, lock_at, send_at, cutoff_at, fb_lock_at, fb_send_at, fb_cutoff_at)
    values ('weekly', 'W-' || d::text, false, d, d + 7, t.draft_at, t.lock_at, t.send_at, t.cutoff_at,
            t.fb_lock_at, t.fb_send_at, t.fb_cutoff_at)
    on conflict (kind, period_start) where not rehearsal do nothing;
  end loop;
  for m in select distinct date_trunc('month', g.d)::date as first
             from generate_series(t0::timestamptz, (t1 + 40)::timestamptz, interval '1 day') g(d)
             where private.nl_month_send_wednesday(date_trunc('month', g.d)::date) between t0 and t1 loop
    select * into t from private.nl_month_issue_times(s, m);
    insert into private.nl_issues (kind, code, rehearsal, period_start, period_end,
      draft_at, lock_at, send_at, cutoff_at, fb_lock_at, fb_send_at, fb_cutoff_at)
    values ('monthly', 'M-' || to_char(m, 'YYYY-MM'), false, m, (m + interval '1 month')::date,
            t.draft_at, t.lock_at, t.send_at, t.cutoff_at, t.fb_lock_at, t.fb_send_at, t.fb_cutoff_at)
    on conflict (kind, period_start) where not rehearsal do nothing;
  end loop;
end $$;

create or replace function private.nl_settings_from_json(p jsonb) returns private.nl_settings
language plpgsql security definer set search_path = '' as $$
declare s private.nl_settings; k text; v jsonb;
begin
  select * into s from private.nl_settings where id = 1;
  if p is null then return s; end if;
  for k, v in select key, value from jsonb_each(p) loop
    case k
      when 'weekly_send_time' then s.weekly_send_time := (v #>> '{}')::time;
      when 'weekly_lock_lead' then s.weekly_lock_lead := (v #>> '{}')::interval;
      when 'weekly_draft_lead' then s.weekly_draft_lead := (v #>> '{}')::interval;
      when 'weekly_cutoff' then s.weekly_cutoff := (v #>> '{}')::interval;
      when 'weekly_fb_send' then s.weekly_fb_send := (v #>> '{}')::interval;
      when 'weekly_fb_lock_lead' then s.weekly_fb_lock_lead := (v #>> '{}')::interval;
      when 'weekly_fb_cutoff' then s.weekly_fb_cutoff := (v #>> '{}')::interval;
      when 'monthly_send_time' then s.monthly_send_time := (v #>> '{}')::time;
      when 'monthly_draft_lead' then s.monthly_draft_lead := (v #>> '{}')::interval;
      when 'monthly_lock_lead' then s.monthly_lock_lead := (v #>> '{}')::interval;
      when 'monthly_cutoff' then s.monthly_cutoff := (v #>> '{}')::interval;
      when 'monthly_fb_send' then s.monthly_fb_send := (v #>> '{}')::interval;
      when 'monthly_fb_lock_lead' then s.monthly_fb_lock_lead := (v #>> '{}')::interval;
      when 'monthly_fb_cutoff' then s.monthly_fb_cutoff := (v #>> '{}')::interval;
      when 'min_spacing' then s.min_spacing := (v #>> '{}')::interval;
      else null;
    end case;
  end loop;
  return s;
end $$;

-- Send windows of a schedule: every Monday's weekly issue and every month whose send Wednesday falls in [p_from, p_from + p_days].
create or replace function private.nl_schedule_windows(p_settings private.nl_settings, p_from date, p_days int)
returns table(kind text, stage text, period_start date, w_start timestamptz, w_end timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare d date; m date; t record; i int := 0;
begin
  while i < p_days loop
    d := p_from + i;
    if extract(dow from d) = 1 then
      select * into t from private.nl_week_issue_times(p_settings, d);
      kind := 'weekly'; period_start := d;
      stage := 'primary'; w_start := t.send_at; w_end := t.cutoff_at; return next;
      stage := 'fallback'; w_start := t.fb_send_at; w_end := t.fb_cutoff_at; return next;
    end if;
    i := i + 1;
  end loop;
  m := date_trunc('month', p_from)::date;
  for i in 0..14 loop
    if private.nl_month_send_wednesday(m) between p_from and p_from + p_days then
      select * into t from private.nl_month_issue_times(p_settings, m);
      kind := 'monthly'; period_start := m;
      stage := 'primary'; w_start := t.send_at; w_end := t.cutoff_at; return next;
      stage := 'fallback'; w_start := t.fb_send_at; w_end := t.fb_cutoff_at; return next;
    end if;
    m := (m + interval '1 month')::date;
  end loop;
end $$;

-- Collision check (§5.1). p_settings: the settings delta; p_extra: retained issues as {kind, period_start, w_start, w_end}
-- (w_start/w_end null = the period is retained but contributes no window). The generated 400-day windows skip retained periods
-- (nl_plan_issues never regenerates them). Only windows of different kinds are compared: a weekly and a monthly window
-- collide when they overlap or their gap is below min_spacing (exactly min_spacing is fine). Windows are materialized once.
create or replace function private.nl_schedule_ok(p_settings jsonb, p_extra jsonb default '[]'::jsonb) returns text
language plpgsql stable security definer set search_path = '' as $$
declare s private.nl_settings; v_from date := (private.nl_now() at time zone 'America/Los_Angeles')::date; v_hit boolean;
begin
  s := private.nl_settings_from_json(coalesce(p_settings, '{}'::jsonb));
  with ret as (
    select x.kind, x.period_start, x.w_start, x.w_end
      from jsonb_to_recordset(case when jsonb_typeof(p_extra) = 'array' then p_extra else '[]'::jsonb end)
           as x(kind text, period_start date, w_start timestamptz, w_end timestamptz)),
  gen as (
    select w.kind, w.w_start, w.w_end from private.nl_schedule_windows(s, v_from, 400) w
     where not exists (select 1 from ret r where r.kind = w.kind and r.period_start = w.period_start)),
  allw as materialized (
    select r.kind, r.w_start, r.w_end from ret r where r.w_start is not null
    union all select g.kind, g.w_start, g.w_end from gen g)
  select exists (
    select 1 from allw a join allw b on a.kind = 'weekly' and b.kind = 'monthly'
     where a.w_start < b.w_end + s.min_spacing and b.w_start < a.w_end + s.min_spacing) into v_hit;
  return case when v_hit then 'collision' end;
end $$;

create or replace function private.nl_eligible_sources() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select s.id from public.sources s
   where s.enabled and not s.opt_out and s.trust <> 'link_only' and not s.manual_only
     and s.ingest_disposition in ('permitted','official_api_only')
     and s.terms_recheck_at > private.nl_now()
     and cardinality(s.allowed_methods) > 0
$$;

-- §5.4: each eligible source's latest ok/not_modified run at or before p_at (a later run never hides it).
create or replace function private.nl_fresh(p_at timestamptz) returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare n int; ok int; swept boolean;
begin
  select count(*)::int,
         (count(*) filter (where lr.fin > p_at - private.cadence_interval(s.cadence) - interval '1 hour'))::int,
         coalesce(bool_or(lr.fin > p_at - interval '4 hours'), false)
    into n, ok, swept
    from public.sources s
    left join lateral (
      select max(r.finished_at) as fin from public.source_runs r
       where r.source_id = s.id and r.status in ('ok','not_modified') and r.finished_at <= p_at) lr on true
   where s.id in (select private.nl_eligible_sources());
  if n = 0 then return null; end if;
  if not swept then return 0; end if;
  return ok::numeric / n::numeric;
end $$;

-- Content rules shared by blurb lines (10–160 chars) and owner buzz notes (1–80 chars).
create or replace function private.nl_text_ok(t text) returns boolean
language sql immutable security definer set search_path = '' as $$
  select t is not null
     and t !~ '[<>]' and t !~* '(https?://|www\.)'
     and t !~* '\m(sale|discount|promo ?code|sponsored|buy now|deals?|coupon)\M'
     and t !~* '% off' and t !~ '!!' and t <> upper(t)
$$;

create or replace function private.nl_line_ok(t text) returns boolean
language sql immutable security definer set search_path = '' as $$
  select t is not null and char_length(t) between 10 and 160 and private.nl_text_ok(t)
$$;

create or replace function private.nl_note_ok(t text) returns boolean
language sql immutable security definer set search_path = '' as $$
  select t is not null and char_length(t) between 1 and 80 and private.nl_text_ok(t)
$$;

create or replace function private.nl_template_line(p_event_id uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare e public.events; vname text; alabel text; dy text; tm text; line text;
begin
  select * into e from public.events where id = p_event_id;
  if not found then return 'Event details TBA.'; end if;
  dy := to_char(e.starts_at at time zone 'America/Los_Angeles', 'Dy');
  if e.all_day then tm := 'all day'; elsif e.time_known then
    tm := to_char(e.starts_at at time zone 'America/Los_Angeles', 'FMhh12:MIam');
  else tm := ''; end if;
  select v.name into vname from public.venues v where v.id = e.venue_id;
  select coalesce(a.label, 'North Lake Tahoe') into alabel from public.areas a where a.slug = e.area;
  alabel := coalesce(alabel, 'North Lake Tahoe');
  if vname is not null and e.time_known and not e.all_day then
    line := dy || ' ' || tm || ' at ' || vname || ', ' || alabel || '.';
  elsif vname is not null and e.all_day then
    line := dy || ' all day at ' || vname || ', ' || alabel || '.';
  elsif e.time_known and not e.all_day then
    line := dy || ' ' || tm || ', ' || alabel || '.';
  else
    line := dy || ' event in ' || alabel || '.';
  end if;
  if char_length(line) < 10 then line := rpad(line, 10, '.'); end if;
  if char_length(line) > 160 then line := left(line, 157) || '...'; end if;
  return line;
end $$;

create or replace function private.nl_score_reason(p_event_id uuid, p_base int, p_buzz int) returns text
language plpgsql stable security definer set search_path = '' as $$
declare parts text[] := '{}'; e public.events; r text;
begin
  select * into e from public.events where id = p_event_id;
  if not found then return 'base ' || p_base::text; end if;
  if e.featured then parts := array_append(parts, 'feat 50'); end if;
  if (select count(distinct se.source_id) from public.source_events se where se.cluster_id = e.id) >= 2 then
    parts := array_append(parts, 'corr 20'); end if;
  if (e.series_id is null or e.featured) and not (e.title ~* '\m(trivia|story ?time|storytime|open mic|lessons?|class)\M' and not e.featured) then
    parts := array_append(parts, 'oneoff 15'); end if;
  if e.title ~* '\m(festival|fest|parade|fireworks|opening|premiere|tribute|concert|live music|live)\M' then
    parts := array_append(parts, 'named 10'); end if;
  if e.time_known or (e.all_day and e.venue_id is not null) then parts := array_append(parts, 'time 5'); end if;
  if parts = '{}' then r := 'base ' || p_base::text; else r := 'base ' || p_base::text || ' (' || array_to_string(parts, ', ') || ')'; end if;
  if p_buzz > 0 then r := r || ' + owner buzz 10'; end if;
  return left(r, 300);
end $$;

create or replace function private.nl_candidates(p_issue uuid)
returns table(event_id uuid, base int, buzz int, score int, cats text[], town text, venue_id uuid,
              starts_at timestamptz, start_day date, price_kind text, excluded text, reason text)
language plpgsql stable security definer set search_path = '' as $$
declare i private.nl_issues;
begin
  select * into i from private.nl_issues where id = p_issue;
  if not found then return; end if;
  return query
  with ev as (
    select e.*,
      (select coalesce(array_agg(ec.category order by ec.category), '{}') from public.event_categories ec where ec.event_id = e.id) as cats,
      coalesce(e.area::text, 'none') as town
    from public.events e
    where e.merged_into is null and e.start_day >= i.period_start and e.start_day < i.period_end
  ), scored as (
    select ev.id,
      (case when ev.featured then 50 else 0 end
        + case when (select count(distinct se.source_id) from public.source_events se where se.cluster_id = ev.id) >= 2 then 20 else 0 end
        + case when (ev.series_id is null or ev.featured) and not (ev.title ~* '\m(trivia|story ?time|storytime|open mic|lessons?|class)\M' and not ev.featured) then 15 else 0 end
        + case when ev.title ~* '\m(festival|fest|parade|fireworks|opening|premiere|tribute|concert|live music|live)\M' then 10 else 0 end
        + case when ev.time_known or (ev.all_day and ev.venue_id is not null) then 5 else 0 end)::int as base,
      (case when exists (select 1 from private.nl_owner_buzz b where b.issue_id = p_issue and b.event_id = ev.id) then 10 else 0 end)::int as buzz,
      ev.cats, ev.town, ev.venue_id, ev.starts_at, ev.start_day, ev.price_kind,
      (case
        when ev.status <> 'published' then 'not_published'
        when exists (select 1 from private.nl_pick_exclusions x where x.issue_id = p_issue and x.event_id = ev.id) then 'owner_dropped'
        when ev.area = 'reno_carson' and not ev.featured then 'out_of_area'
        when private.is_notice_title(ev.title) then 'notice'
        when ev.cats @> array['schools']::text[] and ev.title !~* '\m(concert|play|musical|game|performance|recital)\M' then 'school_internal'
        when ev.title ~* '\m(minimum day|no school|early release)\M' then 'no_school'
        else null end)::text as excluded
    from ev
  )
  select s.id, s.base, s.buzz, s.base + s.buzz, s.cats, s.town, s.venue_id, s.starts_at, s.start_day, s.price_kind, s.excluded,
         private.nl_score_reason(s.id, s.base, s.buzz)
    from scored s;
end $$;

-- Cap check for nl_select's working table pg_temp.nl_sel (rows with picked = true are the selection so far, owner picks
-- included): every category of the event stays at ≤ 2, its venue at ≤ 2, (monthly) its ISO week at ≤ 4, and at most 12
-- picks in all (letters A–L). Hidden owner rows (§16.14: kept until the lock) hold a letter but count toward no other cap.
create or replace function private.nl_sel_fits(p_monthly boolean, p_event uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare c record;
begin
  select * into c from pg_temp.nl_sel s where s.event_id = p_event;
  if not found or c.picked then return false; end if;
  if (select count(*) from pg_temp.nl_sel s where s.picked) >= 12 then return false; end if;
  if exists (select 1 from unnest(c.cats) cat
              where (select count(*) from pg_temp.nl_sel s where s.picked and not s.hidden and s.cats @> array[cat]) >= 2) then return false; end if;
  if c.venue_id is not null and (select count(*) from pg_temp.nl_sel s where s.picked and not s.hidden and s.venue_id = c.venue_id) >= 2 then
    return false;
  end if;
  if p_monthly and (select count(*) from pg_temp.nl_sel s where s.picked and not s.hidden
                     and to_char(s.start_day, 'IYYY-IW') = to_char(c.start_day, 'IYYY-IW')) >= 4 then
    return false;
  end if;
  return true;
end $$;

-- §5.6 selection. Leaves pg_temp.nl_sel (dropped at commit) holding every candidate with its pick state, score and reason.
-- §16.14: outside the lock (nl.locking off) an owner pick that is not visible (unpublished, merged or out of the window) is a
-- hidden row: it keeps one of the 12 letters but is not returned and takes no part in needs, spread, caps or the target.
create or replace function private.nl_select(p_issue uuid)
returns table(event_id uuid, rank int, headline boolean)
language plpgsql volatile security definer set search_path = '' as $$
declare
  iss private.nl_issues; target int; monthly boolean; lock_ts timestamptz; r record; ev uuid; n int := 0;
  locking boolean := coalesce(current_setting('nl.locking', true), '') = 'on';
begin
  select * into iss from private.nl_issues i where i.id = p_issue;
  if not found then return; end if;
  lock_ts := private.nl_issue_effective_lock(iss);
  monthly := iss.kind = 'monthly';
  target := case when monthly then 12 else 7 end;
  if to_regclass('pg_temp.nl_sel') is not null then drop table pg_temp.nl_sel; end if;
  create temp table nl_sel on commit drop as
    select c.event_id, c.score, c.reason, c.cats, c.town, c.venue_id, c.starts_at, c.start_day, c.price_kind, c.excluded,
           false as picked, 0 as seq, false as in_view, false as is_headline, false as hidden
      from private.nl_candidates(p_issue) c;
  -- monthly: events in the view of an ordinary weekly sent (finalized) before this monthly's lock leave the pool
  if monthly then
    update pg_temp.nl_sel s set excluded = 'weekly_sent'
     where s.excluded is null and exists (
       select 1 from private.nl_issues wi join private.nl_sent_snapshots ss on ss.issue_id = wi.id,
              lateral jsonb_array_elements(coalesce(ss.view -> 'picks', '[]'::jsonb)) e(p)
        where wi.kind = 'weekly' and not wi.rehearsal and wi.status = 'sent' and ss.finalized_at <= lock_ts
          and e.p ->> 'event_id' = s.event_id::text);
  else
    -- weekly: events in the sent ordinary monthly view for their month are skipped by every step (headline rule below)
    update pg_temp.nl_sel s set in_view = true
     where exists (
       select 1 from private.nl_issues mi join private.nl_sent_snapshots ss on ss.issue_id = mi.id,
              lateral jsonb_array_elements(coalesce(ss.view -> 'picks', '[]'::jsonb)) e(p)
        where mi.kind = 'monthly' and not mi.rehearsal and mi.status = 'sent'
          and s.start_day >= mi.period_start and s.start_day < mi.period_end
          and e.p ->> 'event_id' = s.event_id::text);
  end if;
  -- owner picks still in the window and published (they may exceed the caps and count toward them)
  for r in select p.event_id from private.nl_picks p join pg_temp.nl_sel s on s.event_id = p.event_id
            where p.issue_id = p_issue and p.chosen_by = 'owner' and s.excluded is distinct from 'not_published'
            order by p.rank, p.event_id loop
    n := n + 1;
    update pg_temp.nl_sel s set picked = true, seq = n where s.event_id = r.event_id;
  end loop;
  -- owner picks not visible right now: kept (hidden) until the lock, which removes them (drop_invisible in nl_propose)
  if not locking then
    update pg_temp.nl_sel s set picked = true, hidden = true
     where not s.picked and exists (select 1 from private.nl_picks p
                                     where p.issue_id = p_issue and p.chosen_by = 'owner' and p.event_id = s.event_id);
    insert into pg_temp.nl_sel (event_id, score, reason, cats, excluded, picked, seq, in_view, is_headline, hidden)
    select p.event_id, p.score, p.reason, '{}'::text[], 'not_visible', true, 0, false, false, true
      from private.nl_picks p
     where p.issue_id = p_issue and p.chosen_by = 'owner' and not exists (select 1 from pg_temp.nl_sel s where s.event_id = p.event_id);
  end if;
  -- needs: Kids/Family, then Free
  if not exists (select 1 from pg_temp.nl_sel s where s.picked and not s.hidden and s.cats && '{kids,family}'::text[]) then
    for r in select s.event_id from pg_temp.nl_sel s where not s.picked and s.excluded is null and not s.in_view
                and s.cats && '{kids,family}'::text[] order by s.score desc, s.starts_at, s.event_id loop
      if private.nl_sel_fits(monthly, r.event_id) then
        n := n + 1; update pg_temp.nl_sel s set picked = true, seq = n where s.event_id = r.event_id; exit;
      end if;
    end loop;
  end if;
  if not exists (select 1 from pg_temp.nl_sel s where s.picked and not s.hidden and s.price_kind = 'free') then
    for r in select s.event_id from pg_temp.nl_sel s where not s.picked and s.excluded is null and not s.in_view
                and s.price_kind = 'free' order by s.score desc, s.starts_at, s.event_id loop
      if private.nl_sel_fits(monthly, r.event_id) then
        n := n + 1; update pg_temp.nl_sel s set picked = true, seq = n where s.event_id = r.event_id; exit;
      end if;
    end loop;
  end if;
  -- spread: at least 3 categories, then at least 2 towns
  while (select count(distinct cat) from pg_temp.nl_sel s, unnest(s.cats) cat where s.picked and not s.hidden) < 3 loop
    ev := null;
    for r in select s.event_id, s.cats from pg_temp.nl_sel s where not s.picked and s.excluded is null and not s.in_view
              order by s.score desc, s.starts_at, s.event_id loop
      if exists (select 1 from unnest(r.cats) cat
                  where not exists (select 1 from pg_temp.nl_sel p where p.picked and not p.hidden and p.cats @> array[cat]))
         and private.nl_sel_fits(monthly, r.event_id) then
        ev := r.event_id; exit;
      end if;
    end loop;
    exit when ev is null;
    n := n + 1; update pg_temp.nl_sel s set picked = true, seq = n where s.event_id = ev;
  end loop;
  while (select count(distinct s.town) from pg_temp.nl_sel s where s.picked and not s.hidden) < 2 loop
    ev := null;
    for r in select s.event_id, s.town from pg_temp.nl_sel s where not s.picked and s.excluded is null and not s.in_view
              order by s.score desc, s.starts_at, s.event_id loop
      if not exists (select 1 from pg_temp.nl_sel p where p.picked and not p.hidden and p.town = r.town)
         and private.nl_sel_fits(monthly, r.event_id) then
        ev := r.event_id; exit;
      end if;
    end loop;
    exit when ev is null;
    n := n + 1; update pg_temp.nl_sel s set picked = true, seq = n where s.event_id = ev;
  end loop;
  -- fill: one walk of the pool in sort-key order (adding only tightens the caps, so a skipped event never fits later)
  for r in select s.event_id from pg_temp.nl_sel s where not s.picked and s.excluded is null and not s.in_view
            order by s.score desc, s.starts_at, s.event_id loop
    exit when (select count(*) from pg_temp.nl_sel s where s.picked and not s.hidden) >= target;
    if private.nl_sel_fits(monthly, r.event_id) then
      n := n + 1; update pg_temp.nl_sel s set picked = true, seq = n where s.event_id = r.event_id;
    end if;
  end loop;
  -- weekly headline: the single highest-scoring event of a sent monthly view, if it fits and the target is not reached
  if not monthly then
    select s.event_id into ev from pg_temp.nl_sel s where not s.picked and s.excluded is null and s.in_view
     order by s.score desc, s.starts_at, s.event_id limit 1;
    if ev is not null and (select count(*) from pg_temp.nl_sel s where s.picked and not s.hidden) < target and private.nl_sel_fits(monthly, ev) then
      n := n + 1; update pg_temp.nl_sel s set picked = true, seq = n, is_headline = true where s.event_id = ev;
    end if;
  end if;
  return query
    select s.event_id, (row_number() over (order by s.score desc, s.starts_at, s.event_id))::int, s.is_headline
      from pg_temp.nl_sel s where s.picked and not s.hidden;
end $$;

-- §5.7 proposal. Rebuilds the issue's picks from nl_select: letters by (start_day, starts_at, event_id), rank = sort-key position,
-- owner rows keep chosen_by 'owner', an owner-written line is always kept. An owner row that is not visible is kept unchanged
-- (row, letter, line) through draft proposals and left out of the returned (rendered) draft; only the lock-time proposal
-- (nl.locking on) removes it, with a drop_invisible journal row (§5.6, §16.14).
create or replace function private.nl_propose(p_issue uuid, p_by text, p_base_rev int, p_lines jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare i private.nl_issues; rebased boolean; r record; v_line text; v_line_by text; v_prefix text; v_old jsonb; v_o jsonb;
  v_lines jsonb := case when jsonb_typeof(p_lines) = 'object' then p_lines else '{}'::jsonb end;
  v_sel jsonb; picks jsonb; v_now timestamptz := private.nl_now(); v_n int;
  locking boolean := coalesce(current_setting('nl.locking', true), '') = 'on';
begin
  if p_by is null or p_by not in ('sql', 'autopilot') then return '{"ok":false,"code":"bad_by"}'::jsonb; end if;
  lock table private.nl_issues in row exclusive mode;
  select * into i from private.nl_issues where id = p_issue for update;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  if i.rehearsal then return '{"ok":false,"code":"rehearsal"}'::jsonb; end if;
  if p_by = 'autopilot' and i.owner_ok_revision is not distinct from i.revision then
    return '{"ok":false,"code":"owner_ok"}'::jsonb;
  end if;
  if not (i.status in ('planned','proposed') and (v_now < private.nl_issue_effective_lock(i) or locking)) then
    return '{"ok":false,"code":"locked"}'::jsonb;
  end if;
  rebased := p_base_rev is distinct from i.revision;
  select coalesce(jsonb_object_agg(p.event_id::text, jsonb_build_object('line', p.line, 'line_by', p.line_by, 'chosen_by', p.chosen_by,
           'rank', p.rank, 'headline', p.headline, 'score', p.score, 'reason', p.reason)), '{}'::jsonb)
    into v_old from private.nl_picks p where p.issue_id = p_issue;
  select coalesce(jsonb_agg(jsonb_build_object('event_id', x.event_id, 'rank', x.rank, 'headline', x.headline)), '[]'::jsonb)
    into v_sel from private.nl_select(p_issue) x;
  v_n := jsonb_array_length(v_sel);
  if locking then
    for r in select p.event_id from private.nl_picks p
              where p.issue_id = p_issue and p.chosen_by = 'owner'
                and not exists (select 1 from jsonb_array_elements(v_sel) e where e ->> 'event_id' = p.event_id::text) loop
      insert into private.nl_pick_journal (issue_id, revision, op, event_id, by, at)
        values (p_issue, i.revision + 1, 'drop_invisible', r.event_id, 'sql', v_now);
    end loop;
  end if;
  delete from private.nl_picks where issue_id = p_issue;
  -- the selection plus (outside the lock) the hidden owner rows, lettered together by start; hidden rows rank after the selection
  for r in select a.event_id, a.rank, a.headline, a.score, a.reason, a.kept, ev.start_day,
                  row_number() over (order by ev.start_day, ev.starts_at, a.event_id) as pos
             from (select (x.e ->> 'event_id')::uuid as event_id, (x.e ->> 'rank')::int as rank, (x.e ->> 'headline')::boolean as headline,
                          s.score, s.reason, false as kept
                     from jsonb_array_elements(v_sel) x(e) join pg_temp.nl_sel s on s.event_id = (x.e ->> 'event_id')::uuid
                   union all
                   select k.key::uuid, (v_n + row_number() over (order by (k.value ->> 'rank')::int, k.key))::int,
                          (k.value ->> 'headline')::boolean, (k.value ->> 'score')::int, k.value ->> 'reason', true
                     from jsonb_each(v_old) k
                    where not locking and k.value ->> 'chosen_by' = 'owner'
                      and not exists (select 1 from jsonb_array_elements(v_sel) e where e ->> 'event_id' = k.key)) a
             join public.events ev on ev.id = a.event_id loop
    v_o := v_old -> r.event_id::text;
    if r.kept then
      insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, headline, score, reason)
      values (p_issue, r.event_id, chr(64 + r.pos::int), r.rank, v_o ->> 'line', 'owner', 'editorial', v_o ->> 'line_by', r.headline,
              r.score, r.reason);
      continue;
    end if;
    if v_o ->> 'line_by' = 'owner' then
      v_line := v_o ->> 'line'; v_line_by := 'owner';
    elsif private.nl_line_ok(v_lines ->> r.event_id::text) then
      v_line := v_lines ->> r.event_id::text; v_line_by := p_by;
    elsif private.nl_line_ok(v_o ->> 'line') then
      v_line := v_o ->> 'line'; v_line_by := v_o ->> 'line_by';
    else
      v_line := private.nl_template_line(r.event_id); v_line_by := 'sql';
    end if;
    if r.headline and v_line_by <> 'owner' then
      v_prefix := 'From the ' || to_char(r.start_day, 'FMMonth') || ' picks: ';
      if left(v_line, char_length(v_prefix)) <> v_prefix then
        v_line := case when char_length(v_prefix || v_line) <= 160 then v_prefix || v_line
                       else left(v_prefix || private.nl_template_line(r.event_id), 160) end;
      end if;
    end if;
    insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, headline, score, reason)
    values (p_issue, r.event_id, chr(64 + r.pos::int), r.rank, v_line,
            case when v_o ->> 'chosen_by' = 'owner' then 'owner' else p_by end, 'editorial', v_line_by, r.headline, r.score, r.reason);
  end loop;
  update private.nl_issues set status = 'proposed', revision = revision + 1,
    counts = coalesce(counts, '{}'::jsonb) || jsonb_build_object('picks', v_n)
   where id = p_issue returning * into i;
  insert into private.nl_pick_journal (issue_id, revision, op, by, at)
    values (p_issue, i.revision, case when rebased then 'rebase' else 'propose' end, p_by, v_now);
  select coalesce(jsonb_agg(jsonb_build_object('letter', p.letter, 'event_id', p.event_id, 'slug', e.slug, 'title', e.title,
           'start', e.start_day, 'line', p.line, 'score', p.score, 'reason', p.reason) order by p.rank), '[]'::jsonb)
    into picks from private.nl_picks p join public.events e on e.id = p.event_id
   where p.issue_id = p_issue and exists (select 1 from jsonb_array_elements(v_sel) x where x ->> 'event_id' = p.event_id::text);
  return jsonb_build_object('ok', true, 'revision', i.revision, 'rebased', rebased, 'picks', picks);
end $$;

-- Re-letter (start order) and re-rank (sort key) an issue's picks after owner edits; delete + insert so the unique letter
-- constraint never sees an intermediate permutation. More than 12 picks cannot be lettered: raises NLE01 'full'.
create or replace function private.nl_repack_picks(p_issue uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v from (
    select p.issue_id, p.event_id, chr(64 + (row_number() over (order by e.start_day, e.starts_at, p.event_id))::int) as letter,
           row_number() over (order by p.score desc, e.starts_at, p.event_id) as rank,
           p.line, p.chosen_by, p.content_class, p.line_by, p.headline, p.score, p.reason
      from private.nl_picks p join public.events e on e.id = p.event_id where p.issue_id = p_issue) x;
  if jsonb_array_length(v) > 12 then raise exception 'full' using errcode = 'NLE01'; end if;
  delete from private.nl_picks where issue_id = p_issue;
  insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, headline, score, reason)
  select x.issue_id, x.event_id, x.letter, x.rank, x.line, x.chosen_by, x.content_class, x.line_by, x.headline, x.score, x.reason
    from jsonb_to_recordset(v) as x(issue_id uuid, event_id uuid, letter text, rank smallint, line text, chosen_by text,
                                    content_class text, line_by text, headline boolean, score int, reason text);
end $$;

create or replace function private.nl_issue_picks(p_issue uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('letter', p.letter, 'event_id', p.event_id, 'line', p.line, 'chosen_by', p.chosen_by,
           'line_by', p.line_by, 'score', p.score, 'reason', p.reason) order by p.letter), '[]'::jsonb)
    from private.nl_picks p where p.issue_id = p_issue
$$;

-- §5.7 owner operations. All ops or none: every refusal raises NLE01 inside one sub-transaction, which rolls back the earlier
-- ops, and returns {"ok":false,"code":…,"op":<1-based index>}. The revision is bumped once, before the first op, when any op
-- other than ok/lock is present, so an `ok` in the same call records the post-bump revision.
create or replace function private.nl_edit_picks(p_code text, p_expected_rev int, p_ops jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare iss private.nl_issues; v_op jsonb; v_i int := 0; v_ev uuid; v_old uuid; v_letter text; v_txt text; v_res jsonb;
  v_bump boolean; v_done text; v_now timestamptz := private.nl_now(); v_code text;
begin
  lock table private.nl_issues in row exclusive mode;
  select * into iss from private.nl_issues where code = p_code for update;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  if iss.rehearsal then return '{"ok":false,"code":"rehearsal"}'::jsonb; end if;
  if iss.status not in ('planned','proposed') then return '{"ok":false,"code":"locked"}'::jsonb; end if;
  if p_expected_rev is distinct from iss.revision then
    return jsonb_build_object('ok', false, 'code', 'stale', 'revision', iss.revision, 'picks', private.nl_issue_picks(iss.id));
  end if;
  if p_ops is null or jsonb_typeof(p_ops) <> 'array' or jsonb_array_length(p_ops) = 0 then
    return '{"ok":false,"code":"bad_op","op":0}'::jsonb;
  end if;
  v_bump := exists (select 1 from jsonb_array_elements(p_ops) o where (o ->> 'op') is distinct from 'ok' and (o ->> 'op') is distinct from 'lock');
  begin
    if v_bump then
      update private.nl_issues set revision = revision + 1 where id = iss.id returning * into iss;
    end if;
    for v_op in select value from jsonb_array_elements(p_ops) loop
      v_i := v_i + 1;
      if v_done is not null or jsonb_typeof(v_op) <> 'object' then
        raise exception '%', case when v_done is not null then 'locked' else 'bad_op' end using errcode = 'NLE01';
      end if;
      if v_op ->> 'op' in ('drop', 'swap', 'line') then
        v_letter := v_op ->> 'letter';
        select p.event_id into v_old from private.nl_picks p where p.issue_id = iss.id and p.letter = v_letter;
        if v_letter is null or v_old is null then raise exception 'bad_letter' using errcode = 'NLE01'; end if;
      end if;
      if v_op ->> 'op' in ('add', 'swap', 'buzz') then
        v_txt := v_op ->> 'event_id';
        v_ev := case when v_txt ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then v_txt::uuid end;
        if v_ev is null or not exists (
             select 1 from public.events e where e.id = v_ev and e.status = 'published' and e.merged_into is null
                and e.start_day >= iss.period_start and e.start_day < iss.period_end) then
          raise exception 'bad_event' using errcode = 'NLE01';
        end if;
      end if;
      case v_op ->> 'op'
        when 'drop', 'swap' then
          delete from private.nl_picks where issue_id = iss.id and event_id = v_old;
          insert into private.nl_pick_exclusions (issue_id, event_id, at) values (iss.id, v_old, v_now) on conflict do nothing;
          insert into private.nl_pick_journal (issue_id, revision, op, event_id, by, at) values (iss.id, iss.revision, 'drop', v_old, 'owner', v_now);
          if v_op ->> 'op' = 'swap' then
            if exists (select 1 from private.nl_picks where issue_id = iss.id and event_id = v_ev) then
              raise exception 'bad_event' using errcode = 'NLE01';
            end if;
            delete from private.nl_pick_exclusions where issue_id = iss.id and event_id = v_ev;
            insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, score, reason)
            select iss.id, v_ev, v_letter, 99, private.nl_template_line(v_ev), 'owner', 'editorial', 'sql', c.score, c.reason
              from private.nl_candidates(iss.id) c where c.event_id = v_ev;
            insert into private.nl_pick_journal (issue_id, revision, op, event_id, by, at) values (iss.id, iss.revision, 'swap', v_ev, 'owner', v_now);
          end if;
        when 'add' then
          if exists (select 1 from private.nl_picks where issue_id = iss.id and event_id = v_ev) then
            raise exception 'bad_event' using errcode = 'NLE01';
          end if;
          select l into v_letter from unnest(array['A','B','C','D','E','F','G','H','I','J','K','L']) l
           where not exists (select 1 from private.nl_picks p where p.issue_id = iss.id and p.letter = l) order by l limit 1;
          if v_letter is null then raise exception 'full' using errcode = 'NLE01'; end if;
          delete from private.nl_pick_exclusions where issue_id = iss.id and event_id = v_ev;
          insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, score, reason)
          select iss.id, v_ev, v_letter, 99, private.nl_template_line(v_ev), 'owner', 'editorial', 'sql', c.score, c.reason
            from private.nl_candidates(iss.id) c where c.event_id = v_ev;
          insert into private.nl_pick_journal (issue_id, revision, op, event_id, by, at) values (iss.id, iss.revision, 'add', v_ev, 'owner', v_now);
        when 'line' then
          if not private.nl_line_ok(v_op ->> 'text') then raise exception 'bad_line' using errcode = 'NLE01'; end if;
          update private.nl_picks set line = v_op ->> 'text', line_by = 'owner' where issue_id = iss.id and event_id = v_old;
          insert into private.nl_pick_journal (issue_id, revision, op, event_id, by, at) values (iss.id, iss.revision, 'line', v_old, 'owner', v_now);
        when 'buzz' then
          if not private.nl_note_ok(v_op ->> 'note') then raise exception 'bad_line' using errcode = 'NLE01'; end if;
          insert into private.nl_owner_buzz (issue_id, event_id, note, at) values (iss.id, v_ev, v_op ->> 'note', v_now)
            on conflict (issue_id, event_id) do update set note = excluded.note, at = excluded.at;
          insert into private.nl_pick_journal (issue_id, revision, op, event_id, by, at) values (iss.id, iss.revision, 'buzz', v_ev, 'owner', v_now);
        when 'skip' then
          update private.nl_issues set status = 'skipped', skip_reason = 'owner_skip' where id = iss.id;
          insert into private.nl_pick_journal (issue_id, revision, op, by, at) values (iss.id, iss.revision, 'skip', 'owner', v_now);
          v_done := 'skip';
        when 'ok' then
          update private.nl_issues set owner_ok_revision = revision where id = iss.id;
          insert into private.nl_pick_journal (issue_id, revision, op, by, at) values (iss.id, iss.revision, 'ok', 'owner', v_now);
        when 'lock' then
          insert into private.nl_pick_journal (issue_id, revision, op, by, at) values (iss.id, iss.revision, 'lock', 'owner', v_now);
          v_res := private.nl_lock_issue(iss.id, true);
          if not coalesce((v_res ->> 'ok')::boolean, false) then
            raise exception '%', coalesce(v_res ->> 'code', 'locked') using errcode = 'NLE01';
          end if;
          v_done := 'lock';
        else
          raise exception 'bad_op' using errcode = 'NLE01';
      end case;
    end loop;
    if v_done is distinct from 'lock' then perform private.nl_repack_picks(iss.id); end if;
  exception when sqlstate 'NLE01' then
    get stacked diagnostics v_code = message_text;
    return jsonb_build_object('ok', false, 'code', v_code, 'op', v_i);
  end;
  select * into iss from private.nl_issues where id = iss.id;
  if v_done = 'lock' then return v_res || jsonb_build_object('revision', iss.revision); end if;
  return jsonb_build_object('ok', true, 'revision', iss.revision, 'status', iss.status, 'picks', private.nl_issue_picks(iss.id));
end $$;

create or replace function private.nl_lock_issue(p_issue uuid, p_manual boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare i private.nl_issues; v_at timestamptz; f numeric; prop jsonb; rev int; s private.nl_settings; snap jsonb;
begin
  lock table private.nl_issues in row exclusive mode;
  select * into i from private.nl_issues where id = p_issue for update;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  if i.rehearsal then return '{"ok":false,"code":"rehearsal"}'::jsonb; end if;
  if i.status not in ('planned','proposed') then return '{"ok":false,"code":"locked"}'::jsonb; end if;
  v_at := case when p_manual then private.nl_now() else private.nl_issue_effective_lock(i) end;
  f := coalesce(private.nl_fresh(v_at), 0);
  if f >= 0.9 then
    rev := i.revision;
    perform set_config('nl.locking', 'on', true);
    prop := private.nl_propose(p_issue, 'sql', i.revision, '{}'::jsonb);
    perform set_config('nl.locking', 'off', true);
    if not coalesce((prop ->> 'ok')::boolean, false) then return prop; end if;
    select * into i from private.nl_issues where id = p_issue;
    if (select count(*) from private.nl_picks where issue_id = p_issue) < 3 then
      update private.nl_issues set status = 'skipped', skip_reason = 'thin', fresh_ratio = round(f, 3) where id = p_issue;
      return '{"ok":true,"status":"skipped","reason":"thin"}'::jsonb;
    end if;
    select * into s from private.nl_settings where id = 1;
    if s.require_owner_ok and i.owner_ok_revision is distinct from rev then
      update private.nl_issues set status = 'skipped', skip_reason = 'owner_not_ok', fresh_ratio = round(f, 3) where id = p_issue;
      return '{"ok":true,"status":"skipped","reason":"owner_not_ok"}'::jsonb;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('event_id', p.event_id, 'letter', p.letter, 'rank', p.rank, 'line', p.line,
                                                 'headline', p.headline) order by p.letter), '[]'::jsonb)
      into snap from private.nl_picks p where p.issue_id = p_issue;
    update private.nl_issues set status = 'locked', locked_at = private.nl_now(), fresh_ratio = round(f, 3) where id = p_issue;
    insert into private.nl_lock_snapshots (issue_id, revision, picks, locked_at)
      values (p_issue, i.revision, snap, private.nl_now())
      on conflict (issue_id) do update set revision = excluded.revision, picks = excluded.picks, locked_at = excluded.locked_at;
    return '{"ok":true,"status":"locked"}'::jsonb;
  end if;
  if p_manual then return '{"ok":false,"code":"not_fresh"}'::jsonb; end if;
  if i.stage = 'primary' and i.first_attempt_at is null then
    update private.nl_issues set stage = 'fallback', fresh_ratio = round(f, 3) where id = p_issue;
    return '{"ok":true,"stage":"fallback"}'::jsonb;
  end if;
  update private.nl_issues set status = 'skipped', skip_reason = 'no_sweep', fresh_ratio = round(f, 3) where id = p_issue;
  -- alert keys are lower case (nl_alerts.dedupe_key ~ '^[a-z0-9_:-]{3,80}$'); issue codes carry W/M
  perform private.nl_alert('no_sweep:' || lower(i.code), 'no_sweep', jsonb_build_object('code', i.code));
  return '{"ok":true,"status":"skipped","reason":"no_sweep"}'::jsonb;
end $$;

create or replace function private.nl_retention_issues() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform set_config('nl.retention', 'on', true);
  perform set_config('nl.retention', 'off', true);
end $$;

-- §6.3 projection (read-only; run_newsletter records the alerts it lists). Ordinary issues not yet sent (planned, proposed,
-- locked, sending): a sent or skipped issue is no forward demand (§16.14 item 3). Per issue the max over its
-- possible stages (primary while stage is primary, fallback always); audience = active, kind pref on, not suppressed, not
-- paused on the stage's Pacific send date; reports_day = ceil(average daily report usage over the last 14 UTC days).
create or replace function private.nl_budget_projection() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s private.nl_settings; v_today date := (private.nl_now() at time zone 'UTC')::date; v_rep int; v_st jsonb;
  v_days jsonb := '[]'::jsonb; v_months jsonb := '[]'::jsonb; v_alerts jsonb := '[]'::jsonb;
  d date; m date; v_lo timestamptz; v_hi timestamptz; v_dem int; v_first timestamptz; v_dim int;
begin
  select * into s from private.nl_settings where id = 1;
  if not found then return '{}'::jsonb; end if;
  select coalesce(ceil(sum(b.used)::numeric / 14), 0)::int into v_rep from private.nl_mail_budget b
   where b.period_kind = 'day' and b.class = 'report' and b.period >= v_today - 14 and b.period < v_today;
  select coalesce(jsonb_agg(jsonb_build_object('id', st.id, 'send', st.send_at, 'cutoff', st.cutoff_at, 'n', (
           select count(*) from private.nl_subscribers sub join private.nl_prefs pr on pr.subscriber_id = sub.id
            where sub.status = 'active'
              and case when st.kind = 'weekly' then pr.weekly else pr.monthly end
              and not exists (select 1 from private.nl_suppressions x where x.email_hash = sub.email_hash)
              and (sub.paused_until is null or sub.paused_until < (st.send_at at time zone 'America/Los_Angeles')::date)))), '[]'::jsonb)
    into v_st
    from (select i.id, i.kind, x.send_at, x.cutoff_at
            from private.nl_issues i
            cross join lateral (values (i.send_at, i.cutoff_at, i.stage = 'primary'), (i.fb_send_at, i.fb_cutoff_at, true)) x(send_at, cutoff_at, live)
           where not i.rehearsal and i.status in ('planned','proposed','locked','sending') and x.live) st;
  for d in select g::date from generate_series(v_today, v_today + 6, interval '1 day') g loop
    v_lo := d::timestamp at time zone 'UTC'; v_hi := (d + 1)::timestamp at time zone 'UTC';
    select coalesce(sum(mx), 0)::int, min(fs) into v_dem, v_first from (
      select max(case when (w ->> 'send')::timestamptz < v_hi and (w ->> 'cutoff')::timestamptz > v_lo then (w ->> 'n')::int else 0 end) mx,
             min((w ->> 'send')::timestamptz) filter (where (w ->> 'send')::timestamptz < v_hi and (w ->> 'cutoff')::timestamptz > v_lo) fs
        from jsonb_array_elements(v_st) w group by w ->> 'id') z;
    v_dem := v_dem + s.confirm_cap_day + s.other_senders_day + v_rep;
    v_days := v_days || jsonb_build_array(jsonb_build_object('date', d, 'demand', v_dem, 'limit', s.limit_day));
    if v_dem >= 0.8 * s.limit_day then
      v_alerts := v_alerts || jsonb_build_array(jsonb_build_object('key', 'budget:' || d::text, 'kind', 'budget', 'demand', v_dem,
        'limit', s.limit_day, 'text', 'Upgrade Resend to Pro ($20/mo) before '
          || to_char(coalesce(v_first, v_lo) at time zone 'America/Los_Angeles', 'FMDay, FMMonth FMDD')));
    end if;
  end loop;
  for m in select (date_trunc('month', v_today) + g * interval '1 month')::date from generate_series(0, 1) g loop
    v_lo := m::timestamp at time zone 'UTC'; v_hi := (m + interval '1 month')::timestamp at time zone 'UTC';
    v_dim := extract(day from (m + interval '1 month' - interval '1 day'))::int;
    select coalesce(sum(mx), 0)::int, min(fs) into v_dem, v_first from (
      select max(case when (w ->> 'send')::timestamptz < v_hi and (w ->> 'cutoff')::timestamptz > v_lo then (w ->> 'n')::int else 0 end) mx,
             min((w ->> 'send')::timestamptz) filter (where (w ->> 'send')::timestamptz < v_hi and (w ->> 'cutoff')::timestamptz > v_lo) fs
        from jsonb_array_elements(v_st) w group by w ->> 'id') z;
    v_dem := v_dem + v_dim * (s.confirm_cap_day + v_rep) + s.other_senders_month;
    v_months := v_months || jsonb_build_array(jsonb_build_object('month', to_char(m, 'YYYY-MM'), 'demand', v_dem, 'limit', s.limit_month));
    if v_dem >= 0.8 * s.limit_month then
      v_alerts := v_alerts || jsonb_build_array(jsonb_build_object('key', 'budget_month:' || to_char(m, 'YYYY-MM'), 'kind', 'budget_month',
        'demand', v_dem, 'limit', s.limit_month, 'text', 'Upgrade Resend to Pro ($20/mo) before '
          || to_char(coalesce(v_first, v_lo) at time zone 'America/Los_Angeles', 'FMDay, FMMonth FMDD')));
    end if;
  end loop;
  return jsonb_build_object('generated_at', private.nl_now(), 'reports_day', v_rep, 'days', v_days, 'months', v_months, 'alerts', v_alerts);
end $$;

-- cron 'tv-newsletter'. Each issue's step runs in its own sub-transaction: a failure records a code-only alert
-- issue_error:<code> and never stops the other issues, the projection or retention. Planning, the bulk close-out and the
-- projection have their own sub-transactions too (plan_error / close_error / budget_error:<UTC date>).
create or replace function private.run_newsletter() returns void
language plpgsql security definer set search_path = '' as $$
declare r record; v_now timestamptz := private.nl_now(); v_today date := (private.nl_now() at time zone 'America/Los_Angeles')::date;
  s private.nl_settings; a jsonb; v_state text;
begin
  lock table private.nl_issues in row exclusive mode;
  begin
    perform private.nl_plan_issues();
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    perform private.nl_alert('plan_error:' || (v_now at time zone 'UTC')::date, 'plan_error', jsonb_build_object('sqlstate', v_state));
  end;
  for r in select i.id, i.code, i.revision from private.nl_issues i where not i.rehearsal and i.status = 'planned'
            and i.draft_at <= v_now and v_now < private.nl_issue_effective_lock(i) order by i.code loop
    begin
      perform private.nl_propose(r.id, 'sql', r.revision, '{}'::jsonb);
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      perform private.nl_alert('issue_error:' || lower(r.code), 'issue_error', jsonb_build_object('step', 'draft', 'sqlstate', v_state));
    end;
  end loop;
  for r in select i.id, i.code, private.nl_issue_effective_cutoff(i) as cutoff from private.nl_issues i
            where not i.rehearsal and i.status in ('planned','proposed') and private.nl_issue_effective_lock(i) <= v_now order by i.code loop
    begin
      if v_now >= r.cutoff then
        update private.nl_issues set status = 'skipped', skip_reason = 'late' where id = r.id and status in ('planned','proposed');
      else
        perform private.nl_lock_issue(r.id, false);
      end if;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      perform private.nl_alert('issue_error:' || lower(r.code), 'issue_error', jsonb_build_object('step', 'lock', 'sqlstate', v_state));
    end;
  end loop;
  -- close-out in its own sub-transaction (§16.14 item 2): a failure raises the code-only alert close_error:<UTC date>
  begin
    select * into s from private.nl_settings where id = 1;
    update private.nl_issues i set status = 'skipped',
           skip_reason = case when i.rehearsal or coalesce(s.send_on, false) then 'late' else 'send_off' end
     where i.status = 'locked' and private.nl_issue_effective_cutoff(i) <= v_now and i.materialized_at is null;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    perform private.nl_alert('close_error:' || (v_now at time zone 'UTC')::date, 'close_error', jsonb_build_object('sqlstate', v_state));
  end;
  if extract(minute from v_now) < 5 then
    begin
      for a in select value from jsonb_array_elements(coalesce(private.nl_budget_projection() -> 'alerts', '[]'::jsonb)) loop
        perform private.nl_alert(a ->> 'key', a ->> 'kind', jsonb_build_object('text', a ->> 'text', 'demand', a -> 'demand', 'limit', a -> 'limit'));
      end loop;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      perform private.nl_alert('budget_error:' || (v_now at time zone 'UTC')::date, 'budget_error', jsonb_build_object('sqlstate', v_state));
    end;
  end if;
  insert into private.nl_worker (id) values (1) on conflict (id) do nothing;
  update private.nl_worker w set issues_retention_day = v_today
   where w.id = 1 and (w.issues_retention_day is null or w.issues_retention_day < v_today);
  if found then perform private.nl_retention_issues(); end if;
end $$;

create or replace function public.public_nl_next_sends() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'weekly', (select private.nl_issue_effective_send(i) from private.nl_issues i
                where i.kind = 'weekly' and not i.rehearsal and i.status in ('planned','proposed','locked')
                  and private.nl_issue_effective_send(i) > private.nl_now()
                order by private.nl_issue_effective_send(i) limit 1),
    'monthly', (select private.nl_issue_effective_send(i) from private.nl_issues i
                 where i.kind = 'monthly' and not i.rehearsal and i.status in ('planned','proposed','locked')
                   and private.nl_issue_effective_send(i) > private.nl_now()
                 order by private.nl_issue_effective_send(i) limit 1))
$$;

-- §5.1 bounds: any lead in [0, 72 h], a lock lead not greater than its draft lead, any cutoff in (0, 12 h], *_fb_send in (0, 48 h],
-- min_spacing in [1 h, 24 h], send times on a 5-minute boundary (whole minutes). §16.14 item 4: a fallback send falls after its
-- primary cutoff and before the next issue's draft, and the fallback lock never precedes the draft (fb_lock_lead ≤ fb_send +
-- draft_lead). The next draft is at least 7 days (weekly) or 28 days (monthly) after the send, less 1 h for a DST change.
create or replace function private.nl_schedule_bounds(s private.nl_settings) returns boolean
language plpgsql immutable security definer set search_path = '' as $$
declare v interval;
begin
  foreach v in array array[s.weekly_lock_lead, s.weekly_draft_lead, s.weekly_fb_lock_lead,
                           s.monthly_lock_lead, s.monthly_draft_lead, s.monthly_fb_lock_lead] loop
    if v is null or v < interval '0' or v > interval '72 hours' then return false; end if;
  end loop;
  if s.weekly_lock_lead > s.weekly_draft_lead or s.monthly_lock_lead > s.monthly_draft_lead then return false; end if;
  foreach v in array array[s.weekly_cutoff, s.weekly_fb_cutoff, s.monthly_cutoff, s.monthly_fb_cutoff] loop
    if v is null or v <= interval '0' or v > interval '12 hours' then return false; end if;
  end loop;
  foreach v in array array[s.weekly_fb_send, s.monthly_fb_send] loop
    if v is null or v <= interval '0' or v > interval '48 hours' then return false; end if;
  end loop;
  if s.weekly_fb_send <= s.weekly_cutoff or s.monthly_fb_send <= s.monthly_cutoff then return false; end if;
  if s.weekly_fb_send + s.weekly_draft_lead >= interval '167 hours'
     or s.monthly_fb_send + s.monthly_draft_lead >= interval '671 hours' then
    return false;
  end if;
  if s.weekly_fb_lock_lead > s.weekly_fb_send + s.weekly_draft_lead
     or s.monthly_fb_lock_lead > s.monthly_fb_send + s.monthly_draft_lead then
    return false;
  end if;
  if s.min_spacing is null or s.min_spacing < interval '1 hour' or s.min_spacing > interval '24 hours' then return false; end if;
  if s.weekly_send_time is null or s.monthly_send_time is null
     or extract(second from s.weekly_send_time) <> 0 or extract(second from s.monthly_send_time) <> 0
     or extract(minute from s.weekly_send_time)::int % 5 <> 0 or extract(minute from s.monthly_send_time)::int % 5 <> 0 then
    return false;
  end if;
  return true;
end $$;

-- §5.1 transition union (r4 recheck F4), as nl_schedule_ok's p_extra:
--   (a) ordinary proposed/locked/sending issues: the effective window, plus the fallback window while stage is primary and
--       first_attempt_at is null;
--   (b) ordinary sent/skipped issues whose effective window started and ended less than min_spacing before now (a skip
--       before its window never sent anything and holds no window);
--   every ordinary issue that is not planned also pins its (kind, period): nl_plan_issues will not regenerate it, so (c), the
--   windows the new settings generate, skips those periods.
create or replace function private.nl_schedule_transition_extra(p_new private.nl_settings) returns jsonb
language sql stable security definer set search_path = '' as $$
  with iss as (
    select i.*, private.nl_issue_effective_send(i) as es, private.nl_issue_effective_cutoff(i) as ec
      from private.nl_issues i where not i.rehearsal and i.status <> 'planned'),
  w as (
    select kind, period_start, es as w_start, ec as w_end from iss where status in ('proposed','locked','sending')
    union all
    select kind, period_start, fb_send_at, fb_cutoff_at from iss
     where status in ('proposed','locked','sending') and stage = 'primary' and first_attempt_at is null
    union all
    select kind, period_start, es, ec from iss
     where status in ('sent','skipped') and es <= private.nl_now() and ec > private.nl_now() - p_new.min_spacing
    union all
    select kind, period_start, null, null from iss)
  select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'period_start', period_start, 'w_start', w_start, 'w_end', w_end)), '[]'::jsonb) from w
$$;

create or replace function private.nl_set_settings(p jsonb, p_by text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare k text; v jsonb; s private.nl_settings; merged private.nl_settings; v_bad jsonb := '{"ok":false,"code":"bad_setting"}'::jsonb;
  sched_keys text[] := array['weekly_send_time','weekly_lock_lead','weekly_draft_lead','weekly_cutoff','weekly_fb_send',
    'weekly_fb_lock_lead','weekly_fb_cutoff','monthly_send_time','monthly_draft_lead','monthly_lock_lead','monthly_cutoff',
    'monthly_fb_send','monthly_fb_lock_lead','monthly_fb_cutoff','min_spacing'];
  has_sched boolean := false;
begin
  if p_by is null or p_by !~ '^[a-z_]{2,20}$' then raise exception 'invalid_input' using errcode = '22023', detail = 'by'; end if;
  if p is null or jsonb_typeof(p) <> 'object' then return v_bad; end if;
  for k, v in select e.key, e.value from jsonb_each(p) e loop
    if k in ('enroll_open', 'send_on') then return v_bad;
    elsif k = any(sched_keys) then
      has_sched := true;
      if jsonb_typeof(v) <> 'string' then return v_bad; end if;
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
    else return v_bad;
    end if;
  end loop;
  insert into private.nl_settings (id) values (1) on conflict (id) do nothing;
  select * into s from private.nl_settings where id = 1 for update;
  begin
    merged := private.nl_settings_from_json(p);           -- unparseable times/intervals → bad_setting before any write
  exception when data_exception then
    return v_bad;
  end;
  if not private.nl_schedule_bounds(merged) then return v_bad; end if;
  if has_sched then
    lock table private.nl_issues in share row exclusive mode;
    if private.nl_schedule_ok(p, private.nl_schedule_transition_extra(merged)) = 'collision' then
      return '{"ok":false,"code":"collision"}'::jsonb;
    end if;
  end if;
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
      weekly_send_time = merged.weekly_send_time, weekly_lock_lead = merged.weekly_lock_lead, weekly_draft_lead = merged.weekly_draft_lead,
      weekly_cutoff = merged.weekly_cutoff, weekly_fb_send = merged.weekly_fb_send, weekly_fb_lock_lead = merged.weekly_fb_lock_lead,
      weekly_fb_cutoff = merged.weekly_fb_cutoff, monthly_send_time = merged.monthly_send_time,
      monthly_draft_lead = merged.monthly_draft_lead, monthly_lock_lead = merged.monthly_lock_lead, monthly_cutoff = merged.monthly_cutoff,
      monthly_fb_send = merged.monthly_fb_send, monthly_fb_lock_lead = merged.monthly_fb_lock_lead,
      monthly_fb_cutoff = merged.monthly_fb_cutoff, min_spacing = merged.min_spacing,
      updated_at = private.nl_now()
     where x.id = 1 returning * into s;
    if has_sched then
      delete from private.nl_issues where status = 'planned' and not rehearsal;
      perform private.nl_plan_issues();
    end if;
  exception when check_violation or not_null_violation or data_exception then
    return v_bad;
  end;
  return jsonb_build_object('ok', true, 'settings', to_jsonb(s) - 'rehearsal_hashes');
end $$;

select cron.unschedule(j.jobid) from cron.job j where j.jobname = 'tv-newsletter';
select cron.schedule('tv-newsletter', '*/5 * * * *', $$select private.run_newsletter()$$);

-- 14 Grants (cumulative): deny everything, then the exact cumulative allowlist (20261201000100_autopilot.sql + the newsletter N1 functions).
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
