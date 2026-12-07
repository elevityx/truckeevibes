-- Categories: one main + secondaries; Food & drink rules (#192 Slice 1; Spec_Food_Drink_S1 r1.1, Plan_Food_Drink r2.1 section 3).
-- Parts: 1 valid_reason_code (+cat:venue_kind, 24 codes); 2 adult_signal (+7 phrases); 3 categories.sort = main order (guarded);
-- 4 private.list_matches / private.main_list; 5 newsletter caps by main (nl_sel_fits, nl_select; nl_candidates is NOT touched, so the
-- merged 20261202000200 still re-applies); 6 summary refresh; 7 fetch-cache reset (every enabled source is due now); 8 cumulative
-- EXECUTE allowlist; 9 self-check. Re-run contract: applying this file again is a no-op (the cache reset only re-queues).

-- 1 reason codes
create or replace function private.valid_reason_code(p text) returns boolean
language sql immutable set search_path = '' as $$
  select p ~ '^[a-z0-9_:]{1,40}$' and p = any (array[
    'cat:source_map','cat:title_kw','cat:desc_kids','cat:desc_family','cat:default',
    'price:text_free','price:text_paid','price:text_donation','price:desc_free','price:title_free','price:neg_blocked','price:unknown',
    'age:21_admission','age:18_admission','age:adult_phrase','age:all_ages','age:family','age:ambiguous','age:unknown',
    'conflict:adult','conflict:adult_signal','notice:cancel_sibling','price:source_free','cat:venue_kind']::text[])
$$;

-- 2 adult word list: twin of ADULT_WORDS in ingest/core/classify.ts (scripts/parity-cases.test.mjs compares them)
create or replace function private.adult_signal(t text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(t ~ '\m(21|18|bar|bars|pub|pubs|crawl|cocktail|cocktails|happy hour|brewery|breweries|brewing|brewpub|taproom|tap room|alehouse|ale works|ale house|winery|wine|wines|beer|beers|saloon|tavern|lounge|cantina|casino|nightclub|club|burlesque|drag|speakeasy|distillery|spirits|tequila|whiskey|whisky|margarita|mimosa|bottomless|tap haus|tap house|tasting room|tasting rooms|public house|brewfest|beerfest|tap takeover|tap takeovers|happy hours)\M', false)
$$;

-- 3 category sort = main order. Guard: the live state must be the pre-image or the post-image, else stop.
do $$ declare v text := (select string_agg(slug || ':' || sort, ',' order by slug) from public.categories); begin
  if v not in (
    -- pre-image (today)
    'arts:6,community:7,family:4,food-drink:2,halloween-fall:13,holiday:12,kids:5,learning:11,markets:8,members-only:15,music:1,nightlife:10,outdoors:3,schools:14,sports:9',
    -- post-image (this migration already applied)
    'arts:3,community:7,family:6,food-drink:5,halloween-fall:13,holiday:12,kids:1,learning:11,markets:8,members-only:15,music:2,nightlife:10,outdoors:4,schools:14,sports:9')
  then raise exception 'categories_main_sort_state %', v; end if; end $$;
update public.categories c set sort = x.s from (values ('kids',1),('music',2),('arts',3),('outdoors',4),('food-drink',5),('family',6),('community',7),
  ('markets',8),('sports',9),('nightlife',10),('learning',11),('holiday',12),('halloween-fall',13),('schools',14),('members-only',15)) x(slug, s)
 where c.slug = x.slug and c.sort is distinct from x.s;

-- 4 list matching: twin of LISTS[].match + MAIN_ORDER in src/lib/lists.ts (scripts/fixtures/main-list-cases.json pins both sides)
create or replace function private.list_matches(p_cats text[], p_age text) returns text[]
language sql immutable set search_path = '' as $$
  select array_remove(array[
    case when 'kids' = any(coalesce(p_cats,'{}')) and coalesce(p_age,'unknown') not in ('18_plus','21_plus') then 'kids' end,
    case when 'music' = any(coalesce(p_cats,'{}')) then 'music' end,
    case when 'arts' = any(coalesce(p_cats,'{}')) then 'art' end,
    case when 'outdoors' = any(coalesce(p_cats,'{}')) then 'outdoors' end,
    case when 'food-drink' = any(coalesce(p_cats,'{}')) then 'food-drink' end,
    case when ('family' = any(coalesce(p_cats,'{}')) or 'kids' = any(coalesce(p_cats,'{}')) or p_age in ('all_ages','family'))
          and coalesce(p_age,'unknown') not in ('18_plus','21_plus') then 'family' end,
    case when p_age = '21_plus' then '21-plus' end]::text[], null)
$$;
create or replace function private.main_list(p_cats text[], p_age text) returns text
language sql immutable set search_path = '' as $$
  select coalesce((private.list_matches(p_cats, p_age))[1], 'other')
$$;

-- 5 newsletter caps by main (bodies from 20261202000200_newsletter_issues.sql; changed lines inside -- #192 begin / end)
create or replace function private.nl_sel_fits(p_monthly boolean, p_event uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare c record;
begin
  select * into c from pg_temp.nl_sel s where s.event_id = p_event;
  if not found or c.picked then return false; end if;
  if (select count(*) from pg_temp.nl_sel s where s.picked) >= 12 then return false; end if;
  -- #192 begin
  if c.main <> 'other' then
    -- a list-main event is capped only by its main (a nightlife tag on two bands must not block trivia or Country Fridays)
    if (select count(*) from pg_temp.nl_sel s where s.picked and not s.hidden and s.main = c.main) >= 2 then return false; end if;
  else
    -- an 'other' event keeps today's per-tag cap, counted among picked 'other' rows only (no shared 'other' bucket)
    if exists (select 1 from unnest(c.cats) cat
                where (select count(*) from pg_temp.nl_sel s where s.picked and not s.hidden and s.main = 'other' and s.cats @> array[cat]) >= 2) then
      return false;
    end if;
  end if;
  -- #192 end
  if c.venue_id is not null and (select count(*) from pg_temp.nl_sel s where s.picked and not s.hidden and s.venue_id = c.venue_id) >= 2 then
    return false;
  end if;
  if p_monthly and (select count(*) from pg_temp.nl_sel s where s.picked and not s.hidden
                     and to_char(s.start_day, 'IYYY-IW') = to_char(c.start_day, 'IYYY-IW')) >= 4 then
    return false;
  end if;
  return true;
end $$;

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
    -- #192 begin
    select c.event_id, c.score, c.reason, c.cats, c.town, c.venue_id, c.starts_at, c.start_day, c.price_kind, c.excluded,
           false as picked, 0 as seq, false as in_view, false as is_headline, false as hidden,
           e.age, private.main_list(c.cats, e.age) as main
      from private.nl_candidates(p_issue) c join public.events e on e.id = c.event_id;
    -- #192 end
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
    -- #192 begin
    insert into pg_temp.nl_sel (event_id, score, reason, cats, excluded, picked, seq, in_view, is_headline, hidden, age, main)
    select p.event_id, p.score, p.reason, '{}'::text[], 'not_visible', true, 0, false, false, true, null::text, 'other'
    -- #192 end
      from private.nl_picks p
     where p.issue_id = p_issue and p.chosen_by = 'owner' and not exists (select 1 from pg_temp.nl_sel s where s.event_id = p.event_id);
  end if;
  -- needs: Kids/Family, then Free
  if not exists (select 1 from pg_temp.nl_sel s where s.picked and not s.hidden and 'family' = any(private.list_matches(s.cats, s.age))) then  -- #192
    for r in select s.event_id from pg_temp.nl_sel s where not s.picked and s.excluded is null and not s.in_view
                and 'family' = any(private.list_matches(s.cats, s.age)) order by s.score desc, s.starts_at, s.event_id loop  -- #192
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
  -- #192 begin
  while (select count(distinct s.main) from pg_temp.nl_sel s where s.picked and not s.hidden and s.main <> 'other') < 3 loop
    ev := null;
    for r in select s.event_id, s.main from pg_temp.nl_sel s where not s.picked and s.excluded is null and not s.in_view
              order by s.score desc, s.starts_at, s.event_id loop
      if r.main <> 'other' and not exists (select 1 from pg_temp.nl_sel p where p.picked and not p.hidden and p.main = r.main)
         and private.nl_sel_fits(monthly, r.event_id) then ev := r.event_id; exit; end if;
    end loop;
    exit when ev is null;
    n := n + 1; update pg_temp.nl_sel s set picked = true, seq = n where s.event_id = ev;
  end loop;
  -- #192 end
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


-- 6 summary refresh (the re-sort changes the noun of kids-first multi-tag rows); runs through the before-update triggers
do $$ declare n int; begin
  select count(*) into n from public.events e
   where e.merged_into is null and not ('summary' = any (e.locked_fields)) and e.summary is distinct from private.template_summary(e);
  raise notice 'categories_main: % summaries to refresh', n;
end $$;
update public.events e set summary = private.template_summary(e)
 where e.merged_into is null and not ('summary' = any (e.locked_fields)) and e.summary is distinct from private.template_summary(e);

-- 7 fetch-cache reset: permitted enabled sources are due now, so the next runs re-classify every live item with c6
update public.sources set etag = null, last_modified = null, content_hash = null, next_due_at = now() where enabled and terms_recheck_at > now();

-- 8 Grants (cumulative): block identical to the newest prior block (20261207000200_takedown_act.sql end; same grant list as 20261207000100).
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

-- 9 self-check
do $$ begin
  if (select count(*) from unnest(array[
    'cat:source_map','cat:title_kw','cat:desc_kids','cat:desc_family','cat:default',
    'price:text_free','price:text_paid','price:text_donation','price:desc_free','price:title_free','price:neg_blocked','price:unknown',
    'age:21_admission','age:18_admission','age:adult_phrase','age:all_ages','age:family','age:ambiguous','age:unknown',
    'conflict:adult','conflict:adult_signal','notice:cancel_sibling','price:source_free','cat:venue_kind']::text[]) c(code) where private.valid_reason_code(code)) <> 24
     or private.valid_reason_code('cat:venue_made_up') then raise exception 'categories_main_state reason_code'; end if;
  if (select string_agg(slug, ',' order by sort) from public.categories) not like 'kids,music,arts,outdoors,food-drink,family%' then raise exception 'categories_main_state sort'; end if;
  if private.main_list('{arts,kids}', 'unknown') is distinct from 'kids'
     or private.main_list('{arts,music}', 'unknown') is distinct from 'music'
     or private.main_list('{food-drink,music}', '21_plus') is distinct from 'music'
     or private.main_list('{nightlife}', '21_plus') is distinct from '21-plus'
     or private.main_list('{}', 'all_ages') is distinct from 'family'
     or private.main_list('{community}', 'unknown') is distinct from 'other' then raise exception 'categories_main_state main_list'; end if;
  if not private.adult_signal('tahoe tap haus') or not private.adult_signal('happy hours') or private.adult_signal('pancake breakfast') then
    raise exception 'categories_main_state adult_signal'; end if;
  if pg_get_function_result('private.nl_candidates(uuid)'::regprocedure) is distinct from
     'TABLE(event_id uuid, base integer, buzz integer, score integer, cats text[], town text, venue_id uuid, starts_at timestamp with time zone, start_day date, price_kind text, excluded text, reason text)'
    then raise exception 'categories_main_state nl_candidates'; end if;
end $$;
