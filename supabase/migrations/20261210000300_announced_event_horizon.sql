-- A confirmed date already returned by a permitted source can be published a year ahead.
-- This changes no calendar crawl, source permission or event-duration limit. CREATE OR REPLACE preserves the existing grants.

create or replace function private.clean_source_item(s public.sources, item jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_tz text := private.region_tz();
  v_iso text := '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$';
  v_key text; v_title text; v_cut text;
  v_start timestamptz; v_end timestamptz; v_all_day boolean := false; v_sd date; v_ed date; v_tk boolean := true;
  v_url text; v_host text; v_turl text; v_vn text; v_addr text; v_town text; v_lat double precision; v_lng double precision;
  v_pk text := 'unknown'; v_pmin numeric; v_pmax numeric; v_age text := 'unknown'; v_cats text[] := '{}';
  v_cancel boolean := false; v_series text;
  -- R4a begin
  v_reasons text[] := '{}';
  -- R4a end
begin
  if jsonb_typeof(item) is distinct from 'object' then return jsonb_build_object('reject', 'item'); end if;

  -- externalKey: 1-400 chars
  if private.jt(item, 'externalKey') <> 'string' then return jsonb_build_object('reject', 'external_key'); end if;
  v_key := item ->> 'externalKey';
  if char_length(v_key) not between 1 and 400 then return jsonb_build_object('reject', 'external_key'); end if;

  -- title: strip control chars, collapse spaces, no markup, no blocked term, >= 3 chars, cut to 80 at a word boundary
  if private.jt(item, 'title') <> 'string' then return jsonb_build_object('reject', 'title'); end if;
  v_title := private.clean_text(item ->> 'title');
  if v_title ~ '[<>]' or private.has_blocked_term(v_title) or char_length(v_title) < 3 then
    return jsonb_build_object('reject', 'title');
  end if;
  if char_length(v_title) > 80 then
    v_cut := left(v_title, 80);
    if substr(v_title, 81, 1) <> ' ' then v_cut := regexp_replace(v_cut, '\s+\S*$', ''); end if;
    v_cut := btrim(v_cut);
    v_title := case when v_cut = '' then left(v_title, 80) else v_cut end;
  end if;
  if char_length(private.normalize_title(v_title)) < 3 then return jsonb_build_object('reject', 'title'); end if;

  -- allDay, startsAt, endsAt
  if private.jt(item, 'allDay') = 'boolean' then v_all_day := (item ->> 'allDay')::boolean;
  elsif private.jt(item, 'allDay') <> 'null' then return jsonb_build_object('reject', 'all_day'); end if;

  if v_all_day then
    if private.jt(item, 'startDate') <> 'string' or private.jt(item, 'endDate') <> 'string'
       or (item ->> 'startDate') !~ '^\d{4}-\d{2}-\d{2}$' or (item ->> 'endDate') !~ '^\d{4}-\d{2}-\d{2}$' then
      return jsonb_build_object('reject', 'dates');
    end if;
    begin
      v_sd := (item ->> 'startDate')::date; v_ed := (item ->> 'endDate')::date;
    exception when others then return jsonb_build_object('reject', 'dates');
    end;
    if v_ed <= v_sd or v_ed - v_sd > 120 then return jsonb_build_object('reject', 'dates'); end if;
    v_start := v_sd::timestamp at time zone v_tz;       -- local midnight of the first day
    v_end := v_ed::timestamp at time zone v_tz;         -- exclusive end, local midnight
    v_tk := false;
  else
    if private.jt(item, 'startsAt') <> 'string' or (item ->> 'startsAt') !~ v_iso then return jsonb_build_object('reject', 'starts_at'); end if;
    begin
      v_start := (item ->> 'startsAt')::timestamptz;
    exception when others then return jsonb_build_object('reject', 'starts_at');
    end;
    if private.jt(item, 'endsAt') <> 'null' then
      if private.jt(item, 'endsAt') <> 'string' or (item ->> 'endsAt') !~ v_iso then return jsonb_build_object('reject', 'ends_at'); end if;
      begin
        v_end := (item ->> 'endsAt')::timestamptz;
      exception when others then return jsonb_build_object('reject', 'ends_at');
      end;
    end if;
    if private.jt(item, 'timeKnown') = 'boolean' then v_tk := (item ->> 'timeKnown')::boolean;
    elsif private.jt(item, 'timeKnown') <> 'null' then return jsonb_build_object('reject', 'time_known'); end if;
  end if;
  if v_start < now() - interval '1 day' or (v_start at time zone v_tz)::date > (now() at time zone v_tz)::date + 366 then return jsonb_build_object('reject', 'window'); end if;
  if v_end is not null and (v_end <= v_start or v_end > v_start + interval '120 days') then return jsonb_build_object('reject', 'ends_at'); end if;
  -- R4a begin
  if private.is_notice_title(v_title, private.notice_sibling_exists(v_title, s.id, (v_start at time zone v_tz)::date)) then
    return jsonb_build_object('reject', 'notice');
  end if;
  -- R4a end

  -- url must be https, valid, and on an allowed host (or a subdomain of one); ticketUrl only needs to be valid
  if private.jt(item, 'url') <> 'null' then
    if private.jt(item, 'url') <> 'string' or not private.valid_event_url(item ->> 'url') then return jsonb_build_object('reject', 'url'); end if;
    v_url := item ->> 'url';
    v_host := substring(lower(v_url) from '^https://([^/?#]+)');
    if not exists (select 1 from unnest(s.allowed_hosts) h where v_host = lower(h) or v_host like '%.' || lower(h)) then
      return jsonb_build_object('reject', 'url_host');
    end if;
  end if;
  if private.jt(item, 'ticketUrl') <> 'null' then
    if private.jt(item, 'ticketUrl') <> 'string' or not private.valid_event_url(item ->> 'ticketUrl') then return jsonb_build_object('reject', 'ticket_url'); end if;
    v_turl := item ->> 'ticketUrl';
  end if;

  -- venue
  if private.jt(item, 'venueName') <> 'null' then
    if private.jt(item, 'venueName') <> 'string' then return jsonb_build_object('reject', 'venue'); end if;
    v_vn := nullif(private.clean_text(item ->> 'venueName'), '');
    if v_vn is not null and (char_length(v_vn) > 80 or v_vn ~ '[<>]') then return jsonb_build_object('reject', 'venue'); end if;
  end if;
  if private.jt(item, 'address') <> 'null' then
    if private.jt(item, 'address') <> 'string' then return jsonb_build_object('reject', 'address'); end if;
    v_addr := nullif(private.clean_text(item ->> 'address'), '');
    if v_addr is not null and (char_length(v_addr) > 160 or v_addr ~ '[<>]') then return jsonb_build_object('reject', 'address'); end if;
  end if;
  if private.is_non_place(v_vn) then v_vn := null; v_addr := null; end if;   -- A8.1: a URL or letterless LOCATION is not a venue
  if private.jt(item, 'town') <> 'null' then
    if private.jt(item, 'town') <> 'string' then return jsonb_build_object('reject', 'town'); end if;
    v_town := nullif(private.clean_text(item ->> 'town'), '');
    if v_town is not null and (char_length(v_town) > 60 or v_town ~ '[<>]') then return jsonb_build_object('reject', 'town'); end if;
  end if;
  if private.jt(item, 'lat') = 'number' and private.jt(item, 'lng') = 'number' then
    v_lat := (item ->> 'lat')::double precision; v_lng := (item ->> 'lng')::double precision;
    if v_lat not between -90 and 90 or v_lng not between -180 and 180 then return jsonb_build_object('reject', 'coords'); end if;
  elsif private.jt(item, 'lat') <> 'null' or private.jt(item, 'lng') <> 'null' then
    return jsonb_build_object('reject', 'coords');      -- both or neither, numbers only
  end if;

  -- price and age: text hints are length-checked (classified in the runner); the enums are re-validated here
  if private.jt(item, 'priceText') <> 'null' and (private.jt(item, 'priceText') <> 'string' or char_length(item ->> 'priceText') > 80) then
    return jsonb_build_object('reject', 'price_text');
  end if;
  if private.jt(item, 'ageText') <> 'null' and (private.jt(item, 'ageText') <> 'string' or char_length(item ->> 'ageText') > 80) then
    return jsonb_build_object('reject', 'age_text');
  end if;
  if private.jt(item, 'priceKind') <> 'null' then
    if private.jt(item, 'priceKind') <> 'string' or (item ->> 'priceKind') not in ('free', 'paid', 'donation', 'unknown') then return jsonb_build_object('reject', 'price_kind'); end if;
    v_pk := item ->> 'priceKind';
  end if;
  if private.jt(item, 'priceMin') <> 'null' then
    if private.jt(item, 'priceMin') <> 'number' or (item ->> 'priceMin')::numeric not between 0 and 99999.99 then return jsonb_build_object('reject', 'price'); end if;
    v_pmin := (item ->> 'priceMin')::numeric;
  end if;
  if private.jt(item, 'priceMax') <> 'null' then
    if private.jt(item, 'priceMax') <> 'number' or (item ->> 'priceMax')::numeric not between 0 and 99999.99 then return jsonb_build_object('reject', 'price'); end if;
    v_pmax := (item ->> 'priceMax')::numeric;
  end if;
  if v_pmin is not null and v_pmax is not null and v_pmin > v_pmax then return jsonb_build_object('reject', 'price'); end if;
  if private.jt(item, 'age') <> 'null' then
    if private.jt(item, 'age') <> 'string' or (item ->> 'age') not in ('all_ages', 'family', '18_plus', '21_plus', 'unknown') then return jsonb_build_object('reject', 'age'); end if;
    v_age := item ->> 'age';
  end if;

  -- categories: only known slugs survive
  if private.jt(item, 'categoriesHint') <> 'null' then
    if private.jt(item, 'categoriesHint') <> 'array' then return jsonb_build_object('reject', 'categories'); end if;
    if exists (select 1 from jsonb_array_elements(item -> 'categoriesHint') c where jsonb_typeof(c) <> 'string') then return jsonb_build_object('reject', 'categories'); end if;
    v_cats := array(select distinct c from jsonb_array_elements_text(item -> 'categoriesHint') c
                     where c in (select k.slug from public.categories k) order by c);
  end if;

  if private.jt(item, 'cancelled') = 'boolean' then v_cancel := (item ->> 'cancelled')::boolean;
  elsif private.jt(item, 'cancelled') <> 'null' then return jsonb_build_object('reject', 'cancelled'); end if;
  if private.jt(item, 'seriesUid') <> 'null' then
    if private.jt(item, 'seriesUid') <> 'string' or char_length(item ->> 'seriesUid') not between 1 and 300 then return jsonb_build_object('reject', 'series'); end if;
    v_series := item ->> 'seriesUid';
  end if;

  -- R4a begin
  -- tagReasons: absent/null -> none; must be an array of strings; unknown codes dropped, duplicates removed, order kept, at most 16
  if private.jt(item, 'tagReasons') <> 'null' then
    if private.jt(item, 'tagReasons') <> 'array' then return jsonb_build_object('reject', 'tag_reasons'); end if;
    if exists (select 1 from jsonb_array_elements(item -> 'tagReasons') c where jsonb_typeof(c) <> 'string') then return jsonb_build_object('reject', 'tag_reasons'); end if;
    v_reasons := array(select c from jsonb_array_elements_text(item -> 'tagReasons') with ordinality t(c, o)
                        where private.valid_reason_code(c) group by c order by min(o) limit 16);
  end if;
  -- DR12 mirror: an adult-age item or one carrying an adult/conflict reason never keeps kids or family (fail-closed)
  if v_age in ('18_plus', '21_plus') or exists (select 1 from unnest(v_reasons) r where r like 'conflict:%' or r like 'age:21%' or r like 'age:18%') then
    v_cats := array_remove(array_remove(v_cats, 'kids'), 'family');
  end if;
  -- R4a end

  -- suppressions (host / url_prefix on the link)
  if v_url is not null and exists (
       select 1 from public.suppressions x
        where (x.kind = 'host' and (v_host = lower(x.value) or right(v_host, char_length(x.value) + 1) = '.' || lower(x.value)))
           or (x.kind = 'url_prefix' and left(v_url, char_length(x.value)) = x.value)) then
    return jsonb_build_object('reject', 'suppressed');
  end if;

  return jsonb_build_object('external_key', v_key, 'series_uid', v_series,
    -- R4a begin
    'tag_reasons', to_jsonb(v_reasons),   -- a sibling of facts, never hashed (DR11)
    -- R4a end
    'facts', jsonb_build_object(
    'title', v_title,
    'starts_at', to_char(v_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'ends_at', case when v_end is null then null else to_char(v_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') end,
    'all_day', v_all_day, 'start_date', v_sd, 'end_date', v_ed, 'time_known', v_tk,
    'venue_name', v_vn, 'address', v_addr, 'town', v_town, 'lat', v_lat, 'lng', v_lng,
    'url', v_url, 'ticket_url', v_turl, 'price_kind', v_pk, 'price_min', v_pmin, 'price_max', v_pmax,
    'age', v_age, 'categories', to_jsonb(v_cats), 'cancelled', v_cancel));
end $$;

create or replace function public.list_events(p_days integer default 120)
returns table (id uuid, slug text, title text, summary text, starts_at timestamptz, ends_at timestamptz, all_day boolean,
               start_date date, end_date date, time_known boolean, venue text, address text, town text, area text,
               lat double precision, lng double precision, categories text[], price_kind text, price_min numeric,
               price_max numeric, age text, featured boolean, url text, ticket_url text, sources text[])
language sql stable security definer set search_path = '' as $$
  select e.id, e.slug, e.title, e.summary, e.starts_at, e.ends_at, e.all_day, e.start_date, e.end_date, e.time_known,
         v.name, v.address, v.town, e.area, v.lat, v.lng,
         coalesce((select array_agg(c.category order by k.sort, c.category) from public.event_categories c
                    join public.categories k on k.slug = c.category where c.event_id = e.id), '{}'),
         e.price_kind, e.price_min, e.price_max, e.age, e.featured, e.organizer_url, e.ticket_url,
         coalesce((select array_agg(n order by n) from (select distinct s.name as n from public.source_events se
                    join public.sources s on s.id = se.source_id where se.cluster_id = e.id and se.source_status <> 'gone') x), '{}')
    from public.events e left join public.venues v on v.id = e.venue_id
   where e.status = 'published' and e.merged_into is null
     and coalesce(e.ends_at, e.starts_at + interval '3 hours') > now() - interval '1 hour'
     and e.starts_at < case when p_days >= 366 then (((now() at time zone 'America/Los_Angeles')::date + 367)::timestamp at time zone 'America/Los_Angeles')
                            else now() + make_interval(days => greatest(coalesce(p_days, 120), 1)) end
   order by e.starts_at, e.id
   -- The historical short-window API keeps its hard cap. The website reads longer windows using a cursor in batches of 2,000.
   limit case when p_days > 120 then null else 2000 end
$$;

create or replace function public.list_event_pages()
returns jsonb
language sql stable security definer set search_path = '' as $$
  with recursive pg as (
    select e.*, case when e.status = 'cancelled' then 'cancelled'
                     when coalesce(e.ends_at, e.starts_at + interval '3 hours') > now() - interval '1 hour' then 'upcoming'
                     else 'ended' end as st
      from public.events e
     where e.merged_into is null and e.published_at is not null and e.status in ('published', 'cancelled')
       and e.starts_at < (((now() at time zone 'America/Los_Angeles')::date + 367)::timestamp at time zone 'America/Los_Angeles')
       and coalesce(e.ends_at, e.starts_at + interval '3 hours') > now() - interval '30 days'),
  pages as (select * from pg order by pg.starts_at, pg.slug limit 3000),
  rd0 as (
    select l.id, l.slug as loser, l.merged_into
      from public.events l
     where l.merged_into is not null and l.published_at is not null and not private.event_matches_suppression(l)
       and exists (select 1 from public.event_changes c1 join public.event_changes c2
                     on c2.event_id = c1.event_id and c2.at = c1.at and c2.decided_by = c1.decided_by
                    where c1.event_id = l.id and c1.field = 'status' and c1.new_value = '"hidden"'::jsonb
                      and c1.old_value in ('"published"'::jsonb, '"cancelled"'::jsonb)
                      and c2.field = 'merged_into' and c2.new_value = to_jsonb(l.merged_into))),
  chain as (
    select r.loser, r.merged_into as cur, 1 as depth, array[r.id, r.merged_into] as seen
      from rd0 r
    union all
    select c.loser, e.merged_into, c.depth + 1, c.seen || e.merged_into
      from chain c join public.events e on e.id = c.cur
     where e.merged_into is not null and c.depth < 10 and e.merged_into <> all (c.seen)),
  rd as (
    select ch.loser, s.slug as survivor from chain ch join pages s on s.id = ch.cur),
  redirects as (select * from rd order by rd.loser limit 1000),
  page_json as (
    select p.starts_at, p.slug,
           case when p.st = 'upcoming' then jsonb_build_object('slug', p.slug, 'pageState', p.st)
           else jsonb_build_object(
             'slug', p.slug, 'pageState', p.st, 'title', p.title, 'summary', p.summary,
             'startsAt', p.starts_at, 'endsAt', p.ends_at, 'allDay', p.all_day, 'startDate', p.start_date,
             'endDate', p.end_date, 'timeKnown', p.time_known, 'venue', v.name, 'address', v.address,
             'town', v.town, 'lat', v.lat, 'lng', v.lng,
             'categories', coalesce((select array_agg(c.category order by k.sort, c.category) from public.event_categories c
                              join public.categories k on k.slug = c.category where c.event_id = p.id), '{}'::text[]),
             'priceKind', p.price_kind, 'priceMin', p.price_min, 'priceMax', p.price_max, 'age', p.age,
             'url', p.organizer_url,
             'sources', coalesce((select array_agg(n order by n) from (select distinct s.name as n from public.source_events se
                              join public.sources s on s.id = se.source_id where se.cluster_id = p.id and se.source_status <> 'gone') x), '{}'::text[]))
           end as j
      from pages p left join public.venues v on v.id = p.venue_id)
  select jsonb_build_object(
    'v', 1,
    'pageTotal', (select count(*) from pg),
    'redirectTotal', (select count(*) from rd),
    'pageCapHit', (select count(*) from pg) > 3000,
    'redirectCapHit', (select count(*) from rd) > 1000,
    'pages', coalesce((select jsonb_agg(pj.j order by pj.starts_at, pj.slug) from page_json pj), '[]'::jsonb),
    'redirects', coalesce((select jsonb_agg(jsonb_build_object('slug', r.loser, 'redirectSlug', r.survivor) order by r.loser)
                             from redirects r), '[]'::jsonb))
$$;

create or replace function private.list_gone_pages()
returns jsonb
language sql stable set search_path = '' as $$
  with recursive latest_status as (
    select distinct on (c.event_id) c.event_id, c.decided_by, c.at
      from public.event_changes c
     where c.field = 'status'
     order by c.event_id, c.at desc, c.id desc
  ),
  gone_roots as (
    select e.id, e.slug, ls.at as takedown_at
      from public.events e
      join latest_status ls on ls.event_id = e.id
     where e.merged_into is null
       and e.status = 'hidden'
       and e.published_at is not null
       and e.slug ~ '^[a-z0-9-]{3,60}-[a-z0-9]{6}$'
       and ls.decided_by in ('rule:takedown_hide', 'rule:takedown_stop')
       and ls.at >= now() - interval '30 days'
       and e.starts_at < (((now() at time zone 'America/Los_Angeles')::date + 367)::timestamp at time zone 'America/Los_Angeles')
       and coalesce(e.ends_at, e.starts_at + interval '3 hours') > now() - interval '30 days'
  ),
  rd0 as (
    select l.id as loser_id, l.slug as loser_slug, l.merged_into
      from public.events l
     where l.merged_into is not null and l.published_at is not null
       and l.slug ~ '^[a-z0-9-]{3,60}-[a-z0-9]{6}$'
       and exists (select 1 from public.event_changes c1 join public.event_changes c2
                     on c2.event_id = c1.event_id and c2.at = c1.at and c2.decided_by = c1.decided_by
                    where c1.event_id = l.id and c1.field = 'status' and c1.new_value = '"hidden"'::jsonb
                      and c1.old_value in ('"published"'::jsonb, '"cancelled"'::jsonb)
                      and c2.field = 'merged_into' and c2.new_value = to_jsonb(l.merged_into))),
  chain as (
    select r.loser_id, r.loser_slug, r.merged_into as cur, 1 as depth, array[r.loser_id, r.merged_into] as seen
      from rd0 r
    union all
    select c.loser_id, c.loser_slug, e.merged_into, c.depth + 1, c.seen || e.merged_into
      from chain c join public.events e on e.id = c.cur
     where e.merged_into is not null and c.depth < 10 and e.merged_into <> all (c.seen)
  ),
  gone_losers as (
    select distinct c.loser_slug as slug, g.takedown_at
      from chain c
      join gone_roots g on g.id = c.cur
  ),
  all_gone as (
    select slug, takedown_at from gone_roots
    union
    select slug, takedown_at from gone_losers
  ),
  totals as (
    select count(*)::int as total from all_gone
  )
  select jsonb_build_object(
    'total', (select total from totals),
    'capped', (select total from totals) > 400,
    'slugs', coalesce((
      select jsonb_agg(p.slug order by p.takedown_at desc, p.slug)
        from (select slug, takedown_at from all_gone order by takedown_at desc, slug limit 400) p
    ), '[]'::jsonb)
  )
$$;

create or replace function private.takedown_site_expect(p_request bigint) returns jsonb
language plpgsql stable set search_path = '' as $$
declare v_ids uuid[]; v_feed uuid[]; v_pages text[];
begin
  v_ids := array(select distinct private.takedown_survivor(a.target::uuid) from private.takedown_actions a
                  where a.request_id = p_request and a.kind in ('hide_event', 'fix_event'));
  if cardinality(v_ids) = 0 then return '[]'::jsonb; end if;
  v_feed := array(select l.id from public.list_events(366) l);
  v_pages := array(select p ->> 'slug' from jsonb_array_elements(coalesce(public.list_event_pages() -> 'pages', '[]'::jsonb)) p);
  return coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'slug', e.slug, 'feed', e.id = any (v_feed), 'page', e.slug = any (v_pages)) order by e.slug)
                     from public.events e where e.id = any (v_ids)), '[]'::jsonb);
