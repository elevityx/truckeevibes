import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { main, type BuildDeps } from './build-snapshot';
import { applyFilters } from '../src/lib/filters/predicates';
import { EMPTY_FILTERS } from '../src/lib/filters/state';
import { readBuildSnapshot } from '../src/lib/data/snapshotFile';
import { eventRoutes } from '../src/lib/seo/routes';
import { readManifest } from '../src/lib/data/manifestFile';

const REPO = join(import.meta.dirname, '..');
const SNAP = join(REPO, 'scripts/fixtures/snapshot-seo.json');
const MAN = join(REPO, 'scripts/fixtures/event-pages-seo.json');

function toRows(events: Array<Record<string, unknown>>) {
  return events.map((e) => ({
    id: e.id,
    slug: e.slug,
    title: e.title,
    summary: e.summary,
    starts_at: e.startsAt,
    ends_at: e.endsAt ?? null,
    all_day: e.allDay ?? false,
    start_date: e.startDate ?? null,
    end_date: e.endDate ?? null,
    time_known: e.timeKnown ?? true,
    venue: e.venue ?? null,
    address: e.address ?? null,
    town: e.town ?? null,
    area: e.area ?? null,
    lat: e.lat ?? null,
    lng: e.lng ?? null,
    categories: e.categories ?? [],
    price_kind: e.priceKind ?? 'unknown',
    price_min: e.priceMin ?? null,
    price_max: e.priceMax ?? null,
    age: e.age ?? 'unknown',
    featured: e.featured ?? false,
    url: e.url ?? null,
    ticket_url: e.ticketUrl ?? null,
    sources: e.sources ?? [],
  }));
}

function liveFetch(events: Array<Record<string, unknown>>, manifest: unknown) {
  return vi.fn(async (url: string) => {
    if (url.includes('list_gone_pages')) throw new Error('list_gone_pages must not be fetched');
    if (url.includes('list_events')) return new Response(JSON.stringify(toRows(events)), { status: 200 });
    if (url.includes('list_event_pages')) return new Response(JSON.stringify(manifest), { status: 200 });
    if (url.includes('list_sources_public')) return new Response(JSON.stringify([]), { status: 200 });
    throw new Error(url);
  }) as typeof fetch;
}

