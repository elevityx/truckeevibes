-- Newsletter N2 curation (Spec_Newsletter r4.2 §5, §9). Issue tables and schedule columns.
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

create or replace function private.nl_schedule_windows(p_settings private.nl_settings, p_from date, p_days int)
returns table(kind text, stage text, w_start timestamptz, w_end timestamptz)
language plpgsql security definer set search_path = '' as $$
declare d date; m date; t record; i int := 0; send_w date;
begin
  while i < p_days loop
    d := p_from + i;
  if extract(dow from d) = 1 then
    select * into t from private.nl_week_issue_times(p_settings, d);
    kind := 'weekly'; stage := 'primary'; w_start := t.send_at; w_end := t.cutoff_at; return next;
    kind := 'weekly'; stage := 'fallback'; w_start := t.fb_send_at; w_end := t.fb_cutoff_at; return next;
  end if;
    i := i + 1;
  end loop;
  m := date_trunc('month', p_from)::date;
  for i in 0..14 loop
    send_w := private.nl_month_send_wednesday(m);
    if send_w between p_from and p_from + p_days then
      select * into t from private.nl_month_issue_times(p_settings, m);
      kind := 'monthly'; stage := 'primary'; w_start := t.send_at; w_end := t.cutoff_at; return next;
      kind := 'monthly'; stage := 'fallback'; w_start := t.fb_send_at; w_end := t.fb_cutoff_at; return next;
    end if;
    m := (m + interval '1 month')::date;
  end loop;
end $$;

