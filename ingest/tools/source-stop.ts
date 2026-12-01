import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { setTimeout as sleepMs } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { SLUG_RE, sql } from './manualDb';

const run = promisify(execFile);

const REASON_RE = /^[\x20-\x7E]{1,120}$/;

function dollarBody(body: string): string {
  for (const tag of ['tk', 'tk1', 'tk2', 'tk3', 'tk4', 'tk5']) {
    const open = `$${tag}$`;
    if (!body.includes(open)) return `do ${open}\n${body}\n${open};`;
  }
  throw new Error('no_dollar_tag');
}

export function takedownSql(slug: string, reason: string): string {
  if (!SLUG_RE.test(slug)) throw new Error('bad_slug');
  if (!REASON_RE.test(reason)) throw new Error('bad_reason');
  const lit = `'${reason.replaceAll("'", "''")}'`;
  const body = `
declare s public.sources; v_all uuid[]; v_r text := ${lit}; e uuid;
begin
  perform set_config('lock_timeout', '30s', true);
  select * into s from public.sources x where x.slug = '${slug}' for no key update;
  if not found then raise exception 'takedown_no_source'; end if;
  perform pg_advisory_xact_lock(7311046001);
  update public.sources set enabled = false where id = s.id and enabled;
  select coalesce(array_agg(distinct se.cluster_id) filter (where se.cluster_id is not null), '{}') into v_all
    from public.source_events se where se.source_id = s.id;
  update public.source_events set source_status = 'gone', needs_cluster = false
   where source_id = s.id and (source_status <> 'gone' or needs_cluster);
  with sole as (
    select x.id, x.status from public.events x
     where x.id = any (v_all) and x.merged_into is null
       and not exists (select 1 from public.source_events z where z.cluster_id = x.id and z.source_status <> 'gone')
       and not (x.status = 'hidden' and x.status_by_admin and x.reject_reason like 'owner_takedown %')),
  upd as (
    update public.events x set status = 'hidden', status_by_admin = true, moderated_by = null, moderated_at = now(),
           reject_reason = left('owner_takedown ' || s.slug || ': ' || v_r, 200)
      from sole where x.id = sole.id returning x.id, sole.status)
  insert into public.event_changes (event_id, field, old_value, new_value, decided_by)
  select id, 'status', to_jsonb(status::text), '"hidden"'::jsonb, 'rule:owner_takedown' from upd;
  update public.review_cards c set status = 'closed', decision = 'owner_takedown', decided_at = now(),
         reason = left('Owner takedown of ' || s.slug || ': ' || v_r, 200)
   where c.status = 'open' and c.kind in ('event', 'possible_duplicate')
     and (c.event_id in (select x.id from public.events x where x.reject_reason like 'owner_takedown ' || s.slug || ':%')
          or c.other_event_id in (select x.id from public.events x where x.reject_reason like 'owner_takedown ' || s.slug || ':%'));
  for e in select x.id from public.events x
            where x.id = any (v_all) and x.merged_into is null
              and exists (select 1 from public.source_events z where z.cluster_id = x.id and z.source_status <> 'gone')
  loop perform private.recompute_event(e); end loop;
end;
`.trim();
  return dollarBody(body);
}

export function hiddenSql(slug: string): string {
  if (!SLUG_RE.test(slug)) throw new Error('bad_slug');
  return `select id, slug, start_day::text as day from public.events where status = 'hidden' and status_by_admin and reject_reason like 'owner_takedown ${slug}:%' order by id`;
}

export interface StopDeps {
  sql: (q: string) => Promise<Record<string, unknown>[]>;
  gh: (args: string[]) => Promise<number>;
  fetchText: (url: string) => Promise<{ status: number; text: string }>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (s: string) => void;
}

const REAL: StopDeps = {
  sql,
  gh: async (args) => {
    try {
      await run('gh', args, { maxBuffer: 1024 * 1024 });
      return 0;
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      return typeof code === 'number' ? code : 1;
    }
  },
  fetchText: async (url) => {
    const res = await fetch(url, { redirect: 'manual' });
    return { status: res.status, text: await res.text() };
  },
  now: () => Date.now(),
  sleep: sleepMs,
  log: (s) => console.log(s),
};

type Step = 'sql' | 'rebuild' | 'deploy' | 'verify_snapshot' | 'verify_html' | 'verify_api';

/** A failed step: main prints `takedown incomplete: <step>` and exits 1. */
class Incomplete extends Error {
  constructor(readonly step: Step) { super(step); }
}

/** Runs one step; anything it throws (or a falsy check) becomes `Incomplete(step)`. */
async function step<T>(name: Step, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Incomplete) throw e;
    throw new Incomplete(name);
  }
}

function need(ok: unknown, name: Step): asserts ok {
  if (!ok) throw new Incomplete(name);
}

const SITE = 'https://truckeevibes.com';
const LOOPBACK_RE = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;