end $$;

-- External API windows remain at most 120 days, starting at the requested date when supplied.
create or replace function public.api_events_v1(p_scope text default null, p_season text default null, p_year integer default null,
                                     p_from date default null, p_to date default null, p_areas text[] default null,
                                     p_categories text[] default null, p_limit integer default null, p_cursor text default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz constant text := 'America/Los_Angeles';
  v_scope text := coalesce(p_scope, 'vibes');
  v_limit int; v_lo timestamptz; v_hi timestamptz;
  v_raw text; v_b64 text; v_cur_ts timestamptz; v_cur_id uuid;
  v_area_f boolean; v_cat_f boolean;
  v_n int; v_next text; v_rows jsonb; v_mirror jsonb; v_region jsonb;
  v_confirmed timestamptz; v_held_n int; v_held_since timestamptz; v_has_hold boolean := false;
begin
  -- bounds
  if not coalesce(v_scope in ('vibes', 'lights'), false) then
    raise exception 'invalid_input' using errcode = '22023', detail = 'scope';
  end if;
  if v_scope = 'lights' then
    if not coalesce(p_season in ('halloween', 'christmas'), false) then raise exception 'invalid_input' using errcode = '22023', detail = 'season'; end if;
    if not coalesce(p_year between 2025 and 2100, false) then raise exception 'invalid_input' using errcode = '22023', detail = 'year'; end if;
    if p_areas is not null then raise exception 'invalid_input' using errcode = '22023', detail = 'area'; end if;
    if p_categories is not null then raise exception 'invalid_input' using errcode = '22023', detail = 'category'; end if;
  else
    if p_season is not null then raise exception 'invalid_input' using errcode = '22023', detail = 'season'; end if;
    if p_year is not null then raise exception 'invalid_input' using errcode = '22023', detail = 'year'; end if;
  end if;
  if p_areas is not null then
    if not coalesce(cardinality(p_areas) <= 10, false)
       or exists (select 1 from unnest(p_areas) x
                   where x is null or char_length(x) > 64 or not exists (select 1 from public.areas a where a.slug = x)) then
      raise exception 'invalid_input' using errcode = '22023', detail = 'area';
    end if;
  end if;
  if p_categories is not null then
    if not coalesce(cardinality(p_categories) <= 10, false)
       or exists (select 1 from unnest(p_categories) x
                   where x is null or char_length(x) > 64 or not exists (select 1 from public.categories k where k.slug = x)) then
      raise exception 'invalid_input' using errcode = '22023', detail = 'category';
    end if;
  end if;
  if p_limit is null then
    v_limit := case when v_scope = 'lights' then 500 else 200 end;
  elsif not coalesce(p_limit between 1 and 500, false) then
    raise exception 'invalid_input' using errcode = '22023', detail = 'limit';
  else
    v_limit := p_limit;
  end if;
  if p_cursor is not null then
    begin
      if not coalesce(char_length(p_cursor) <= 200 and p_cursor ~ '^[A-Za-z0-9_-]+$', false) then raise exception 'bad_cursor'; end if;
      v_b64 := translate(p_cursor, '-_', '+/');
      v_b64 := v_b64 || repeat('=', (4 - char_length(v_b64) % 4) % 4);
      v_raw := convert_from(decode(v_b64, 'base64'), 'UTF8');
      if not coalesce(v_raw ~ '^\d{4}-\d{2}-\d{2}T[0-9:.]+Z\|[0-9a-f-]{36}$', false) then raise exception 'bad_cursor'; end if;
      v_cur_ts := split_part(v_raw, '|', 1)::timestamptz;
      v_cur_id := split_part(v_raw, '|', 2)::uuid;
    exception when others then
      raise exception 'invalid_input' using errcode = '22023', detail = 'cursor';
    end;
  end if;
  if p_from is not null and p_to is not null and p_to < p_from then
    raise exception 'invalid_input' using errcode = '22023', detail = 'to';
  end if;

  -- window (plan §3.1): lo never before now; hi exclusive at the Pacific midnight after `to`; hi - lo <= 120 days
  v_lo := greatest(now(), coalesce(p_from::timestamp at time zone v_tz, now()));
  v_hi := coalesce((p_to + 1)::timestamp at time zone v_tz, v_lo + interval '120 days');
  v_hi := least(v_hi, v_lo + interval '120 days');
  v_area_f := coalesce(cardinality(p_areas), 0) > 0;
  v_cat_f := coalesce(cardinality(p_categories), 0) > 0;

  -- one page (limit + 1 to know whether another follows), then JSON for the returned rows only
  with recursive
  base as (
    select e.starts_at, e.id, 'v'::text as k
      from public.events e left join public.venues v on v.id = e.venue_id
     where e.status = 'published' and e.merged_into is null
       and (case when e.all_day then (e.end_date::timestamp at time zone v_tz)
                 else coalesce(e.ends_at, e.starts_at + interval '3 hours') end) + interval '1 hour' > v_lo
       and e.starts_at < v_hi
       and ((v_scope = 'vibes'
             and (not v_area_f or e.area = any (p_areas))
             and (not v_cat_f or exists (select 1 from public.event_categories c where c.event_id = e.id and c.category = any (p_categories))))
         or (v_scope = 'lights' and private.shown_on_lights(e, 'truckee', p_season, p_year, v.lat, v.lng)))
    union all
    select m.starts_at, m.lights_id, 'l'::text
      from private.lights_mirror m
     where v_scope = 'lights' and m.region_slug = 'truckee' and m.season = p_season and m.year = p_year and m.removed_at is null
       and coalesce(m.ends_at, m.starts_at + interval '3 hours') + interval '1 hour' > v_lo
       and m.starts_at < v_hi),
  page as (
    select b.starts_at, b.id, b.k, row_number() over (order by b.starts_at, b.id) as rn
      from (select * from base x
             where v_cur_ts is null or (x.starts_at, x.id) > (v_cur_ts, v_cur_id)
             order by x.starts_at, x.id limit v_limit + 1) b),
  merged as (select x.id, x.merged_into from public.events x where x.merged_into is not null),
  former as (
    select m.merged_into as root, m.id, 1 as depth from merged m join page p on p.id = m.merged_into and p.k = 'v'
    union all
    select f.root, m.id, f.depth + 1 from former f join merged m on m.merged_into = f.id where f.depth < 5)
  select
    (select count(*)::int from page),
    (select rtrim(translate(encode(convert_to(to_char(p.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || p.id::text,
                                              'UTF8'), 'base64'), E'+/\n', '-_'), '=')
       from page p where p.rn = v_limit and exists (select 1 from page q where q.rn = v_limit + 1)),
    coalesce((select jsonb_agg(case when p.k = 'l' then
        (select jsonb_build_object(
            'id', m.lights_id, 'origin', 'lights', 'formerIds', '[]'::jsonb, 'pageUrl', null, 'title', m.title,
            'description', m.description, 'summary', null, 'startsAt', private.api_ts(m.starts_at), 'endsAt', private.api_ts(m.ends_at),
            'allDay', false, 'startDate', null, 'endDate', null, 'timeKnown', true, 'venue', m.venue, 'address', m.address,
            'town', null, 'lat', m.lat, 'lng', m.lng, 'categories', '[]'::jsonb, 'age', 'unknown', 'adultsOnly', m.adults_only,
            'url', m.url, 'ticketUrl', null)
           from private.lights_mirror m where m.lights_id = p.id)
      else
        (select jsonb_build_object(
            'id', e.id, 'origin', 'vibes',
            'formerIds', coalesce((select jsonb_agg(s.x order by s.x)
                                     from (select distinct f.id::text as x from former f where f.root = e.id order by 1 limit 10) s), '[]'::jsonb),
            'pageUrl', case when e.published_at is not null then 'https://truckeevibes.com/e/' || e.slug || '/' end,
            'title', e.title, 'description', null, 'summary', e.summary,
            'startsAt', private.api_ts(e.starts_at),
            'endsAt', private.api_ts(case when e.all_day then (e.end_date::timestamp at time zone v_tz) else e.ends_at end),
            'allDay', e.all_day, 'startDate', e.start_date, 'endDate', e.end_date, 'timeKnown', e.time_known,
            'venue', v.name,
            'address', case when v_scope = 'lights' then coalesce(nullif(v.address, ''), v.name || coalesce(', ' || v.town, '')) else v.address end,
            'town', v.town, 'lat', v.lat, 'lng', v.lng,
            'categories', coalesce((select jsonb_agg(c.category order by k.sort, c.category) from public.event_categories c
                                      join public.categories k on k.slug = c.category where c.event_id = e.id), '[]'::jsonb),
            'age', e.age, 'adultsOnly', e.age = '21_plus', 'url', e.organizer_url, 'ticketUrl', e.ticket_url)
           from public.events e left join public.venues v on v.id = e.venue_id where e.id = p.id)
      end order by p.rn) from page p where p.rn <= v_limit), '[]'::jsonb)
  into v_n, v_next, v_rows;

  -- envelope
  if v_scope = 'lights' then
    select max(r.finished_at) into v_confirmed from private.lights_mirror_runs r
     where r.region_slug = 'truckee' and r.season = p_season and r.year = p_year and r.status = 'ok';
    select cardinality(h.removal_set), h.first_obs_at into v_held_n, v_held_since from private.lights_mirror_holds h
     where h.region_slug = 'truckee' and h.season = p_season and h.year = p_year;
    v_has_hold := found;
  end if;
  v_mirror := jsonb_build_object(
    'state', case when v_has_hold then 'held' when v_confirmed is not null then 'confirmed' else 'none' end,
    'confirmedAt', private.api_ts(v_confirmed), 'heldSince', private.api_ts(v_held_since), 'heldCount', coalesce(v_held_n, 0));
  select jsonb_build_object('tz', r.tz, 'localBox', jsonb_build_object('minLat', r.local_min_lat, 'maxLat', r.local_max_lat,
                                                                       'minLng', r.local_min_lng, 'maxLng', r.local_max_lng))
    into v_region from public.regions r where r.slug = 'truckee';

  -- dataAt doubles as the cache generation (Amendment W1-1): fixed-width microseconds, so string order = time order
  return jsonb_build_object('dataAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'mirror', v_mirror, 'region', v_region,
                            'count', least(v_n, v_limit), 'nextCursor', v_next, 'events', v_rows);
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