create or replace function private.nl_schedule_ok(p_settings jsonb, p_extra jsonb default '[]'::jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare s private.nl_settings; r record; r2 record; gap interval;
begin
  s := private.nl_settings_from_json(coalesce(p_settings, '{}'::jsonb));
  for r in select * from private.nl_schedule_windows(s, (private.nl_now() at time zone 'America/Los_Angeles')::date, 400) w loop
    for r2 in
      select * from private.nl_schedule_windows(s, (private.nl_now() at time zone 'America/Los_Angeles')::date, 400) w2
      where (w2.kind, w2.stage, w2.w_start, w2.w_end) is distinct from (r.kind, r.stage, r.w_start, r.w_end)
    loop
      if r.kind = r2.kind and r.stage = r2.stage then continue; end if;
      if r.w_end <= r2.w_start then gap := r2.w_start - r.w_end;
      elsif r2.w_end <= r.w_start then gap := r.w_start - r2.w_end;
      else return 'collision'; end if;
      if gap < s.min_spacing then return 'collision'; end if;
    end loop;
  end loop;
  if jsonb_typeof(p_extra) = 'array' then
    for r in select * from jsonb_to_recordset(p_extra) as x(kind text, stage text, w_start timestamptz, w_end timestamptz) loop
      for r2 in select * from private.nl_schedule_windows(s, (private.nl_now() at time zone 'America/Los_Angeles')::date, 400) w loop
        if r.kind = r2.kind and r.stage = r2.stage then continue; end if;
        if r.w_end <= r2.w_start then gap := r2.w_start - r.w_end;
        elsif r2.w_end <= r.w_start then gap := r.w_start - r2.w_end;
        else return 'collision'; end if;
        if gap < s.min_spacing then return 'collision'; end if;
      end loop;
    end loop;
  end if;
  return null;
end $$;

create or replace function private.nl_eligible_sources() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select s.id from public.sources s
   where s.enabled and not s.opt_out and s.trust <> 'link_only' and not s.manual_only
     and s.ingest_disposition in ('permitted','official_api_only')
     and s.terms_recheck_at > private.nl_now()
     and cardinality(s.allowed_methods) > 0
$$;

create or replace function private.nl_source_cadence_h(cadence text) returns numeric
language sql immutable security definer set search_path = '' as $$
  select case cadence when '6h' then 6 when '12h' then 12 when '24h' then 24 when '168h' then 168 else 24 end
$$;

create or replace function private.nl_fresh(p_at timestamptz) returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare n int; ok int; swept boolean;
begin
  select count(*)::int into n from private.nl_eligible_sources() es;
  if n = 0 then return null; end if;
  select exists (
    select 1 from public.source_runs r
      join public.sources s on s.id = r.source_id
     where r.status in ('ok','not_modified')
       and r.finished_at > p_at - interval '4 hours' and r.finished_at <= p_at
       and s.id in (select private.nl_eligible_sources())
  ) into swept;
  if not swept then return 0; end if;
  select count(distinct s.id)::int into ok from public.sources s
    join lateral (
      select r.finished_at from public.source_runs r
       where r.source_id = s.id and r.status in ('ok','not_modified')
       order by r.finished_at desc limit 1
    ) lr on true
   where s.id in (select private.nl_eligible_sources())
     and lr.finished_at > p_at - (private.nl_source_cadence_h(s.cadence) || ' hours')::interval - interval '1 hour'
     and lr.finished_at <= p_at;
  return ok::numeric / n::numeric;
end $$;

create or replace function private.nl_line_ok(t text) returns boolean
language sql immutable security definer set search_path = '' as $$
  select t is not null and char_length(t) between 10 and 160
     and t !~ '[<>]' and t !~* '(https?://|www\.)'
     and t !~* '\m(sale|discount|promo ?code|sponsored|buy now|deals?|coupon)\M'
     and t !~* '% off' and t !~ '!!' and t <> upper(t)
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


-- Fix nl_score_reason and candidates score (redefine).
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


create or replace function private.nl_select_fits(p_issue uuid, p_event uuid, p_picked uuid[]) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare iss private.nl_issues; c record; picked_el uuid;
begin
  select * into c from private.nl_candidates(p_issue) x where x.event_id = p_event;
  if not found or c.excluded is not null then return false; end if;
  select * into iss from private.nl_issues where id = p_issue;
  foreach picked_el in array coalesce(p_picked, '{}'::uuid[]) loop
    if picked_el = p_event then return false; end if;
  end loop;
  if exists (select 1 from unnest(c.cats) cat where (
      select count(*) from unnest(p_picked) pid join private.nl_candidates(p_issue) pc on pc.event_id = pid
       where pc.cats @> array[cat]::text[] and not exists (
         select 1 from private.nl_picks pk where pk.issue_id = p_issue and pk.event_id = pid and pk.chosen_by = 'owner')) >= 2
    and not exists (select 1 from private.nl_picks pk where pk.issue_id = p_issue and pk.event_id = p_event and pk.chosen_by = 'owner')) then
    return false;
  end if;
  if c.venue_id is not null and exists (
    select 1 from unnest(p_picked) pid join private.nl_candidates(p_issue) pc on pc.event_id = pid
     where pc.venue_id = c.venue_id
       and not exists (select 1 from private.nl_picks pk where pk.issue_id = p_issue and pk.event_id = pid and pk.chosen_by = 'owner')
    having count(*) >= 2)
     and not exists (select 1 from private.nl_picks pk where pk.issue_id = p_issue and pk.event_id = p_event and pk.chosen_by = 'owner') then
    return false;
  end if;
  if iss.kind = 'monthly' then
    if (select count(*) from unnest(p_picked) pid join private.nl_candidates(p_issue) pc on pc.event_id = pid
         where to_char(pc.start_day, 'IYYY-IW') = to_char(c.start_day, 'IYYY-IW')) >= 4
       and not exists (select 1 from private.nl_picks pk where pk.issue_id = p_issue and pk.event_id = p_event and pk.chosen_by = 'owner') then
      return false;
    end if;
  end if;
  return true;
end $$;

create or replace function private.nl_select(p_issue uuid)
returns table(event_id uuid, rank int, headline boolean)
language plpgsql volatile security definer set search_path = '' as $$
declare
  iss private.nl_issues; target int; r record; picked uuid[] := '{}'; fits boolean; ev uuid;
  lock_ts timestamptz; i int := 0;
begin
  select * into iss from private.nl_issues where id = p_issue;
  if not found then return; end if;
  lock_ts := private.nl_issue_effective_lock(iss);
  target := case iss.kind when 'weekly' then 7 else 12 end;
  drop table if exists pool;
  create temp table pool on commit drop as
    select c.* from private.nl_candidates(p_issue) c where c.excluded is null
     order by c.score desc, c.starts_at asc, c.event_id asc;
  if iss.kind = 'monthly' then
    delete from pool p where exists (
      select 1 from private.nl_issues wi
        join private.nl_sent_snapshots ss on ss.issue_id = wi.id,
        lateral jsonb_array_elements(coalesce(ss.view -> 'picks', '[]'::jsonb)) elem(e)
       where wi.kind = 'weekly' and not wi.rehearsal and wi.status = 'sent'
         and wi.locked_at < lock_ts and (e ->> 'event_id')::uuid = p.event_id);
  end if;
  for r in select p.event_id from private.nl_picks p join public.events e on e.id = p.event_id
            where p.issue_id = p_issue and p.chosen_by = 'owner' and e.status = 'published' and e.merged_into is null
            order by p.rank loop
    picked := array_append(picked, r.event_id);
    delete from pool po where po.event_id = r.event_id;
  end loop;
  if not exists (select 1 from unnest(picked) pid join private.nl_candidates(p_issue) c on c.event_id = pid where c.cats && '{kids,family}') then
    for r in select * from pool where cats && '{kids,family}' order by score desc, starts_at, event_id loop
      if private.nl_select_fits(p_issue, r.event_id, picked) then picked := array_append(picked, r.event_id); delete from pool po where po.event_id = r.event_id; exit; end if;
    end loop;
  end if;
  if not exists (select 1 from unnest(picked) pid join public.events e on e.id = pid where e.price_kind = 'free') then
    for r in select * from pool where price_kind = 'free' order by score desc, starts_at, event_id loop
      if private.nl_select_fits(p_issue, r.event_id, picked) then picked := array_append(picked, r.event_id); delete from pool po where po.event_id = r.event_id; exit; end if;
    end loop;
  end if;
  while (select count(distinct cat) from unnest(picked) pid join private.nl_candidates(p_issue) c on c.event_id = pid, unnest(c.cats) cat) < 3 loop
    ev := null;
    for r in select * from pool order by score desc, starts_at, event_id loop
      if exists (select 1 from unnest(r.cats) cat where not exists (
           select 1 from unnest(picked) pid join private.nl_candidates(p_issue) c on c.event_id = pid where c.cats @> array[cat])) then
        if private.nl_select_fits(p_issue, r.event_id, picked) then ev := r.event_id; exit; end if;
      end if;
    end loop;
    exit when ev is null;
    picked := array_append(picked, ev); delete from pool po where po.event_id = ev;
  end loop;
  while (select count(distinct c.town) from unnest(picked) pid join private.nl_candidates(p_issue) c on c.event_id = pid) < 2 loop
    ev := null;
    for r in select * from pool order by score desc, starts_at, event_id loop
      if not exists (select 1 from unnest(picked) pid join private.nl_candidates(p_issue) c on c.event_id = pid where c.town = r.town) then
        if private.nl_select_fits(p_issue, r.event_id, picked) then ev := r.event_id; exit; end if;
      end if;
    end loop;
    exit when ev is null;
    picked := array_append(picked, ev); delete from pool po where po.event_id = ev;
  end loop;
  while coalesce(array_length(picked, 1), 0) < target loop
    ev := null;
    for r in select * from pool order by score desc, starts_at, event_id loop
      if private.nl_select_fits(p_issue, r.event_id, picked) then ev := r.event_id; exit; end if;
    end loop;
    exit when ev is null;
    picked := array_append(picked, ev); delete from pool po where po.event_id = ev;
  end loop;
  return query
    select p.eid, row_number() over (order by c.start_day, c.starts_at, p.eid)::int,
           coalesce((select pk.headline from private.nl_picks pk where pk.issue_id = p_issue and pk.event_id = p.eid), false)
      from unnest(picked) p(eid)
      join private.nl_candidates(p_issue) c on c.event_id = p.eid;
end $$;

create or replace function private.nl_propose(p_issue uuid, p_by text, p_base_rev int, p_lines jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare i private.nl_issues; rebased boolean; r record; line text; picks jsonb := '[]'::jsonb; l char;
  allow boolean; locking boolean := coalesce(current_setting('nl.locking', true), '') = 'on';
begin
  lock table private.nl_issues in row exclusive mode;
  select * into i from private.nl_issues where id = p_issue for update;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  if i.rehearsal then return '{"ok":false,"code":"rehearsal"}'::jsonb; end if;
  if p_by = 'autopilot' and i.owner_ok_revision is not distinct from i.revision then
    return '{"ok":false,"code":"owner_ok"}'::jsonb;
  end if;
  allow := i.status in ('planned','proposed') and (private.nl_now() < private.nl_issue_effective_lock(i) or locking);
  if not allow then return '{"ok":false,"code":"locked"}'::jsonb; end if;
  rebased := p_base_rev is distinct from i.revision;
  delete from private.nl_picks where issue_id = p_issue and chosen_by <> 'owner';
  for r in select * from private.nl_select(p_issue) order by rank loop
    select p.line into line from private.nl_picks p
     where p.issue_id = p_issue and p.event_id = r.event_id and p.line_by = 'owner' and p.chosen_by = 'owner' limit 1;
    if line is null then
      if p_lines ? r.event_id::text and private.nl_line_ok(p_lines ->> r.event_id::text) then
        line := p_lines ->> r.event_id::text;
      elsif exists (select 1 from private.nl_picks p where p.issue_id = p_issue and p.event_id = r.event_id and private.nl_line_ok(p.line)) then
        select p.line into line from private.nl_picks p where p.issue_id = p_issue and p.event_id = r.event_id limit 1;
      else
        line := private.nl_template_line(r.event_id);
      end if;
    end if;
    if r.headline then line := 'From the ' || to_char((select start_day from public.events where id = r.event_id), 'Month') || ' picks: ' || line; end if;
    insert into private.nl_picks as pk (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, headline, score, reason)
    select p_issue, r.event_id, chr(64 + r.rank), r.rank, left(line, 160), p_by, 'editorial',
           case when exists (select 1 from private.nl_picks p0 where p0.issue_id = p_issue and p0.event_id = r.event_id and p0.line_by = 'owner')
                then 'owner' else p_by end,
           r.headline, c.score, c.reason
      from private.nl_candidates(p_issue) c where c.event_id = r.event_id
    on conflict (issue_id, event_id) do update set
      letter = excluded.letter, rank = excluded.rank, line = excluded.line, chosen_by = case when pk.chosen_by = 'owner' then 'owner' else excluded.chosen_by end,
      line_by = excluded.line_by, headline = excluded.headline, score = excluded.score, reason = excluded.reason
    where pk.chosen_by <> 'owner' or excluded.chosen_by = 'owner';
  end loop;
  update private.nl_issues set status = 'proposed', revision = revision + 1,
    counts = coalesce(counts, '{}'::jsonb) || jsonb_build_object('picks', (select count(*) from private.nl_picks where issue_id = p_issue))
   where id = p_issue returning * into i;
  insert into private.nl_pick_journal (issue_id, revision, op, by) values (p_issue, i.revision, case when rebased then 'rebase' else 'propose' end, p_by);
  for r in select p.letter, p.event_id, e.slug, e.title, e.start_day, e.starts_at, p.line, p.score, p.reason
             from private.nl_picks p join public.events e on e.id = p.event_id
            where p.issue_id = p_issue order by p.rank loop
    picks := picks || jsonb_build_array(jsonb_build_object(
      'letter', r.letter, 'event_id', r.event_id, 'slug', r.slug, 'title', r.title, 'start', r.start_day,
      'line', r.line, 'score', r.score, 'reason', r.reason));
  end loop;
  return jsonb_build_object('ok', true, 'revision', i.revision, 'rebased', rebased, 'picks', picks);
end $$;

create or replace function private.nl_edit_picks(p_code text, p_expected_rev int, p_ops jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare iss private.nl_issues; op jsonb; bump boolean := false; only_ok boolean := true; r record; ev uuid; l text; v_note text;
  picks jsonb;
begin
  lock table private.nl_issues in row exclusive mode;
  select * into iss from private.nl_issues where code = p_code for update;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  if iss.rehearsal then return '{"ok":false,"code":"rehearsal"}'::jsonb; end if;
  if iss.status not in ('planned','proposed') then return '{"ok":false,"code":"locked"}'::jsonb; end if;
  if p_expected_rev is distinct from iss.revision then
    select coalesce(jsonb_agg(jsonb_build_object('letter', p.letter, 'event_id', p.event_id, 'line', p.line) order by p.rank), '[]'::jsonb)
      into picks from private.nl_picks p where p.issue_id = iss.id;
    return jsonb_build_object('ok', false, 'code', 'stale', 'revision', iss.revision, 'picks', picks);
  end if;
  for op in select * from jsonb_array_elements(coalesce(p_ops, '[]'::jsonb)) loop
    if op ->> 'op' in ('drop','add','swap','line','buzz') then only_ok := false; end if;
    case op ->> 'op'
      when 'drop' then
        l := op ->> 'letter';
        select p.event_id into ev from private.nl_picks p where p.issue_id = iss.id and p.letter = l;
        if ev is null then return '{"ok":false,"code":"bad_letter"}'::jsonb; end if;
        delete from private.nl_picks where issue_id = iss.id and letter = l;
        insert into private.nl_pick_exclusions (issue_id, event_id) values (iss.id, ev) on conflict do nothing;
        insert into private.nl_pick_journal (issue_id, revision, op, event_id, by) values (iss.id, iss.revision, 'drop', ev, 'owner');
        bump := true;
      when 'swap' then
        l := op ->> 'letter';
        select p.event_id into ev from private.nl_picks p where p.issue_id = iss.id and p.letter = l;
        if ev is null then return '{"ok":false,"code":"bad_letter"}'::jsonb; end if;
        delete from private.nl_picks where issue_id = iss.id and letter = l;
        insert into private.nl_pick_exclusions (issue_id, event_id) values (iss.id, ev) on conflict do nothing;
        insert into private.nl_pick_journal (issue_id, revision, op, event_id, by) values (iss.id, iss.revision, 'drop', ev, 'owner');
        ev := (op ->> 'event_id')::uuid;
        if not exists (select 1 from public.events e where e.id = ev and e.status = 'published' and e.merged_into is null
                       and e.start_day >= iss.period_start and e.start_day < iss.period_end) then
          return '{"ok":false,"code":"bad_event"}'::jsonb;
        end if;
        if exists (select 1 from private.nl_picks where issue_id = iss.id and event_id = ev) then
          return '{"ok":false,"code":"bad_event"}'::jsonb;
        end if;
        delete from private.nl_pick_exclusions where issue_id = iss.id and event_id = ev;
        insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, score, reason)
        values (iss.id, ev, l, 99, private.nl_template_line(ev), 'owner', 'editorial', 'sql',
                (select score from private.nl_candidates(iss.id) c where c.event_id = ev),
                (select reason from private.nl_candidates(iss.id) c where c.event_id = ev));
        insert into private.nl_pick_journal (issue_id, revision, op, event_id, by) values (iss.id, iss.revision, 'swap', ev, 'owner');
        bump := true;
      when 'add' then
        ev := (op ->> 'event_id')::uuid;
        if not exists (select 1 from public.events e where e.id = ev and e.status = 'published' and e.merged_into is null
                       and e.start_day >= iss.period_start and e.start_day < iss.period_end) then
          return '{"ok":false,"code":"bad_event"}'::jsonb;
        end if;
        if exists (select 1 from private.nl_picks where issue_id = iss.id and event_id = ev) then
          return '{"ok":false,"code":"bad_event"}'::jsonb;
        end if;
        delete from private.nl_pick_exclusions where issue_id = iss.id and event_id = ev;
        insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, score, reason)
        values (iss.id, ev, 'Z', 99, private.nl_template_line(ev), 'owner', 'editorial', 'sql',
                (select score from private.nl_candidates(iss.id) c where c.event_id = ev),
                (select reason from private.nl_candidates(iss.id) c where c.event_id = ev));
        insert into private.nl_pick_journal (issue_id, revision, op, event_id, by) values (iss.id, iss.revision, 'add', ev, 'owner');
        bump := true;
      when 'line' then
        l := op ->> 'letter';
        if not private.nl_line_ok(op ->> 'text') then return '{"ok":false,"code":"bad_line"}'::jsonb; end if;
        update private.nl_picks set line = (op ->> 'text'), line_by = 'owner' where issue_id = iss.id and letter = l;
        if not found then return '{"ok":false,"code":"bad_letter"}'::jsonb; end if;
        insert into private.nl_pick_journal (issue_id, revision, op, by) values (iss.id, iss.revision, 'line', 'owner');
        bump := true;
      when 'buzz' then
        ev := (op ->> 'event_id')::uuid; v_note := op ->> 'note';
        if char_length(v_note) < 1 or char_length(v_note) > 80 or v_note ~ '[<>]' then return '{"ok":false,"code":"bad_line"}'::jsonb; end if;
        insert into private.nl_owner_buzz (issue_id, event_id, note) values (iss.id, ev, v_note)
          on conflict (issue_id, event_id) do update set note = excluded.note;
        insert into private.nl_pick_journal (issue_id, revision, op, event_id, by) values (iss.id, iss.revision, 'buzz', ev, 'owner');
        bump := true;
      when 'skip' then
        update private.nl_issues set status = 'skipped', skip_reason = 'owner_skip' where id = iss.id;
        insert into private.nl_pick_journal (issue_id, revision, op, by) values (iss.id, iss.revision, 'skip', 'owner');
        return '{"ok":true,"status":"skipped"}'::jsonb;
      when 'ok' then
        update private.nl_issues set owner_ok_revision = revision where id = iss.id;
        insert into private.nl_pick_journal (issue_id, revision, op, by) values (iss.id, iss.revision, 'ok', 'owner');
      when 'lock' then
        return private.nl_lock_issue(iss.id, true);
      else return '{"ok":false,"code":"bad_op"}'::jsonb;
    end case;
  end loop;
  if bump then
    update private.nl_issues set revision = revision + 1 where id = iss.id returning revision into r;
    iss.revision := r.revision;
  elsif not only_ok then null; end if;
  return jsonb_build_object('ok', true, 'revision', iss.revision);
end $$;

create or replace function private.nl_lock_issue(p_issue uuid, p_manual boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare i private.nl_issues; at timestamptz; f numeric; prop jsonb; rev int; s private.nl_settings;
  snap jsonb; invis uuid;
begin
  lock table private.nl_issues in row exclusive mode;
  select * into i from private.nl_issues where id = p_issue for update;
  if not found then return '{"ok":false,"code":"unknown"}'::jsonb; end if;
  if i.rehearsal then return '{"ok":false,"code":"rehearsal"}'::jsonb; end if;
  at := case when p_manual then private.nl_now() else private.nl_issue_effective_lock(i) end;
  f := coalesce(private.nl_fresh(at), 0);
  if f >= 0.9 then
    perform set_config('nl.locking', 'on', true);
    rev := i.revision;
    prop := private.nl_propose(p_issue, 'sql', i.revision, '{}'::jsonb);
    perform set_config('nl.locking', 'off', true);
    if coalesce((prop ->> 'ok')::boolean, false) = false then return prop; end if;
    select * into i from private.nl_issues where id = p_issue;
    for invis in select p.event_id from private.nl_picks p
                 join public.events e on e.id = p.event_id
                where p.issue_id = p_issue and p.chosen_by = 'owner'
                  and (e.status <> 'published' or e.merged_into is not null) loop
      delete from private.nl_picks where issue_id = p_issue and event_id = invis;
      insert into private.nl_pick_journal (issue_id, revision, op, event_id, by)
        values (p_issue, i.revision, 'drop_invisible', invis, 'sql');
    end loop;
    if (select count(*) from private.nl_picks where issue_id = p_issue) < 3 then
      update private.nl_issues set status = 'skipped', skip_reason = 'thin', fresh_ratio = round(f::numeric, 3) where id = p_issue;
      return '{"ok":true,"status":"skipped","reason":"thin"}'::jsonb;
    end if;
    select * into s from private.nl_settings where id = 1;
    if s.require_owner_ok and i.owner_ok_revision is distinct from rev then
      update private.nl_issues set status = 'skipped', skip_reason = 'owner_not_ok', fresh_ratio = round(f::numeric, 3) where id = p_issue;
      return '{"ok":true,"status":"skipped","reason":"owner_not_ok"}'::jsonb;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('event_id', p.event_id, 'letter', p.letter, 'rank', p.rank, 'line', p.line, 'headline', p.headline) order by p.letter), '[]'::jsonb)
      into snap from private.nl_picks p where p.issue_id = p_issue;
    update private.nl_issues set status = 'locked', locked_at = private.nl_now(), fresh_ratio = round(f::numeric, 3) where id = p_issue;
    insert into private.nl_lock_snapshots (issue_id, revision, picks, locked_at)
      values (p_issue, i.revision, snap, private.nl_now())
      on conflict (issue_id) do update set revision = excluded.revision, picks = excluded.picks, locked_at = excluded.locked_at;
    return '{"ok":true,"status":"locked"}'::jsonb;
  end if;
  if p_manual then return '{"ok":false,"code":"not_fresh"}'::jsonb; end if;
  if i.stage = 'primary' and i.first_attempt_at is null then
    update private.nl_issues set stage = 'fallback', fresh_ratio = round(f::numeric, 3) where id = p_issue;
    return '{"ok":true,"stage":"fallback"}'::jsonb;
  end if;
  update private.nl_issues set status = 'skipped', skip_reason = 'no_sweep', fresh_ratio = round(f::numeric, 3) where id = p_issue;
  perform private.nl_alert('no_sweep:' || i.code, 'no_sweep', '{}'::jsonb);
  return '{"ok":true,"status":"skipped","reason":"no_sweep"}'::jsonb;