/** The site the checks read: production, or (tests only) a loopback HTTP server via SOURCE_STOP_ORIGIN; anything else is refused. */
export function siteOrigin(env: Record<string, string | undefined> = process.env): string | null {
  const o = env.SOURCE_STOP_ORIGIN;
  if (o === undefined || o === '') return SITE;
  return LOOPBACK_RE.test(o) ? o : null;
}

export async function main(argv: string[], deps: StopDeps = REAL): Promise<number> {
  const slug = argv[0] ?? '';
  const reason = argv[1] ?? '';
  const origin = siteOrigin();
  if (!SLUG_RE.test(slug) || !REASON_RE.test(reason) || origin === null) return 64;
  try {
    return await takedown(slug, reason, deps, origin);
  } catch (e) {
    deps.log(`takedown incomplete: ${e instanceof Incomplete ? e.step : 'sql'}`);
    return 1;
  }
}

async function takedown(slug: string, reason: string, deps: StopDeps, origin: string): Promise<number> {
  const { t0, hidden } = await step('sql', async () => {
    await deps.sql(takedownSql(slug, reason));
    const tRows = await deps.sql('select now() as t');
    const t = Date.parse(String(tRows[0]?.t ?? ''));
    need(Number.isFinite(t), 'sql');
    const rows = await deps.sql(hiddenSql(slug));
    need(Array.isArray(rows), 'sql');
    return { t0: t, hidden: rows };
  });
  deps.log(`hidden=${hidden.length}`);
  for (const row of hidden) deps.log(`${String(row.id)} ${String(row.slug)}`);

  await step('rebuild', async () => {
    need(await deps.gh(['workflow', 'run', 'rebuild.yml', '-R', 'elevityx/truckeevibes']) === 0, 'rebuild');
  });

  const snap = await step('deploy', async () => {
    for (let i = 0; i < 60; i++) {
      const res = await deps.fetchText(`${origin}/data/events.json`);
      if (res.status >= 200 && res.status < 300) {
        let s: { builtAt?: unknown; events?: unknown } = {};
        try { s = JSON.parse(res.text) as typeof s; } catch { s = {}; }
        if (s && typeof s.builtAt === 'string' && Date.parse(s.builtAt) > t0) return s;
      }
      await deps.sleep(30_000);
    }
    throw new Incomplete('deploy');
  });

  const hiddenIds = new Set(hidden.map((r) => String(r.id)));
  const hiddenSlugs = new Set(hidden.map((r) => String(r.slug ?? '')).filter(Boolean));
  const isHidden = (e: unknown) => {
    const o = (e ?? {}) as { id?: unknown; slug?: unknown };
    return hiddenIds.has(String(o.id)) || (o.slug != null && hiddenSlugs.has(String(o.slug)));
  };

  await step('verify_snapshot', async () => {
    need(Array.isArray(snap.events), 'verify_snapshot');
    need(!(snap.events as unknown[]).some(isHidden), 'verify_snapshot');
  });

  await step('verify_html', async () => {
    const home = await deps.fetchText(`${origin}/`);
    need(home.status >= 200 && home.status < 300, 'verify_html');
    need(!hidden.some((r) => home.text.includes(String(r.id)) || (r.slug && home.text.includes(String(r.slug)))), 'verify_html');
  });

  await step('verify_api', async () => {
    const apiAfter = t0 + 360_000;
    while (deps.now() < apiAfter) await deps.sleep(1000);
    const days = [...new Set(hidden.map((r) => String(r.day ?? '')).filter(Boolean))];
    for (const day of days) {
      const base = `${origin}/api/v1/events?from=${day}&to=${day}&limit=500`;
      const seen = new Set<string>();
      let cursor: string | null = null;
      for (;;) {
        const res = await deps.fetchText(cursor === null ? base : `${base}&cursor=${encodeURIComponent(cursor)}`);
        need(res.status >= 200 && res.status < 300, 'verify_api');
        const page = JSON.parse(res.text) as { events?: unknown; nextCursor?: unknown };
        need(page && typeof page === 'object' && Array.isArray(page.events), 'verify_api');
        need(!(page.events as unknown[]).some(isHidden), 'verify_api');
        // the final page says so with nextCursor = null; a missing key or any other type is missing evidence
        need('nextCursor' in page && (page.nextCursor === null || typeof page.nextCursor === 'string'), 'verify_api');
        if (page.nextCursor === null) break;
        const next = page.nextCursor as string;
        need(next !== '' && !seen.has(next), 'verify_api');
        seen.add(next);
        cursor = next;
      }
    }
  });
  deps.log('api checked: from/to/limit per day (other cached variants expire by the same 300 s TTL, not probed)');
  deps.log(`takedown complete: ${hidden.length} events hidden, ${slug} disabled`);
  return 0;
}

const entry = process.argv[1];
if (entry) {
  let self = false;
  try { self = import.meta.url === pathToFileURL(realpathSync(entry)).href; } catch { self = false; }
  if (self) {
    main(process.argv.slice(2))
      .then((c) => process.exit(c), (e) => {
        console.log(`source-stop: error ${e instanceof Error ? e.constructor.name : 'unknown'}`);
        process.exit(1);
      });
  }
}