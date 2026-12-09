import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { main, type BuildDeps } from './build-snapshot';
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
  console.warn = (...a: unknown[]) => {
    logs.push(a.join(' '));
    ow(...a);
  };
  console.error = (...a: unknown[]) => {
    logs.push(a.join(' '));
    oe(...a);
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
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function nManifest(n: number) {
  const pages = Array.from({ length: n }, (_, i) => ({ slug: `example-n-${String(i).padStart(3, '0')}`, pageState: 'upcoming' }));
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
});