function makeDeps(env: Record<string, string | undefined>, extra: Partial<BuildDeps> = {}): { deps: BuildDeps; root: string; logs: string[]; restore: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'snap-'));
  const logs: string[] = [];
  const ow = console.warn;
  const oe = console.error;
  const ol = console.log;
  console.warn = (...a: unknown[]) => {
    logs.push(a.join(' '));
    ow(...a);
  };
  console.error = (...a: unknown[]) => {
    logs.push(a.join(' '));
    oe(...a);
  };
  console.log = (...a: unknown[]) => {
    logs.push(a.join(' '));
    ol(...a);
  };
  const deps: BuildDeps = {
    fetch: vi.fn().mockRejectedValue(new Error('list_events HTTP 500')),
    prevDeploy: vi.fn().mockResolvedValue({ ok: false, reason: 'http_404' }),
    env,
    now: () => '2026-12-04T18:00:00.000Z',
    writeFile: (p, data) => {
      const full = join(root, p);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, data);
    },
    readFile: (p) => {
      if (p.startsWith('/') || p.includes('fixtures/')) return readFileSync(p, 'utf8');
      return readFileSync(join(root, p), 'utf8');
    },
    exists: (p) => existsSync(join(root, p)),
    mkdir: (p) => mkdirSync(join(root, p), { recursive: true }),
    ...extra,
  };
  return {
    deps,
    root,
    logs,
    restore: () => {
      console.warn = ow;
      console.error = oe;
      console.log = ol;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function nManifest(n: number) {
  const pages = Array.from({ length: n }, (_, i) => ({
    slug: `example-n-${String(i).padStart(3, '0')}-aa0001`,
    pageState: 'upcoming' as const,
  }));
  const events = pages.map((p, i) => ({
    id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    slug: p.slug,
    title: 'T',
    summary: 'S',
    startsAt: '2026-12-10T20:00:00.000Z',
    endsAt: null,
    allDay: false,
    categories: ['community'],
    sources: ['Example Source A'],
  }));
  const manifest = {
    v: 1,
    pageTotal: n,
    redirectTotal: 0,
    pageCapHit: false,
    redirectCapHit: false,
    pages,
    redirects: [],
  };
  return { events, manifest };
}

const liveEnv = {
  CF_PAGES: '1',
  NEXT_PUBLIC_SUPABASE_URL: 'https://example.org',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'k',
};

const rmDirs: string[] = [];
afterAll(() => { for (const d of rmDirs) rmSync(d, { recursive: true, force: true }); });

describe('AC-SEO-S2-05 build-snapshot main()', () => {
  it('writes an announcement eight months out into the searchable snapshot and the detail route map', async () => {
    const { events, manifest } = nManifest(1);
    events[0] = { ...events[0], title: 'Summer Ridge Race', startsAt: '2027-08-10T17:00:00Z' };
    const base = liveFetch(events, manifest);
    const measured: typeof fetch = (input, init) => {
      if (String(input).includes('rpc/list_events?')) expect(JSON.parse(String(init?.body))).toEqual({ p_days: 366 });
      return base(input, init);
    };
    const { deps, root, restore } = makeDeps(liveEnv, { fetch: measured, prevDeploy: vi.fn().mockResolvedValue({ ok: true, info: { eventPages: 1, redirects: 0 } }) });
    try {
      expect(await main(deps)).toBe(0);
      const snapshot = readBuildSnapshot(join(root, 'public/data/events.json'));
      const found = applyFilters(snapshot.events, { ...EMPTY_FILTERS, q: 'ridge race' }, Date.parse(deps.now()));
      expect(found.map(e => e.slug)).toEqual([events[0].slug]);
      const { routes } = eventRoutes(snapshot, readManifest(join(root, '.build/event-pages.json')), Date.parse(deps.now()));
      expect(routes.has(events[0].slug)).toBe(true);
    } finally { restore(); }
  });

  it('CF_PAGES=1, no fixtures, list_events 500 → 1, FAIL, no file written', async () => {
    const { deps, root, logs, restore } = makeDeps(liveEnv);
    expect(await main(deps)).toBe(1);
    expect(logs.some((l) => l.includes('snapshot: FAIL list_events failed'))).toBe(true);
    expect(existsSync(join(root, 'public/data/events.json'))).toBe(false);
    restore();
  });

  it('manifest bad envelope with MANIFEST_FIXTURE → 1', async () => {
    const bad = mkdtempSync(join(tmpdir(), 'bad-'));
    rmDirs.push(bad);
    writeFileSync(join(bad, 'bad.json'), '{"v":2}');
    const { deps, restore } = makeDeps({
      CF_PAGES: '1',
      SNAPSHOT_FIXTURE: SNAP,
      MANIFEST_FIXTURE: join(bad, 'bad.json'),
    });
    expect(await main(deps)).toBe(1);
    restore();
  });

  it('zero still-on pages → 1', async () => {
    const ended = {
      v: 1,
      pageTotal: 1,
      redirectTotal: 0,
      pageCapHit: false,
      redirectCapHit: false,
      pages: [
        {
          slug: 'example-ended-only-aa0001',
          pageState: 'ended',
          title: 'E',
          summary: 'S',
          startsAt: '2026-11-01T02:00:00.000Z',
          endsAt: null,
          allDay: false,
          startDate: null,
          endDate: null,
          timeKnown: true,
          venue: 'V',
          address: null,
          town: 'Truckee',
          lat: null,
          lng: null,
          categories: [],
          priceKind: 'unknown',
          priceMin: null,
          priceMax: null,
          age: 'unknown',
          url: null,
          sources: [],
        },
      ],
      redirects: [],
    };
    const { deps, logs, restore } = makeDeps(liveEnv, { fetch: liveFetch([], ended) });
    expect(await main(deps)).toBe(1);
    expect(logs.some((l) => l.includes('zero still-on'))).toBe(true);
    restore();
  });

  it('prevDeploy http_404 → 1; ALLOW_MANIFEST_DROP=1 → 0 with warning', async () => {
    const { events, manifest } = nManifest(20);
    const a = makeDeps(liveEnv, { fetch: liveFetch(events, manifest) });
    expect(await main(a.deps)).toBe(1);
    const b = makeDeps(
      { ...liveEnv, ALLOW_MANIFEST_DROP: '1' },
      { fetch: liveFetch(events, manifest) },
    );
    expect(await main(b.deps)).toBe(0);
    expect(b.logs.some((l) => l.includes('ALLOW_MANIFEST_DROP=1'))).toBe(true);
    a.restore();
    b.restore();
  });

  it('prev eventPages 100: cur 49 → 1, cur 50 → 0', async () => {
    const p49 = nManifest(49);
    const p50 = nManifest(50);
    const prev = { ok: true as const, info: { builtAt: '2026-01-01T00:00:00.000Z', eventPages: 100, redirects: 5 } };
    const d49 = makeDeps(liveEnv, { fetch: liveFetch(p49.events, p49.manifest), prevDeploy: vi.fn().mockResolvedValue(prev) });
    expect(await main(d49.deps)).toBe(1);
    const d50 = makeDeps(liveEnv, { fetch: liveFetch(p50.events, p50.manifest), prevDeploy: vi.fn().mockResolvedValue(prev) });
    expect(await main(d50.deps)).toBe(0);
    d49.restore();
    d50.restore();
  });

  it('prev redirects 9 and cur 0 → 0 (exempt)', async () => {
    const snap = JSON.parse(readFileSync(SNAP, 'utf8'));
    const man = JSON.parse(readFileSync(MAN, 'utf8'));
    const d = makeDeps(liveEnv, {
      fetch: liveFetch(snap.events, man),
      prevDeploy: vi.fn().mockResolvedValue({ ok: true, info: { builtAt: 'x', eventPages: 5, redirects: 9 } }),
    });
    expect(await main(d.deps)).toBe(0);
    d.restore();
  });

  it('ALLOW_MANIFEST_DROP with cur 49 passes shrink', async () => {
    const p49 = nManifest(49);
    const d = makeDeps(
      { ...liveEnv, ALLOW_MANIFEST_DROP: '1' },
      {
        fetch: liveFetch(p49.events, p49.manifest),
        prevDeploy: vi.fn().mockResolvedValue({ ok: true, info: { builtAt: 'x', eventPages: 100, redirects: 0 } }),
      },
    );
    expect(await main(d.deps)).toBe(0);
    d.restore();
  });

  it('CF_PAGES unset and list_events 500 → 0, empty snapshot', async () => {
    const { deps, root, restore } = makeDeps({
      NEXT_PUBLIC_SUPABASE_URL: 'https://example.org',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'k',
    });
    expect(await main(deps)).toBe(0);
    const body = JSON.parse(readFileSync(join(root, 'public/data/events.json'), 'utf8'));
    expect(body.events).toEqual([]);
    restore();
  });

  it('CF_PAGES=1 with fixtures → 0 and prevDeploy never called', async () => {
    const prev = vi.fn();
    const { deps, restore } = makeDeps(
      { CF_PAGES: '1', SNAPSHOT_FIXTURE: SNAP, MANIFEST_FIXTURE: MAN },
      { prevDeploy: prev },
    );
    expect(await main(deps)).toBe(0);
    expect(prev).not.toHaveBeenCalled();
    restore();
  });
});
describe('manifest round trip (S2 fix: written file must parse back)', () => {
  it('the .build/event-pages.json main() writes is read back by readManifest with every page', async () => {
    const { deps, root, restore } = makeDeps({ SNAPSHOT_FIXTURE: SNAP, MANIFEST_FIXTURE: MAN });
    expect(await main(deps)).toBe(0);
    const written = JSON.parse(readFileSync(join(root, '.build/event-pages.json'), 'utf8'));
    expect(written.v).toBe(1);
    const m = readManifest(join(root, '.build/event-pages.json'));
    expect(m.pageTotal).toBe(written.pageTotal);
    expect(m.pages.length).toBe(written.pages.length);
    expect(m.pages.length).toBeGreaterThan(0);
    restore();
  });

  it('gone survives the manifest round trip in the written file', async () => {
    const manPath = mkdtempSync(join(tmpdir(), 'man-gone-'));
    writeFileSync(
      join(manPath, 'gone.json'),
      JSON.stringify({ ...JSON.parse(readFileSync(MAN, 'utf8')), gone: ['example-takedown-gone-aa0999'] }),
    );
    const { deps, root, restore } = makeDeps({
      SNAPSHOT_FIXTURE: SNAP,
      MANIFEST_FIXTURE: join(manPath, 'gone.json'),
    });
    expect(await main(deps)).toBe(0);
    const m = readManifest(join(root, '.build/event-pages.json'));
    expect(m.gone).toEqual(['example-takedown-gone-aa0999']);
    rmSync(manPath, { recursive: true, force: true });
    restore();
  });
});

describe('Takedown #216 build-snapshot TV_GONE_PAGES (CF_PAGES=1)', () => {
  const FIXTURE_GONE = 'example-takedown-gone-aa0999';
  const prevOk = vi.fn().mockResolvedValue({ ok: true, info: { builtAt: '2026-01-01T00:00:00.000Z', eventPages: 5, redirects: 0 } });

  it('gated + env unset → exit 0, unset log, empty gone, no RPC', async () => {
    const { events, manifest } = nManifest(5);
    const { deps, root, logs, restore } = makeDeps(liveEnv, {
      fetch: liveFetch(events, manifest),
      prevDeploy: prevOk,
    });
    expect(await main(deps)).toBe(0);
    const man = JSON.parse(readFileSync(join(root, '.build/event-pages.json'), 'utf8'));
    expect(man.gone).toEqual([]);
    expect(logs.some((l) => l.includes('TV_GONE_PAGES unset'))).toBe(true);
    expect(logs.some((l) => l.includes('takedown redirects 0'))).toBe(true);
    expect(logs.join('\n')).not.toContain(FIXTURE_GONE);
    restore();
  });

  it('gated + malformed env → exit 1', async () => {
    const { events, manifest } = nManifest(5);
    const { deps, restore } = makeDeps(
      { ...liveEnv, TV_GONE_PAGES: 'not-v1' },
      { fetch: liveFetch(events, manifest), prevDeploy: prevOk },
    );
    expect(await main(deps)).toBe(1);
    restore();
  });

  it('gated + env lists a live page slug → exit 0, page kept, dropped warning', async () => {
    const { events, manifest } = nManifest(5);
    const pageSlug = events[0]!.slug as string;
    const { deps, root, logs, restore } = makeDeps(
      { ...liveEnv, TV_GONE_PAGES: `v1 ${pageSlug}` },
      { fetch: liveFetch(events, manifest), prevDeploy: prevOk },
    );
    expect(await main(deps)).toBe(0);
    const man = JSON.parse(readFileSync(join(root, '.build/event-pages.json'), 'utf8'));
    expect(man.gone).toEqual([]);
    expect(man.pages.some((p: { slug: string }) => p.slug === pageSlug)).toBe(true);
    expect(logs.some((l) => l.includes('dropped 1 takedown redirect'))).toBe(true);
    expect(logs.join('\n')).not.toContain(pageSlug);
    restore();
  });
});

function EMPTY_MANIFEST_BODY() {
  return { v: 1, pageTotal: 0, redirectTotal: 0, pageCapHit: false, redirectCapHit: false, pages: [], redirects: [] };
}
