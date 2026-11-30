// Autopilot report facts (Spec_Vibes_Autopilot M2a). Linked Supabase CLI only; no secrets in output.
import { chmodSync, realpathSync, writeFileSync } from 'node:fs';
import { LISTS, type ListSlug } from '@/lib/lists';
import { countLists } from '@/lib/lists';
import { mapEvent, type EventRow } from '@/lib/data/mapEvent';
import { lit, type sql as sqlFn } from './manualDb';

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://truckeevibes.com';
const WITHHELD_TITLE = '(title withheld: source blocks AI)';

export interface Cand {
  id: string; title: string; starts_at: string; ends_at: string | null; venue: string | null; town: string | null;
  organizer_url: string | null; ticket_url: string | null; confidence: number; sources: string[];
  source_ok_48h: boolean; created_at: string;
}

export interface Facts {
  since: string; until: string;
  lists: { slug: ListSlug; label: string; url: string; new_count: number; upcoming: number;
    new_top: { title: string; start: string; venue: string }[] }[];
  sources: { slug: string; name: string; enabled: boolean; manual_only: boolean; last_status: string | null;
    last_items: number | null; last_success_at: string | null; consecutive_failures: number }[];
  runs_24h: { ok: number; anomaly: number; error: number };
  cards_open: { event: number; held_run: number; source_budget: number; possible_duplicate: number };
  events: { published: number; pending: number; rejected_24h: number };
}

export interface Candidates {
  pending: Cand[]; region_rejects_7d: Cand[]; regex_only: Cand[];
  held_runs: { run_id: string; source: string; reasons: string[]; new: number; changed: number; gone_candidates: number }[];
  dup_cards: { card_id: string; a: Cand; b: Cand }[];
}

type Sql = typeof sqlFn;

type RawCand = {
  id: string; title: string; starts_at: string; ends_at: string | null; venue: string | null; town: string | null;
  organizer_url: string | null; ticket_url: string | null; confidence: number; sources: string[] | null;
  source_ok_48h: boolean; created_at: string;
};

function toCand(r: RawCand): Cand {
  return {
    id: r.id, title: r.title, starts_at: r.starts_at, ends_at: r.ends_at, venue: r.venue, town: r.town,
    organizer_url: r.organizer_url, ticket_url: r.ticket_url, confidence: r.confidence,
    sources: r.sources ?? [], source_ok_48h: !!r.source_ok_48h, created_at: r.created_at,
  };
}

