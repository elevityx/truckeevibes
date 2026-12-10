-- Amendment E1: add free flag to materialized newsletter pick views.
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
      'free', (e.price_kind = 'free'),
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
