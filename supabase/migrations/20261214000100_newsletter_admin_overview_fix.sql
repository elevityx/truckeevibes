-- #282: weekly sign-up bars exclude rehearsal addresses the same way the overview tiles do
-- (hash in rehearsal_hashes, or a subscriber with rehearsal = true). create or replace only;
-- existing EXECUTE grants stay (no grant change). Idempotent.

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
                    and (v_tests or not (
                      l.email_hash = any (v_rh)
                      or exists (
                        select 1 from private.nl_subscribers sub
                         where sub.email_hash = l.email_hash and sub.rehearsal)))
                  group by 1) c on c.wk = w.d),
    'switches', jsonb_build_object('enroll_open', coalesce(s.enroll_open, false), 'send_on', coalesce(s.send_on, false)),
    'next', (select jsonb_build_object('code', i.code, 'kind', i.kind, 'send_at', to_char((private.nl_issue_effective_send(i)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
               from private.nl_issues i
              where not i.rehearsal and i.status in ('planned', 'proposed', 'locked')
                and private.nl_issue_effective_send(i) > v_now
              order by private.nl_issue_effective_send(i), i.code
              limit 1));
end $$;