export async function buildFacts(deps: { sql: Sql }, since: Date, until: Date): Promise<{ facts: Facts; candidates: Candidates }> {
  const sinceIso = since.toISOString();
  const untilIso = until.toISOString();
  const listRows = await deps.sql<EventRow>(`select * from public.list_events(120)`);
  const live = listRows.map(mapEvent);
  const counts = countLists(live);
  const newIds = new Set(
    (await deps.sql<{ id: string }>(
      `select id from public.events where status = 'published' and published_at >= ${lit(sinceIso)}::timestamptz and published_at < ${lit(untilIso)}::timestamptz`,
    )).map((r) => r.id),
  );
  const blocked = new Set(
    (await deps.sql<{ event_id: string }>(
      `select distinct e.id as event_id from public.events e
         join public.source_events se on se.cluster_id = e.id
         join public.sources s on s.id = se.source_id where coalesce(s.ai_bots_blocked, true) = true`,
    )).map((r) => r.event_id),
  );

  const lists = LISTS.map((l) => {
    const matched = live.filter((e) => l.match(e));
    const fresh = matched.filter((e) => newIds.has(e.id));
    return {
      slug: l.slug, label: l.label, url: `${SITE}${l.path === '/' ? '/' : l.path}`,
      new_count: fresh.length, upcoming: counts[l.slug],
      new_top: fresh.slice(0, 5).map((e) => ({
        title: blocked.has(e.id) ? WITHHELD_TITLE : e.title,
        start: e.startsAt, venue: e.venue ?? '',
      })),
    };
  });

  const sources = await deps.sql<Facts['sources'][number]>(
    `select s.slug, s.name, s.enabled, s.manual_only,
            (select r.status from public.source_runs r where r.source_id = s.id order by r.finished_at desc nulls last limit 1) as last_status,
            (select r.items_found from public.source_runs r where r.source_id = s.id order by r.finished_at desc nulls last limit 1) as last_items,
            s.last_success_at, s.consecutive_failures
       from public.sources s order by s.slug`,
  );

  const runs = await deps.sql<{ status: string; n: number }>(
    `select status, count(*)::int as n from public.source_runs
       where finished_at >= ${lit(sinceIso)}::timestamptz and finished_at < ${lit(untilIso)}::timestamptz group by status`,
  );
  const runs_24h = { ok: 0, anomaly: 0, error: 0 };
  for (const r of runs) {
    if (r.status === 'ok' || r.status === 'not_modified') runs_24h.ok += r.n;
    else if (r.status === 'anomaly') runs_24h.anomaly += r.n;
    else runs_24h.error += r.n;
  }

  const cards = await deps.sql<{ kind: string; n: number }>(
    `select kind, count(*)::int as n from public.review_cards where status = 'open' group by kind`,
  );
  const cards_open = { event: 0, held_run: 0, source_budget: 0, possible_duplicate: 0 };
  for (const c of cards) {
    if (c.kind in cards_open) (cards_open as Record<string, number>)[c.kind] = c.n;
  }

  const [ev] = await deps.sql<{ published: number; pending: number; rejected_24h: number }>(
    `select
       (select count(*)::int from public.events where status = 'published' and merged_into is null) as published,
       (select count(*)::int from public.events where status = 'pending' and merged_into is null) as pending,
       (select count(*)::int from (
          select distinct ec.event_id from public.event_changes ec
           where ec.field = 'status' and ec.new_value = '"rejected"'::jsonb
             and (ec.decided_by like 'rule:%' or ec.decided_by like 'admin:%')
             and ec.at >= ${lit(sinceIso)}::timestamptz and ec.at < ${lit(untilIso)}::timestamptz
       ) q) as rejected_24h`,
  );

  const candRows = await deps.sql<RawCand & { status: string; reject_reason: string | null }>(
    `select e.id, e.title, e.starts_at, e.ends_at, v.name as venue, v.town, e.organizer_url, e.ticket_url,
            e.confidence, e.created_at, e.status, e.reject_reason,
            coalesce((select array_agg(distinct s.name order by s.name) from public.source_events se
                        join public.sources s on s.id = se.source_id
                       where se.cluster_id = e.id), '{}') as sources,
            exists (select 1 from public.source_events se
                      join public.sources s on s.id = se.source_id
                      join public.source_runs r on r.source_id = s.id
                     where se.cluster_id = e.id
                       and r.status in ('ok','not_modified') and r.finished_at > now() - interval '48 hours') as source_ok_48h
       from public.events e left join public.venues v on v.id = e.venue_id
      where e.merged_into is null
        and (e.status = 'pending' or (e.status = 'rejected' and e.reject_reason = 'out_of_region'
              and exists (select 1 from public.event_changes ec where ec.event_id = e.id and ec.field = 'status'
                            and ec.decided_by = 'rule:region' and ec.at >= now() - interval '7 days')))`,
  );

  const regex_only: Cand[] = [];
  const pending: Cand[] = [];
  const region_rejects_7d: Cand[] = [];
  for (const r of candRows) {
    const c = toCand(r);
    if (blocked.has(r.id)) { regex_only.push(c); continue; }
    if (r.status === 'pending') pending.push(c);
    else if (r.status === 'rejected' && r.reject_reason === 'out_of_region') region_rejects_7d.push(c);
  }

  const dupRows = await deps.sql<{
    card_id: string;
    a_id: string; a_title: string; a_starts_at: string; a_ends_at: string | null; a_venue: string | null; a_town: string | null;
    a_organizer_url: string | null; a_ticket_url: string | null; a_confidence: number; a_created_at: string;
    a_sources: string[] | null; a_source_ok: boolean;
    b_id: string; b_title: string; b_starts_at: string; b_ends_at: string | null; b_venue: string | null; b_town: string | null;
    b_organizer_url: string | null; b_ticket_url: string | null; b_confidence: number; b_created_at: string;
    b_sources: string[] | null; b_source_ok: boolean;
  }>(
    `select c.id::text as card_id,
            ea.id as a_id, ea.title as a_title, ea.starts_at as a_starts_at, ea.ends_at as a_ends_at,
            va.name as a_venue, va.town as a_town, ea.organizer_url as a_organizer_url, ea.ticket_url as a_ticket_url,
            ea.confidence as a_confidence, ea.created_at as a_created_at,
            coalesce((select array_agg(distinct s.slug order by s.slug) from public.source_events se
                        join public.sources s on s.id = se.source_id where se.cluster_id = ea.id), '{}') as a_sources,
            exists (select 1 from public.source_events se join public.sources s on s.id = se.source_id
                      join public.source_runs r on r.source_id = s.id
                     where se.cluster_id = ea.id and r.status in ('ok','not_modified')
                       and r.finished_at > now() - interval '48 hours') as a_source_ok,
            eb.id as b_id, eb.title as b_title, eb.starts_at as b_starts_at, eb.ends_at as b_ends_at,
            vb.name as b_venue, vb.town as b_town, eb.organizer_url as b_organizer_url, eb.ticket_url as b_ticket_url,
            eb.confidence as b_confidence, eb.created_at as b_created_at,
            coalesce((select array_agg(distinct s.slug order by s.slug) from public.source_events se
                        join public.sources s on s.id = se.source_id where se.cluster_id = eb.id), '{}') as b_sources,
            exists (select 1 from public.source_events se join public.sources s on s.id = se.source_id
                      join public.source_runs r on r.source_id = s.id
                     where se.cluster_id = eb.id and r.status in ('ok','not_modified')
                       and r.finished_at > now() - interval '48 hours') as b_source_ok
       from public.review_cards c
       join public.events ea on ea.id = c.event_id
       join public.events eb on eb.id = c.other_event_id
       left join public.venues va on va.id = ea.venue_id
       left join public.venues vb on vb.id = eb.venue_id
      where c.kind = 'possible_duplicate' and c.status = 'open' and c.other_event_id is not null`,
  );

  const dup_cards: Candidates['dup_cards'] = [];
  for (const row of dupRows) {
    if (blocked.has(row.a_id) || blocked.has(row.b_id)) continue;
    dup_cards.push({
      card_id: row.card_id,
      a: toCand({
        id: row.a_id, title: row.a_title, starts_at: row.a_starts_at, ends_at: row.a_ends_at,
        venue: row.a_venue, town: row.a_town, organizer_url: row.a_organizer_url, ticket_url: row.a_ticket_url,
        confidence: row.a_confidence, sources: row.a_sources, source_ok_48h: row.a_source_ok, created_at: row.a_created_at,
      }),
      b: toCand({
        id: row.b_id, title: row.b_title, starts_at: row.b_starts_at, ends_at: row.b_ends_at,
        venue: row.b_venue, town: row.b_town, organizer_url: row.b_organizer_url, ticket_url: row.b_ticket_url,
        confidence: row.b_confidence, sources: row.b_sources, source_ok_48h: row.b_source_ok, created_at: row.b_created_at,
      }),
    });
  }

  const held_runs = await deps.sql<Candidates['held_runs'][number]>(
    `select h.run_id::text, s.slug as source, coalesce(h.summary->'reasons', '[]'::jsonb) as reasons,
            coalesce((h.summary->>'new')::int, 0) as new,
            coalesce((h.summary->>'changed')::int, 0) as changed,
            coalesce((h.summary->>'gone_candidates')::int, 0) as gone_candidates
       from public.held_runs h join public.sources s on s.id = h.source_id where h.status = 'pending'`,
  );

  const facts: Facts = {
    since: sinceIso, until: untilIso, lists, sources, runs_24h, cards_open,
    events: ev ?? { published: 0, pending: 0, rejected_24h: 0 },
  };
  const candidates: Candidates = {
    pending, region_rejects_7d, regex_only, held_runs, dup_cards,
  };
  return { facts, candidates };
}