end $$;

create or replace function private.nl_retention_issues() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform set_config('nl.retention', 'on', true);
  perform set_config('nl.retention', 'off', true);
end $$;

create or replace function private.nl_budget_projection() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s private.nl_settings; d date; dem int; aud int; r record;
begin
  select * into s from private.nl_settings where id = 1;
  if not found then return '{}'::jsonb; end if;
  for d in select g::date from generate_series((private.nl_now() at time zone 'UTC')::date,
      (private.nl_now() at time zone 'UTC')::date + 6, interval '1 day') g(d) loop
    dem := s.confirm_cap_day + s.other_senders_day;
    for r in select * from private.nl_issues i
              where not i.rehearsal and i.status in ('planned','proposed','locked') loop
      foreach aud in array array[
        case when tstzrange(r.send_at, r.cutoff_at, '[)') && tstzrange(d::timestamptz, (d + 1)::timestamptz, '[)') then 1 else 0 end,
        case when tstzrange(r.fb_send_at, r.fb_cutoff_at, '[)') && tstzrange(d::timestamptz, (d + 1)::timestamptz, '[)') then 1 else 0 end
      ] loop
        if aud = 1 then
          dem := dem + (select count(*) from private.nl_subscribers sub join private.nl_prefs pr on pr.subscriber_id = sub.id
                         where sub.status = 'active' and (sub.paused_until is null or sub.paused_until < d)
                           and ((r.kind = 'weekly' and pr.weekly) or (r.kind = 'monthly' and pr.monthly)));
        end if;
      end loop;
    end loop;
    if dem >= (0.8 * s.limit_day)::int then
      perform private.nl_alert('budget:' || d::text, 'budget', jsonb_build_object('demand', dem, 'limit', s.limit_day));
    end if;
  end loop;
  return '{}'::jsonb;
