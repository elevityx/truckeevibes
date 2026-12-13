-- Newsletter admin tab S1 (#255; Plan_Newsletter_Admin r3 §3, Spec_Newsletter_Admin §1): six staff-only functions behind the back
-- office Newsletter tab. Each is plpgsql security definer with search_path '' and starts with the private.is_admin() check
-- (42501 'forbidden'); nothing is read or computed before it. The two that return or erase an address (admin_nl_subscribers,
-- admin_nl_remove) also refuse a PostgREST request whose request.method is not POST (42501 'post_only'); an unset request.method
-- is a direct database session and passes. admin_nl_remove locks the subscriber row, then calls the existing public.svc_nl_delete
-- with that row's token_version, so a staff removal is the reader's own delete. History numbers exist only inside the retention
-- horizon (private.nl_issue_effective_send(i) >= nl_now() - 90 days, the predicate nl_retention_issues deletes sends by); outside
-- it they are null ("not kept"), never 0. Creates no table, no private function and no cron job, and replaces no existing
-- function. Idempotent: create or replace, then the cumulative EXECUTE allowlist (20261211000300's block, unchanged) plus six grants.

create or replace function public.admin_nl_overview(p_include_tests boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_now timestamptz;
  v_today date;
  v_wk0 date;
  v_tests boolean;
  s private.nl_settings;
  v_rh bytea[];
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  v_now := private.nl_now();
  v_today := (v_now at time zone 'America/Los_Angeles')::date;
  v_tests := coalesce(p_include_tests, false);
  select * into s from private.nl_settings x where x.id = 1;
  v_rh := coalesce(s.rehearsal_hashes, '{}'::bytea[]);
  v_wk0 := (date_trunc('week', v_today::timestamp) - interval '11 weeks')::date;   -- Monday, 11 weeks before this Pacific week
  return jsonb_build_object(
    'as_of', to_char((v_now) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'counts', (select jsonb_build_object(
        'active', count(*) filter (where t.status = 'active' and (t.paused_until is null or t.paused_until < v_today)),
        'paused', count(*) filter (where t.status = 'active' and t.paused_until >= v_today),
        'pending', count(*) filter (where t.status = 'pending'),
        'unsubscribed', count(*) filter (where t.status = 'unsubscribed'),
        'suppressed', count(*) filter (where t.status = 'suppressed'))
      from private.nl_subscribers t
      where v_tests or not (t.rehearsal or t.email_hash = any (v_rh))),
    'cadence', (select jsonb_build_object(
        'both', count(*) filter (where coalesce(p.weekly, true) and coalesce(p.monthly, true)),
        'weekly_only', count(*) filter (where coalesce(p.weekly, true) and not coalesce(p.monthly, true)),
        'monthly_only', count(*) filter (where not coalesce(p.weekly, true) and coalesce(p.monthly, true)),
        'neither', count(*) filter (where not coalesce(p.weekly, true) and not coalesce(p.monthly, true)))
      from private.nl_subscribers t left join private.nl_prefs p on p.subscriber_id = t.id
      where t.status = 'active' and (v_tests or not (t.rehearsal or t.email_hash = any (v_rh)))),
    'weekly_signups', (select jsonb_agg(jsonb_build_object('week_start', to_char(w.d, 'YYYY-MM-DD'), 'n', coalesce(c.n, 0)) order by w.d)
      from (select v_wk0 + 7 * g as d from generate_series(0, 11) g) w
      left join (select date_trunc('week', l.at at time zone 'America/Los_Angeles')::date as wk, count(*)::integer as n
                   from private.nl_consent_log l
                  where l.action in ('grant', 'regrant')
                    and l.at >= (v_wk0::timestamp at time zone 'America/Los_Angeles')
                    and (v_tests or not (l.email_hash = any (v_rh)))
                  group by 1) c on c.wk = w.d),
    'switches', jsonb_build_object('enroll_open', coalesce(s.enroll_open, false), 'send_on', coalesce(s.send_on, false)),
    'next', (select jsonb_build_object('code', i.code, 'kind', i.kind, 'send_at', to_char((private.nl_issue_effective_send(i)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
               from private.nl_issues i
              where not i.rehearsal and i.status in ('planned', 'proposed', 'locked')
                and private.nl_issue_effective_send(i) > v_now
              order by private.nl_issue_effective_send(i), i.code
              limit 1));
end $$;

create or replace function public.admin_nl_subscribers(p_query text default null, p_status text default null,
    p_include_tests boolean default false, p_cursor text default null, p_limit integer default 25) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_method text;
  v_now timestamptz;
  v_today date;
  v_tests boolean;
  v_rh bytea[];
  v_q text;
  v_like text;
  v_lim integer;
  v_c_at timestamptz;
  v_c_pid uuid;
  v_rows jsonb;
  v_next text;
  v_n bigint;
  v_counts jsonb;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  v_method := nullif(current_setting('request.method', true), '');
  if v_method is not null and v_method <> 'POST' then raise exception 'post_only' using errcode = '42501'; end if;
  v_q := lower(btrim(coalesce(p_query, '')));
  if char_length(v_q) > 254 then raise exception 'invalid_input' using errcode = '22023', detail = 'query'; end if;   -- after trimming
  if p_status is not null and p_status not in ('active', 'paused', 'pending', 'unsubscribed', 'suppressed') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'status';
  end if;
  if p_cursor is not null then
    if p_cursor !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'invalid_input' using errcode = '22023', detail = 'cursor';
    end if;
    begin
      v_c_at := split_part(p_cursor, '|', 1)::timestamptz;
      v_c_pid := split_part(p_cursor, '|', 2)::uuid;
    exception when others then
      raise exception 'invalid_input' using errcode = '22023', detail = 'cursor';
    end;
  end if;
  v_now := private.nl_now();
  v_today := (v_now at time zone 'America/Los_Angeles')::date;
  v_tests := coalesce(p_include_tests, false);
  v_lim := least(greatest(coalesce(p_limit, 25), 1), 50);
  v_rh := coalesce((select x.rehearsal_hashes from private.nl_settings x where x.id = 1), '{}'::bytea[]);
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  select jsonb_build_object(
           'all', count(*),
           'active', count(*) filter (where t.status = 'active' and (t.paused_until is null or t.paused_until < v_today)),
           'paused', count(*) filter (where t.status = 'active' and t.paused_until >= v_today),
           'pending', count(*) filter (where t.status = 'pending'),
           'unsubscribed', count(*) filter (where t.status = 'unsubscribed'),
           'suppressed', count(*) filter (where t.status = 'suppressed'))
    into v_counts
    from private.nl_subscribers t
   where v_tests or not (t.rehearsal or t.email_hash = any (v_rh));
  with page as (
    select t.id, t.public_id, t.email, t.email_hash, t.status, t.paused_until, t.created_at, t.confirmed_at,
           t.last_delivered_at, t.source, t.rehearsal,
           row_number() over (order by t.created_at desc, t.public_id desc) as rn
      from private.nl_subscribers t
     where (v_tests or not (t.rehearsal or t.email_hash = any (v_rh)))
       and (v_q = '' or t.email ilike v_like escape '\')
       and (p_status is null
            or (p_status = 'active' and t.status = 'active' and (t.paused_until is null or t.paused_until < v_today))
            or (p_status = 'paused' and t.status = 'active' and t.paused_until >= v_today)
            or (p_status in ('pending', 'unsubscribed', 'suppressed') and t.status = p_status))
       and (v_c_at is null or (t.created_at, t.public_id) < (v_c_at, v_c_pid))
     order by t.created_at desc, t.public_id desc
     limit v_lim + 1)
  select coalesce(jsonb_agg(jsonb_build_object(
           'public_id', pg.public_id,
           'email', pg.email,
           'status', case when pg.status = 'active' and pg.paused_until >= v_today then 'paused' else pg.status end,
           'paused_until', to_char(pg.paused_until, 'YYYY-MM-DD'),
           'signed_up_at', to_char((pg.created_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'confirmed_at', to_char((pg.confirmed_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'weekly', case pg.status when 'active' then coalesce(pr.weekly, true)
                                    when 'pending' then coalesce(pr.weekly, (ch.intent #>> '{prefs,weekly}')::boolean)
                                    else pr.weekly end,
           'monthly', case pg.status when 'active' then coalesce(pr.monthly, true)
                                     when 'pending' then coalesce(pr.monthly, (ch.intent #>> '{prefs,monthly}')::boolean)
                                     else pr.monthly end,
           'last_accepted_at', to_char((pg.last_delivered_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'source', pg.source,
           'block_reason', sp.reason,
           'test', pg.rehearsal or pg.email_hash = any (v_rh))
           order by pg.rn) filter (where pg.rn <= v_lim), '[]'::jsonb),
         max(case when pg.rn = v_lim then to_char((pg.created_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || pg.public_id::text end),
         max(pg.rn)
    into v_rows, v_next, v_n
    from page pg
    left join private.nl_prefs pr on pr.subscriber_id = pg.id
    left join lateral (select c.intent from private.nl_challenges c
                        where pg.status = 'pending' and c.email_hash = pg.email_hash
                        order by c.created_at desc limit 1) ch on true
    left join private.nl_suppressions sp on sp.email_hash = pg.email_hash;
  if coalesce(v_n, 0) <= v_lim then v_next := null; end if;
  return jsonb_build_object('as_of', to_char((v_now) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'rows', v_rows, 'next_cursor', v_next, 'counts', v_counts);
end $$;

create or replace function public.admin_nl_remove(p_public_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_method text;
  v_ver integer;
  v_res jsonb;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  v_method := nullif(current_setting('request.method', true), '');
  if v_method is not null and v_method <> 'POST' then raise exception 'post_only' using errcode = '42501'; end if;
  if p_public_id is null then raise exception 'invalid_input' using errcode = '22023', detail = 'public_id'; end if;
  -- The lock nl_gate takes, in the global order (subscriber row before any send row); held to commit.
  select s.token_version into v_ver from private.nl_subscribers s where s.public_id = p_public_id for update;
  if not found then return '{"ok":false,"code":"not_found"}'::jsonb; end if;
  -- The reader's own delete (consent 'delete' row, outbox, challenges, queued sends, payload erasure, subscriber + prefs).
  v_res := public.svc_nl_delete(p_public_id, v_ver, private.nl_now() + interval '5 minutes');
  if coalesce((v_res ->> 'ok')::boolean, false) then return '{"ok":true}'::jsonb; end if;
  -- gone / stale / expired cannot happen under our own lock; never map them to a user state.
  raise exception 'internal' using errcode = 'XX000', detail = coalesce(v_res ->> 'code', 'unknown');
end $$;

create or replace function public.admin_nl_issues(p_include_tests boolean default false, p_cursor text default null,
    p_limit integer default 10) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_now timestamptz;
  v_tests boolean;
  v_lim integer;
  v_rh bytea[];
  v_c_at timestamptz;
  v_c_code text;
  v_up jsonb;
  v_hist jsonb;
  v_next text;
  v_n bigint;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_cursor is not null then
    if p_cursor !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z\|(W-\d{4}-\d{2}-\d{2}|M-\d{4}-\d{2})(-R\d{1,2})?$' then
      raise exception 'invalid_input' using errcode = '22023', detail = 'cursor';
    end if;
    begin
      v_c_at := split_part(p_cursor, '|', 1)::timestamptz;
    exception when others then
      raise exception 'invalid_input' using errcode = '22023', detail = 'cursor';
    end;
    v_c_code := split_part(p_cursor, '|', 2);
  end if;
  v_now := private.nl_now();
  v_tests := coalesce(p_include_tests, false);
  v_lim := least(greatest(coalesce(p_limit, 10), 1), 20);
  v_rh := coalesce((select x.rehearsal_hashes from private.nl_settings x where x.id = 1), '{}'::bytea[]);

  -- Coming up: planned, proposed, locked (at most 20, soonest first).
  select coalesce(jsonb_agg(u.j order by u.eff, u.code), '[]'::jsonb) into v_up
    from (select i.code, private.nl_issue_effective_send(i) as eff, jsonb_build_object(
            'code', i.code, 'kind', i.kind, 'status', i.status, 'stage', i.stage, 'rehearsal', i.rehearsal,
            'period_start', to_char(i.period_start, 'YYYY-MM-DD'), 'period_end', to_char(i.period_end, 'YYYY-MM-DD'),
            'draft_at', to_char((i.draft_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
            'lock_at', to_char((private.nl_issue_effective_lock(i)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
            'send_at', to_char((private.nl_issue_effective_send(i)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
            'fb_send_at', case when i.stage = 'primary' then to_char((i.fb_send_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') end,
            'picks_count', case when i.status = 'locked'
                                then coalesce((select jsonb_array_length(ls.picks) from private.nl_lock_snapshots ls where ls.issue_id = i.id), 0)
                                else (select count(*) from private.nl_picks p where p.issue_id = i.id) end) as j
            from private.nl_issues i
           where i.status in ('planned', 'proposed', 'locked') and (v_tests or not i.rehearsal)
           order by private.nl_issue_effective_send(i), i.code
           limit 20) u;

  -- History: sending, sent, skipped (newest first, keyset paged). One horizon for every number.
  with h as (
    select i.id, i.code, i.kind, i.status, i.rehearsal, i.skip_reason, i.period_start, i.period_end, i.materialized_at,
           private.nl_issue_effective_send(i) as eff,
           private.nl_issue_effective_send(i) >= v_now - interval '90 days' as in_h,
           row_number() over (order by private.nl_issue_effective_send(i) desc, i.code desc) as rn
      from private.nl_issues i
     where i.status in ('sending', 'sent', 'skipped') and (v_tests or not i.rehearsal)
       and (v_c_at is null or (private.nl_issue_effective_send(i), i.code) < (v_c_at, v_c_code))
     order by private.nl_issue_effective_send(i) desc, i.code desc
     limit v_lim + 1),
  o as (
    select x.issue_id,
           count(*) filter (where x.state = 'sent') as accepted,
           count(*) filter (where x.state = 'ambiguous') as unknown,
           count(*) filter (where x.state = 'failed') as failed,
           count(*) filter (where x.state in ('skipped_cap', 'skipped_revoked', 'skipped_late')) as skipped,
           count(*) filter (where x.state in ('queued', 'attempting')) as in_flight
      from private.nl_sends x join h on h.id = x.issue_id
     where h.in_h
     group by x.issue_id),
  d as (
    select x.issue_id,
           count(distinct e.send_ref) filter (where e.type = 'email.delivered') as delivered,
           count(distinct e.send_ref) filter (where e.type = 'email.bounced') as bounced,
           count(distinct e.send_ref) filter (where e.type = 'email.complained') as complained,
           count(*) as matched
      from private.nl_sends x join h on h.id = x.issue_id
      join private.nl_provider_events e on e.send_ref = 'nl:' || x.id::text
     where h.in_h
     group by x.issue_id)
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', h.code, 'kind', h.kind, 'status', h.status, 'rehearsal', h.rehearsal, 'skip_reason', h.skip_reason,
           'period_start', to_char(h.period_start, 'YYYY-MM-DD'), 'period_end', to_char(h.period_end, 'YYYY-MM-DD'),
           'send_at', to_char((h.eff) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'sent_at', to_char((h.materialized_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'picks_count', coalesce(
              (select jsonb_array_length(ss.view -> 'picks') from private.nl_sent_snapshots ss where ss.issue_id = h.id),
              (select jsonb_array_length(ls.picks) from private.nl_lock_snapshots ls where ls.issue_id = h.id),
              (select count(*)::integer from private.nl_picks p where p.issue_id = h.id)),
           'in_horizon', h.in_h,
           'outcome', case when h.in_h and o.issue_id is not null then jsonb_build_object(
               'accepted', o.accepted, 'unknown', o.unknown, 'failed', o.failed, 'skipped', o.skipped, 'in_flight', o.in_flight) end,
           'delivery', case when h.in_h and o.issue_id is not null then jsonb_build_object(
               'delivered', coalesce(d.delivered, 0), 'bounced', coalesce(d.bounced, 0), 'complained', coalesce(d.complained, 0),
               'reports', case when coalesce(d.matched, 0) = 0 and o.accepted + o.unknown >= 1 then 'none_yet' else 'some' end) end,
           'unsub_estimate', case when h.in_h and h.status = 'sent' and not h.rehearsal and h.materialized_at is not null
               then jsonb_build_object('n', coalesce(un.n, 0), 'until_code', nx.code) end)
           order by h.rn) filter (where h.rn <= v_lim), '[]'::jsonb),
         max(case when h.rn = v_lim then to_char((h.eff) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || h.code end),
         max(h.rn)
    into v_hist, v_next, v_n
    from h
    left join o on o.issue_id = h.id
    left join d on d.issue_id = h.id
    -- the window ends at the next ordinary issue that started sending, in (materialized_at, code) order
    left join lateral (select n2.code, n2.materialized_at from private.nl_issues n2
                        where not n2.rehearsal and n2.status in ('sending', 'sent') and n2.materialized_at is not null
                          and (n2.materialized_at, n2.code) > (h.materialized_at, h.code)
                        order by n2.materialized_at, n2.code limit 1) nx on true
    left join lateral (select count(*) as n from (
                         select distinct on (l.email_hash) l.action
                           from private.nl_consent_log l
                          where l.action in ('revoke', 'undo', 'regrant')
                            and l.at >= h.materialized_at and l.at < coalesce(nx.materialized_at, v_now)
                            and not (l.email_hash = any (v_rh))
                          order by l.email_hash, l.at desc, l.id desc) z
                        where z.action = 'revoke') un on true;
  if coalesce(v_n, 0) <= v_lim then v_next := null; end if;
  return jsonb_build_object('as_of', to_char((v_now) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'upcoming', v_up, 'history', v_hist, 'next_cursor', v_next);
end $$;

create or replace function public.admin_nl_issue(p_code text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  i private.nl_issues;
  v_picks jsonb;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_code is null or p_code !~ '^(W-\d{4}-\d{2}-\d{2}|M-\d{4}-\d{2})(-R\d{1,2})?$' then
    raise exception 'invalid_input' using errcode = '22023', detail = 'code';
  end if;
  select * into i from private.nl_issues x where x.code = p_code;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if exists (select 1 from private.nl_sent_snapshots ss where ss.issue_id = i.id) then
    -- As sent (frozen view; kept forever). Attribution by the issue's unique letter: a merged pick freezes the survivor's id.
    select coalesce(jsonb_agg(jsonb_build_object(
             'letter', v.p ->> 'letter', 'title', v.p ->> 'title', 'starts_at', v.p ->> 'starts_at', 'start_day', v.p ->> 'start_day',
             'all_day', coalesce((v.p ->> 'all_day')::boolean, false), 'time_known', coalesce((v.p ->> 'time_known')::boolean, true),
             'venue_name', v.p ->> 'venue_name', 'area_label', v.p ->> 'area_label', 'url_class', v.p ->> 'url_class',
             'chosen_by', pk.chosen_by, 'content_class', coalesce(v.p ->> 'content_class', 'editorial'),
             'headline', coalesce((v.p ->> 'headline')::boolean, false), 'free', coalesce((v.p ->> 'free')::boolean, false))
             order by v.p ->> 'letter'), '[]'::jsonb)
      into v_picks
      from private.nl_sent_snapshots ss
      cross join lateral jsonb_array_elements(ss.view -> 'picks') as v(p)
      left join private.nl_picks pk on pk.issue_id = i.id and pk.letter = (v.p ->> 'letter')
     where ss.issue_id = i.id;
  elsif exists (select 1 from private.nl_lock_snapshots ls where ls.issue_id = i.id) then
    -- Locked: the lock snapshot's picks, read against today's event rows.
    select coalesce(jsonb_agg(jsonb_build_object(
             'letter', v.p ->> 'letter', 'title', e.title, 'starts_at', to_char((e.starts_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'start_day', to_char(e.start_day, 'YYYY-MM-DD'),
             'all_day', coalesce(e.all_day, false), 'time_known', coalesce(e.time_known, true),
             'venue_name', (select vn.name from public.venues vn where vn.id = e.venue_id),
             'area_label', (select a.label from public.areas a where a.slug = e.area),
             'url_class', case when e.organizer_url is not null then 'organizer' when e.ticket_url is not null then 'ticket' else 'site' end,
             'chosen_by', pk.chosen_by, 'content_class', coalesce(pk.content_class, 'editorial'),
             'headline', coalesce((v.p ->> 'headline')::boolean, false), 'free', coalesce(e.price_kind = 'free', false))
             order by v.p ->> 'letter'), '[]'::jsonb)
      into v_picks
      from private.nl_lock_snapshots ls
      cross join lateral jsonb_array_elements(ls.picks) as v(p)
      left join public.events e on e.id = (v.p ->> 'event_id')::uuid
      left join private.nl_picks pk on pk.issue_id = i.id and pk.letter = (v.p ->> 'letter')
     where ls.issue_id = i.id;
  else
    -- Planned / proposed: the live picks.
    select coalesce(jsonb_agg(jsonb_build_object(
             'letter', pk.letter, 'title', e.title, 'starts_at', to_char((e.starts_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'start_day', to_char(e.start_day, 'YYYY-MM-DD'),
             'all_day', coalesce(e.all_day, false), 'time_known', coalesce(e.time_known, true),
             'venue_name', (select vn.name from public.venues vn where vn.id = e.venue_id),
             'area_label', (select a.label from public.areas a where a.slug = e.area),
             'url_class', case when e.organizer_url is not null then 'organizer' when e.ticket_url is not null then 'ticket' else 'site' end,
             'chosen_by', pk.chosen_by, 'content_class', pk.content_class, 'headline', pk.headline,
             'free', coalesce(e.price_kind = 'free', false))
             order by pk.letter), '[]'::jsonb)
      into v_picks
      from private.nl_picks pk left join public.events e on e.id = pk.event_id
     where pk.issue_id = i.id;
  end if;
  return jsonb_build_object(
    'issue', jsonb_build_object('code', i.code, 'kind', i.kind, 'status', i.status, 'stage', i.stage, 'rehearsal', i.rehearsal,
                                'period_start', to_char(i.period_start, 'YYYY-MM-DD'), 'period_end', to_char(i.period_end, 'YYYY-MM-DD'),
                                'skip_reason', i.skip_reason),
    'picks', v_picks,
    'clicks', jsonb_build_object('state', 'off'));
end $$;

create or replace function public.admin_nl_health() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_now timestamptz;
  v_day date;
  v_month date;
  w private.nl_worker;
begin
  if not private.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  v_now := private.nl_now();
  v_day := (v_now at time zone 'UTC')::date;
  v_month := date_trunc('month', v_now at time zone 'UTC')::date;
  select * into w from private.nl_worker x where x.id = 1;
  return jsonb_build_object(
    'as_of', to_char((v_now) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'failures_30d', coalesce((select jsonb_agg(jsonb_build_object('path', f.path, 'state', f.state, 'error_code', f.error_code,
                                                                  'n', f.n, 'last_at', to_char((f.last_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
                                               order by f.last_at desc, f.path, f.error_code)
        from (select 'confirm'::text as path, o.state, coalesce(o.error_code, o.state) as error_code, count(*) as n,
                     max(coalesce(o.done_at, o.created_at)) as last_at
                from private.nl_outbox o
               where o.state in ('failed', 'ambiguous') and coalesce(o.done_at, o.created_at) > v_now - interval '30 days'
               group by o.state, coalesce(o.error_code, o.state)
              union all
              select 'issue'::text, x.state, coalesce(x.error_code, x.state), count(*), max(coalesce(x.done_at, x.not_before))
                from private.nl_sends x
               where x.state in ('failed', 'ambiguous') and coalesce(x.done_at, x.not_before) > v_now - interval '30 days'
               group by x.state, coalesce(x.error_code, x.state)) f), '[]'::jsonb),
    'apply_errors_30d', coalesce((select jsonb_agg(jsonb_build_object('code', z.apply_error, 'n', z.n) order by z.n desc, z.apply_error)
        from (select e.apply_error, count(*) as n from private.nl_provider_events e
               where e.apply_error is not null and e.received_at > v_now - interval '30 days'
               group by e.apply_error) z), '[]'::jsonb),
    'alerts', coalesce((select jsonb_agg(jsonb_build_object(
          'key', a.dedupe_key,
          'kind', case when a.kind in ('budget','budget_month','complaints_warn','complaints_stop','issue_done','no_sweep','gate_hash','issue_error','budget_error','plan_error','close_error','send_config','provider_backlog','retention_failed','limits_unreadable','supabase_pro') then a.kind else 'other' end,
          'created_at', to_char((a.created_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'owner_emailed_at', to_char((a.emailed_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'queued_at', to_char((a.queued_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
          'detail', case when jsonb_typeof(a.detail) = 'object' then coalesce((
              select jsonb_object_agg(k.key, k.value) from jsonb_each(a.detail) k
               where case
                 when jsonb_typeof(k.value) = 'number' then
                   ((a.kind in ('budget','budget_month') and k.key in ('demand','limit'))
                    or (a.kind in ('complaints_warn','complaints_stop') and k.key in ('complaints','sends'))
                    or (a.kind = 'issue_done' and k.key in ('queued','attempting','sent','failed','ambiguous',
                                                           'skipped_cap','skipped_revoked','skipped_late')))
                   and k.value::numeric between 0 and 2147483647 and k.value::numeric = trunc(k.value::numeric)
                 when jsonb_typeof(k.value) = 'string' then
                   (a.kind in ('no_sweep','gate_hash') and k.key = 'code' and (k.value #>> '{}') ~ '^(W-[0-9]{4}-[0-9]{2}-[0-9]{2}|M-[0-9]{4}-[0-9]{2})(-R[0-9]{1,2})?$')
                   or (a.kind = 'send_config' and k.key = 'code' and (k.value #>> '{}') in ('url_missing','secret_missing','url_bad'))
                   or (a.kind in ('issue_error','budget_error','plan_error','close_error') and k.key = 'sqlstate' and (k.value #>> '{}') ~ '^[0-9A-Z]{5}$')
                   or (a.kind = 'issue_error' and k.key = 'step' and (k.value #>> '{}') in ('draft','lock'))
                 else false end), '{}'::jsonb)
            else '{}'::jsonb end)
          order by a.created_at desc, a.dedupe_key)
        from (select x.* from private.nl_alerts x order by x.created_at desc, x.dedupe_key limit 30) a), '[]'::jsonb),
    'worker', jsonb_build_object('lease_until', to_char((w.lease_until) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'retention_day', to_char(w.retention_day, 'YYYY-MM-DD'),
                                 'issues_retention_day', to_char(w.issues_retention_day, 'YYYY-MM-DD')),
    'other_mail_seen', jsonb_build_object(
        'utc_day', (select count(*) from private.nl_provider_events e
                     where e.type = 'email.sent' and e.send_ref is null
                       and e.received_at >= (v_day::timestamp at time zone 'UTC')
                       and e.received_at < ((v_day + 1)::timestamp at time zone 'UTC')),
        'month', (select count(*) from private.nl_provider_events e
                   where e.type = 'email.sent' and e.send_ref is null
                     and e.received_at >= (v_month::timestamp at time zone 'UTC')
                     and e.received_at < ((v_month + interval '1 month') at time zone 'UTC'))));
end $$;

-- Restore the cumulative EXECUTE allowlist after function definitions.
revoke all on all tables    in schema public, private from service_role;
revoke all on all sequences in schema public, private from service_role;
revoke execute on all functions in schema public  from public, anon, authenticated, service_role;
revoke execute on all functions in schema private from public, anon, authenticated, service_role;

grant execute on function public.list_sources_public() to anon, authenticated;
grant execute on function public.list_events(integer) to anon, authenticated;
grant execute on function public.admin_whoami() to authenticated;
grant execute on function public.admin_set_source_enabled(text, boolean) to authenticated;
grant execute on function public.admin_list_sources() to authenticated;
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
grant execute on function public.public_nl_latest_picks() to anon, authenticated;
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
-- #255 S1: the six staff-only Newsletter tab functions (authenticated; the body gate is private.is_admin()).
grant execute on function public.admin_nl_overview(boolean) to authenticated;
grant execute on function public.admin_nl_subscribers(text, text, boolean, text, integer) to authenticated;
grant execute on function public.admin_nl_remove(uuid) to authenticated;
grant execute on function public.admin_nl_issues(boolean, text, integer) to authenticated;
grant execute on function public.admin_nl_issue(text) to authenticated;
grant execute on function public.admin_nl_health() to authenticated;