function parseArgs(argv: string[]) {
  let since: string | null = null;
  let until: string | null = null;
  let out: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--since') since = argv[++i] ?? null;
    else if (a === '--until') until = argv[++i] ?? null;
    else if (a === '--out') out = argv[++i] ?? null;
  }
  return { since, until, out };
}

export async function runCli(
  argv: string[],
  deps: { sql: Sql; now?: () => Date },
): Promise<number> {
  const { since, until, out } = parseArgs(argv);
  if (!since || !out) {
    console.error('autopilot-facts: missing --since or --out');
    return 1;
  }
  const sinceD = new Date(since);
  const untilD = until ? new Date(until) : (deps.now?.() ?? new Date());
  if (Number.isNaN(sinceD.getTime()) || Number.isNaN(untilD.getTime())) {
    console.error('autopilot-facts: unparseable --since or --until');
    return 1;
  }
  try {
    const { facts, candidates } = await buildFacts(deps, sinceD, untilD);
    const factsPath = `${out}/facts.json`;
    const candPath = `${out}/candidates.json`;
    writeFileSync(factsPath, `${JSON.stringify(facts)}\n`, { mode: 0o600 });
    writeFileSync(candPath, `${JSON.stringify(candidates)}\n`, { mode: 0o600 });
    chmodSync(factsPath, 0o600);
    chmodSync(candPath, 0o600);
    return 0;
  } catch (e) {
    // Error class only: a database error message can carry a connection string.
    console.error(`autopilot-facts: failed (${e instanceof Error ? e.name : typeof e})`);
    return 1;
  }
}

import { pathToFileURL } from 'node:url';

const entry = process.argv[1];
if (entry) {
  let self = false;
  try { self = import.meta.url === pathToFileURL(realpathSync(entry)).href; } catch { self = false; }
  if (self) {
    const { sql } = await import('./manualDb');
    process.exit(await runCli(process.argv.slice(2), { sql }));
  }
}