end $$;

create or replace function private.run_newsletter() returns void
language plpgsql security definer set search_path = '' as $$
declare r record; v_today date := (private.nl_now() at time zone 'America/Los_Angeles')::date; s private.nl_settings;
  cutoff timestamptz;
begin
  lock table private.nl_issues in row exclusive mode;
  perform private.nl_plan_issues();
  for r in select * from private.nl_issues i where not i.rehearsal and i.status = 'planned'
            and i.draft_at <= private.nl_now() and private.nl_now() < private.nl_issue_effective_lock(i) loop
    perform private.nl_propose(r.id, 'sql', r.revision, '{}'::jsonb);
  end loop;
  for r in select * from private.nl_issues i where not i.rehearsal and i.status in ('planned','proposed')
            and private.nl_issue_effective_lock(i) <= private.nl_now() loop
    cutoff := case when r.stage = 'primary' then r.cutoff_at else r.fb_cutoff_at end;
    if private.nl_now() >= cutoff then
      update private.nl_issues set status = 'skipped', skip_reason = 'late' where id = r.id and status in ('planned','proposed');
    else
      perform private.nl_lock_issue(r.id, false);
    end if;
  end loop;
  select * into s from private.nl_settings where id = 1;
  for r in select * from private.nl_issues i where not i.rehearsal and i.status = 'locked'
            and private.nl_issue_effective_cutoff(i) <= private.nl_now() and i.materialized_at is null loop
    if coalesce(s.send_on, false) then
      update private.nl_issues set status = 'skipped', skip_reason = 'late' where id = r.id;
    else
      update private.nl_issues set status = 'skipped', skip_reason = 'send_off' where id = r.id;
    end if;
  end loop;
  if extract(minute from private.nl_now()) < 5 then perform private.nl_budget_projection(); end if;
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

