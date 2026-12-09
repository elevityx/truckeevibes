// Build-time snapshot for the list's first paint (spec S1.11). Writes public/data/events.json as {builtAt, events, sources}.
// With NEXT_PUBLIC_SUPABASE_URL and the publishable key set, it calls list_events with the public key (the same call a
// visitor's browser makes), and list_sources_public for the Sources and About pages. Without env, or if a call fails, it writes
// empty arrays so `next build` never breaks. SNAPSHOT_FIXTURE=<file> copies that file instead (visual tests, no network).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseSnapshot } from '../src/components/list/snapshot';
import { mapEvent, type EventRow } from '../src/lib/data/mapEvent';
import { SITE } from '../src/lib/seo/meta';
import { eventRoutes } from '../src/lib/seo/routes';
import {
  checkCaps,
  dropOverlaps,
  EMPTY_MANIFEST,
  fetchManifest,
  parseGoneEnv,
  parseGoneFileList,
  parseManifest,
  validateGoneSlugs,
} from './lib/manifest';
import { prevDeploy } from './lib/prevDeploy';
import { lastKnownSources, type SnapshotSource } from './snapshot-sources';

const OUT = 'public/data/events.json';
const MANIFEST_OUT = '.build/event-pages.json';
const BUILD_INFO = 'public/build-info.json';
const CAP = 2000;

export interface BuildDeps {
  fetch: typeof fetch;
  prevDeploy: typeof prevDeploy;
  env: Record<string, string | undefined>;
  now: () => string;
  writeFile: (path: string, data: string) => void;
  readFile: (path: string) => string;
  exists: (path: string) => boolean;
  mkdir: (path: string) => void;
}

const REAL: BuildDeps = {
  fetch,
  prevDeploy,
  env: process.env as Record<string, string | undefined>,
  now: () => new Date().toISOString(),
  writeFile: (p, data) => writeFileSync(p, data),
  readFile: (p) => readFileSync(p, 'utf8'),
  exists: (p) => existsSync(p),
  mkdir: (p) => mkdirSync(p, { recursive: true }),
};

async function listRows(f: typeof fetch, url: string, key: string, days: number): Promise<EventRow[]> {
  const res = await f(`${url.replace(/\/+$/, '')}/rest/v1/rpc/list_events`, {
    method: 'POST',
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_days: days }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`list_events HTTP ${res.status}`);
  const data: unknown = await res.json();
  return Array.isArray(data) ? (data as EventRow[]) : [];
}