create or replace function private.nl_schedule_bounds(s private.nl_settings) returns boolean
language plpgsql immutable security definer set search_path = '' as $$
begin
  if s.weekly_lock_lead < interval '0' or s.weekly_lock_lead > interval '72 hours' then return false; end if;
  if s.weekly_draft_lead < interval '0' or s.weekly_draft_lead > interval '72 hours' then return false; end if;
  if s.weekly_lock_lead > s.weekly_draft_lead then return false; end if;
  if s.weekly_cutoff <= interval '0' or s.weekly_cutoff > interval '12 hours' then return false; end if;
  if s.weekly_fb_send <= interval '0' or s.weekly_fb_send > interval '48 hours' then return false; end if;
  if s.monthly_lock_lead < interval '0' or s.monthly_lock_lead > interval '72 hours' then return false; end if;
  if s.monthly_draft_lead < interval '0' or s.monthly_draft_lead > interval '72 hours' then return false; end if;
  if s.monthly_lock_lead > s.monthly_draft_lead then return false; end if;
  if s.monthly_cutoff <= interval '0' or s.monthly_cutoff > interval '12 hours' then return false; end if;
  if s.monthly_fb_send <= interval '0' or s.monthly_fb_send > interval '48 hours' then return false; end if;
  if s.min_spacing < interval '1 hour' or s.min_spacing > interval '24 hours' then return false; end if;
  if extract(minute from s.weekly_send_time)::int % 5 <> 0 or extract(minute from s.monthly_send_time)::int % 5 <> 0 then return false; end if;
  return true;
end $$;

create or replace function private.nl_schedule_transition_extra(p_new private.nl_settings) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare extra jsonb := '[]'::jsonb; r record; nowz timestamptz := private.nl_now(); ms interval;
begin
  ms := p_new.min_spacing;
  for r in select * from private.nl_issues i
            where not i.rehearsal and i.status in ('proposed','locked','sending') loop
    extra := extra || jsonb_build_array(jsonb_build_object(
      'kind', r.kind, 'stage', r.stage,
      'w_start', case when r.stage = 'primary' then r.send_at else r.fb_send_at end,
      'w_end', case when r.stage = 'primary' then r.cutoff_at else r.fb_cutoff_at end));
    if r.stage = 'primary' and r.first_attempt_at is null then
      extra := extra || jsonb_build_array(jsonb_build_object(
        'kind', r.kind, 'stage', 'fallback', 'w_start', r.fb_send_at, 'w_end', r.fb_cutoff_at));
    end if;
  end loop;
  for r in select * from private.nl_issues i
            where not i.rehearsal and i.status in ('sent','skipped')
              and private.nl_issue_effective_cutoff(i) > nowz - ms loop
    extra := extra || jsonb_build_array(jsonb_build_object(
      'kind', r.kind, 'stage', r.stage,
      'w_start', case when r.stage = 'primary' then r.send_at else r.fb_send_at end,
      'w_end', case when r.stage = 'primary' then r.cutoff_at else r.fb_cutoff_at end));
  end loop;
  return extra;