async function sourceRows(f: typeof fetch, url: string, key: string): Promise<SnapshotSource[]> {
  const res = await f(`${url.replace(/\/+$/, '')}/rest/v1/rpc/list_sources_public`, {
    method: 'POST',
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`list_sources_public HTTP ${res.status}`);
  const data: unknown = await res.json();
  const list = Array.isArray(data) ? (data as Array<{ name?: unknown; homepage_url?: unknown; status?: unknown }>) : [];
  return list
    .filter((r) => typeof r.name === 'string' && typeof r.homepage_url === 'string' && ['active', 'link_only', 'paused'].includes(String(r.status)))
    .map((r) => ({ name: r.name as string, homepageUrl: r.homepage_url as string, status: r.status as SnapshotSource['status'] }));
}

function fail(msg: string): number {
  console.error(`snapshot: FAIL ${msg}`);
  return 1;
}

export async function main(deps: BuildDeps = REAL): Promise<number> {
  const env = deps.env;
  // The forced live failure is for visual test builds only: it needs a fixture and can never be set on a Pages build.
  if (env.NEXT_PUBLIC_FORCE_LIVE_ERROR && (env.CF_PAGES || !env.SNAPSHOT_FIXTURE)) {
    console.error('snapshot: NEXT_PUBLIC_FORCE_LIVE_ERROR is a test-only flag; it needs SNAPSHOT_FIXTURE and cannot be set on a Pages build');
    return 1;
  }

  const gate = env.CF_PAGES === '1' && !env.SNAPSHOT_FIXTURE && !env.MANIFEST_FIXTURE;
  if (env.ALLOW_MANIFEST_DROP === '1') {
    console.warn('snapshot: WARNING ALLOW_MANIFEST_DROP=1 is set; the shrink guard is off for this build');
  }

  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '';
  const snapFixture = env.SNAPSHOT_FIXTURE ?? '';
  const manFixture = env.MANIFEST_FIXTURE ?? '';

  let builtAt = deps.now();
  let events: ReturnType<typeof mapEvent>[] = [];
  const previous = deps.exists(OUT) ? deps.readFile(OUT) : null;
  let sources: SnapshotSource[] = [];
  let note = 'no env, wrote an empty snapshot';

  let snapFileBody: string | null = null;
  if (snapFixture) {
    snapFileBody = deps.readFile(snapFixture);
    const parsed = parseSnapshot(JSON.parse(snapFileBody) as unknown);
    builtAt = parsed.builtAt ?? builtAt;
    events = parsed.events;
    sources = parsed.sources;
    note = `${events.length} events`;
  } else if (url && key) {
    try {
      let r = await listRows(deps.fetch, url, key, 120);
      if (r.length >= CAP) {
        console.warn(`snapshot: list_events hit the ${CAP}-row cap for 120 days; retrying with 60`);
        r = await listRows(deps.fetch, url, key, 60);
        if (r.length >= CAP) {
          console.warn('snapshot: WARNING 60-day fallback; events 60–120 days out get no page');
        }
      }
      events = r.map(mapEvent);
      note = `${events.length} events`;
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'error';
      if (gate) return fail(`list_events failed (${msg})`);
      note = `list_events failed (${msg}), wrote an empty snapshot`;
    }
    try {
      sources = await sourceRows(deps.fetch, url, key);
      note += `, ${sources.length} sources`;
    } catch (e) {
      sources = lastKnownSources(previous);
      note += `, list_sources_public failed (${e instanceof Error ? e.message : 'error'}), kept ${sources.length} last-known sources`;
    }
  } else if (gate) {
    return fail('production build without Supabase env');
  }

  const snapshot = { builtAt, events, sources };

  let m = EMPTY_MANIFEST;
  let gone: string[] = [];
  if (manFixture) {
    try {
      const raw = JSON.parse(deps.readFile(manFixture)) as Record<string, unknown>;
      const fixtureGone = raw.gone;
      if (fixtureGone !== undefined) {
        gone = parseGoneFileList(fixtureGone);
        delete raw.gone;
      }
      m = parseManifest(raw);
      checkCaps(m);
      validateGoneSlugs(gone, m, events.map((e) => e.slug));
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'error';
      return fail(msg);
    }
  } else if (url && key) {
    try {
      m = await fetchManifest(url, key, deps.fetch);
      checkCaps(m);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'error';
      if (gate) return fail(msg);
      console.warn(`snapshot: manifest ${msg}, using empty manifest`);
      m = EMPTY_MANIFEST;
    }
    try {
      const envGone = parseGoneEnv(env.TV_GONE_PAGES);
      if (envGone.state === 'unset') {
        console.warn('snapshot: TV_GONE_PAGES unset, no takedown redirects');
        gone = [];
      } else {
        const dropped = dropOverlaps(envGone.slugs, m, events.map((e) => e.slug));
        gone = dropped.gone;
        if (dropped.dropped > 0) {
          console.warn(`snapshot: dropped ${dropped.dropped} takedown redirect(s) that are live pages again`);
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'error';
      if (gate) return fail(msg === 'TV_GONE_PAGES: malformed' ? 'TV_GONE_PAGES malformed' : msg);
      console.warn(`snapshot: ${msg}, no takedown redirects`);
      gone = [];
    }
    console.log(`snapshot: takedown redirects ${gone.length}`);
  }
  m = { ...m, gone };

  const builtAtMs = Date.parse(snapshot.builtAt ?? deps.now());
  const { routes, redirects, warnings } = eventRoutes(snapshot, m, builtAtMs);

  let upcoming = 0;
  for (const r of routes.values()) if (r.state === 'upcoming') upcoming++;
  const cur = { eventPages: upcoming, redirects: redirects.length };

  if (warnings.upcomingMissing > 0) {
    console.warn(`snapshot: manifest: ${warnings.upcomingMissing} upcoming slugs not in events.json`);
  }
  if (warnings.badSlug > 0) console.warn(`snapshot: manifest: ${warnings.badSlug} bad slugs`);
  if (warnings.redirectDropped > 0) console.warn(`snapshot: manifest: ${warnings.redirectDropped} dropped redirects`);

  if (gate) {
    if (cur.eventPages === 0) return fail('zero still-on event pages');
    const prev = await deps.prevDeploy(SITE);
    const allow = env.ALLOW_MANIFEST_DROP === '1';
    if (!prev.ok && !allow) {
      return fail(
        `build-info.json unreadable (${prev.reason}); set ALLOW_MANIFEST_DROP=1 for one deploy only if this is the first deploy with the gate`,
      );
    }
    if (prev.ok) {
      for (const k of ['eventPages', 'redirects'] as const) {
        if (prev.info[k] >= 10 && cur[k] * 2 < prev.info[k] && !allow) {
          return fail(`${k} dropped from ${prev.info[k]} to ${cur[k]} (over 50 %)`);
        }
      }
    }
  }

  deps.mkdir(dirname(OUT));
  if (snapFileBody !== null) {
    deps.writeFile(OUT, snapFileBody);
    console.log(`snapshot: fixture ${snapFixture} -> ${OUT}`);
  } else {
    deps.writeFile(OUT, JSON.stringify(snapshot) + '\n');
    console.log(`snapshot: ${note} -> ${OUT}`);
  }

  deps.mkdir(dirname(MANIFEST_OUT));
  deps.writeFile(MANIFEST_OUT, JSON.stringify({ v: 1, builtAt: snapshot.builtAt, ...m }) + '\n');
  deps.mkdir(dirname(BUILD_INFO));
  deps.writeFile(BUILD_INFO, JSON.stringify({ builtAt: snapshot.builtAt, eventPages: cur.eventPages, redirects: cur.redirects }) + '\n');

  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main();
}