end $$;

create or replace function private.nl_set_settings(p jsonb, p_by text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare k text; v jsonb; s private.nl_settings; merged private.nl_settings; v_bad jsonb := '{"ok":false,"code":"bad_setting"}'::jsonb;
  sched_keys text[] := array['weekly_send_time','weekly_lock_lead','weekly_draft_lead','weekly_cutoff','weekly_fb_send',
    'weekly_fb_lock_lead','weekly_fb_cutoff','monthly_send_time','monthly_draft_lead','monthly_lock_lead','monthly_cutoff',
    'monthly_fb_send','monthly_fb_lock_lead','monthly_fb_cutoff','min_spacing'];
  has_sched boolean := false; col text; extra jsonb; coll text;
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
  merged := private.nl_settings_from_json(p);
  if not private.nl_schedule_bounds(merged) then return v_bad; end if;
  if has_sched then
    lock table private.nl_issues in share row exclusive mode;
    extra := private.nl_schedule_transition_extra(merged);
    if private.nl_schedule_ok(p, extra) = 'collision' then return '{"ok":false,"code":"collision"}'::jsonb; end if;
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
      weekly_send_time = case when (p -> 'weekly_send_time') is not null then (p ->> 'weekly_send_time')::time else x.weekly_send_time end,
      weekly_lock_lead = case when (p -> 'weekly_lock_lead') is not null then (p ->> 'weekly_lock_lead')::interval else x.weekly_lock_lead end,
      weekly_draft_lead = case when (p -> 'weekly_draft_lead') is not null then (p ->> 'weekly_draft_lead')::interval else x.weekly_draft_lead end,
      weekly_cutoff = case when (p -> 'weekly_cutoff') is not null then (p ->> 'weekly_cutoff')::interval else x.weekly_cutoff end,
      weekly_fb_send = case when (p -> 'weekly_fb_send') is not null then (p ->> 'weekly_fb_send')::interval else x.weekly_fb_send end,
      weekly_fb_lock_lead = case when (p -> 'weekly_fb_lock_lead') is not null then (p ->> 'weekly_fb_lock_lead')::interval else x.weekly_fb_lock_lead end,
      weekly_fb_cutoff = case when (p -> 'weekly_fb_cutoff') is not null then (p ->> 'weekly_fb_cutoff')::interval else x.weekly_fb_cutoff end,
      monthly_send_time = case when (p -> 'monthly_send_time') is not null then (p ->> 'monthly_send_time')::time else x.monthly_send_time end,
      monthly_draft_lead = case when (p -> 'monthly_draft_lead') is not null then (p ->> 'monthly_draft_lead')::interval else x.monthly_draft_lead end,
      monthly_lock_lead = case when (p -> 'monthly_lock_lead') is not null then (p ->> 'monthly_lock_lead')::interval else x.monthly_lock_lead end,
      monthly_cutoff = case when (p -> 'monthly_cutoff') is not null then (p ->> 'monthly_cutoff')::interval else x.monthly_cutoff end,
      monthly_fb_send = case when (p -> 'monthly_fb_send') is not null then (p ->> 'monthly_fb_send')::interval else x.monthly_fb_send end,
      monthly_fb_lock_lead = case when (p -> 'monthly_fb_lock_lead') is not null then (p ->> 'monthly_fb_lock_lead')::interval else x.monthly_fb_lock_lead end,
      monthly_fb_cutoff = case when (p -> 'monthly_fb_cutoff') is not null then (p ->> 'monthly_fb_cutoff')::interval else x.monthly_fb_cutoff end,
      min_spacing = case when (p -> 'min_spacing') is not null then (p ->> 'min_spacing')::interval else x.min_spacing end,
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
