// Spec_Sources_V2 §7 (AC-SV2-24, r2 astra spec-r1 P2): drives the REAL `main(argv, deps)` of both manual readers with fake deps.
// Nothing here touches the Supabase CLI, curl or the network: `./manualDb` is mocked with functions that refuse to run, so even a
// reader that still runs `main` at import (before the testable-entry change) cannot reach the real CLI; process.exit is stubbed.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./manualDb', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const refuse = (name: string) => () => Promise.reject(new Error(`test: real manualDb.${name} must never run`));
  return {
    ...real,
    sql: refuse('sql'),
    manualGrant: refuse('manualGrant'),
    pendingRequests: refuse('pendingRequests'),
    submit: refuse('submit'),
    recordBlock: refuse('recordBlock'),
    drain: refuse('drain'),
    curlHttp: () => { throw new Error('test: real manualDb.curlHttp must never run'); },
  };
});

vi.mock('./rec1', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./rec1')>();
  return {
    ...mod,
    runRead: async () => ({ status: 'site_block', httpStatus: 403, requests: 1, notes: {} }),
  };
});

import type { ManualReadDeps } from './manual-read';

type Main = (argv: string[], deps: Record<string, unknown>) => Promise<number>;
interface Rec { grant: unknown[][]; http: unknown[]; curlHttp: number; submit: unknown[][]; logs: string[]; events: string[] }
interface Over {
  grant?: () => Promise<{ grant: string; source?: unknown; refused?: string }>;
  pending?: unknown[];
  sqlRows?: unknown[];
  curlHttp?: ManualReadDeps['curlHttp'];
}

function fakeDepsWithSql(o: Over = {}) {
  const base = fakeDeps(o);
  if (o.sqlRows) {
    (base.deps as { sql: (q: string) => Promise<unknown[]> }).sql = async () => o.sqlRows!;
  }
  return base;
}

function fakeDeps(o: Over = {}) {
  const rec: Rec = { grant: [], http: [], curlHttp: 0, submit: [], logs: [], events: [] };
  const deps = {
    sql: async () => o.sqlRows ?? [],
    manualGrant: async (slug: string, opts?: unknown) => { rec.grant.push([slug, opts]); return o.grant ? o.grant() : { grant: '', refused: 'gate' }; },
    pendingRequests: async () => o.pending ?? [],
    curlHttp: o.curlHttp ?? (() => { rec.curlHttp++; return async (req: unknown) => { rec.http.push(req); return { status: 200, body: '', complete: true, exit: 0, truncated: false }; }; }),
    submit: async (...a: unknown[]) => { rec.submit.push(a); return {}; },
    recordBlock: async () => { rec.events.push('recordBlock'); },
    drain: async () => {},
    log: (line: string) => {
      rec.logs.push(line);
      if (/refused slug=/.test(line)) rec.events.push('refused');
    },
  };
  return { deps, rec };
}

let manualRead: { main?: Main };
let tdrpd: { main?: Main };
beforeAll(async () => {
  vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  manualRead = (await import('./manual-read')) as unknown as { main?: Main };
  tdrpd = (await import('./tdrpd-refresh')) as unknown as { main?: Main };
});
const mainOf = (m: { main?: Main }): Main => {
  expect(typeof m.main, 'the reader exports a testable main(argv, deps)').toBe('function');
  return m.main as Main;
};

describe('manual-read.ts main(argv, deps)', () => {
  it('--requested <slug> -> manualGrant(slug, { requested: true })', async () => {
    const { deps, rec } = fakeDeps();
    await mainOf(manualRead)(['--requested', 'bar-of-america'], deps);
    expect(rec.grant).toEqual([['bar-of-america', { requested: true }]]);
  });
  it('<slug> -> manualGrant(slug, {}) with no requested flag', async () => {
    const { deps, rec } = fakeDeps();
    await mainOf(manualRead)(['bar-of-america'], deps);
    expect(rec.grant).toHaveLength(1);
    const [slug, opts] = rec.grant[0] as [string, { requested?: boolean } | undefined];
    expect(slug).toBe('bar-of-america');
    expect(Boolean(opts?.requested)).toBe(false);
  });
  it('a withdrawn request -> exit 3, "request withdrawn" logged, zero source requests', async () => {
    const { deps, rec } = fakeDeps({ grant: async () => ({ grant: '', refused: 'withdrawn' }) });
    expect(await mainOf(manualRead)(['--requested', 'bar-of-america'], deps)).toBe(3);
    expect(rec.logs.some((l) => l.includes('request withdrawn: skipped (nothing read)'))).toBe(true);
    expect(rec.http).toHaveLength(0);
    expect(rec.submit).toHaveLength(0);
  });
  it('a gated grant (read in the last 24 h) -> exit 3 with the existing refusal line, zero source requests', async () => {
    const { deps, rec } = fakeDeps({ grant: async () => ({ grant: '', refused: 'gate' }) });
    expect(await mainOf(manualRead)(['--requested', 'diamond-peak'], deps)).toBe(3);
    expect(rec.logs.some((l) => l.includes('grant refused'))).toBe(true);
    expect(rec.logs.some((l) => l.includes('request withdrawn'))).toBe(false);
    expect(rec.http).toHaveLength(0);
  });
  it('manualGrant rejecting grant_call_failed -> main rejects (the entry exits 1), zero source requests', async () => {
    const { deps, rec } = fakeDeps({ grant: () => Promise.reject(new Error('grant_call_failed')) });
    await expect(mainOf(manualRead)(['--requested', 'bar-of-america'], deps)).rejects.toThrow('grant_call_failed');
    expect(rec.http).toHaveLength(0);
  });
  it('--requests prints the formatRequests lines and reads nothing', async () => {
    const pending = [
      { slug: 'bar-of-america', requestedAt: '2026-11-02T02:40:00.000Z', nextDueAt: null },
      { slug: 'diamond-peak', requestedAt: '2026-11-02T02:41:00.000Z', nextDueAt: '2999-01-01T17:17:00.000Z' },
    ];
    const { deps, rec } = fakeDeps({ pending });
    expect(await mainOf(manualRead)(['--requests'], deps)).toBe(0);
    expect(rec.logs).toHaveLength(2);
    expect(rec.logs[0]).toMatch(/^bar-of-america · requested .+ PT · readable now$/u);
    expect(rec.logs[1]).toMatch(/^diamond-peak · requested .+ PT · readable after .+ PT$/u);
    expect(rec.grant).toHaveLength(0);
    expect(rec.http).toHaveLength(0);
  });
  it('--requests with nothing pending prints "no pending read requests"', async () => {
    const { deps, rec } = fakeDeps({ pending: [] });
    expect(await mainOf(manualRead)(['--requests'], deps)).toBe(0);
    expect(rec.logs).toEqual(['no pending read requests']);
  });
  it('--requests --slugs prints only the slugs, one per line', async () => {
    const pending = [
      { slug: 'bar-of-america', requestedAt: '2026-11-02T02:40:00.000Z', nextDueAt: null },
      { slug: 'tdrpd-rec1', requestedAt: '2026-11-02T02:41:00.000Z', nextDueAt: null },
    ];
    const { deps, rec } = fakeDeps({ pending });
    expect(await mainOf(manualRead)(['--requests', '--slugs'], deps)).toBe(0);
    expect(rec.logs).toEqual(['bar-of-america', 'tdrpd-rec1']);
    expect(rec.grant).toHaveLength(0);
  });
  it('AC-B3A-16 tcpud-rec1 dispatches to rec1-read (not the tdrpd usage exit)', async () => {
    const { deps, rec } = fakeDepsWithSql({ sqlRows: [{ family: 'rec1_catalog' }] });
    const code = await mainOf(manualRead)(['tcpud-rec1'], deps);
    expect(rec.logs.some((l) => l.includes('tdrpd-refresh'))).toBe(false);
    expect(rec.logs.some((l) => /usage: manual-read/.test(l))).toBe(false);
    expect(code).not.toBe(1);
  });

  it('AC-B3A-17 stdout drops= and requests=/robots= on honest manual read', async () => {
    vi.useFakeTimers();
    try {
      const { fixture } = await import('../testing/fakes');
      const page = fixture('alterra/palisades.html');
      const robots = fixture('honest/allow.txt');
      const palCfg = JSON.parse(fixture('alterra/palisades.cfg.json')) as Record<string, unknown>;
      const { deps, rec } = fakeDeps({
        grant: async () => ({
          grant: 'g-honest',
          source: { slug: 'palisades-tahoe', family: 'alterra_events', config: { ...palCfg, readMode: 'honest', mapper: 'manual_alterra', feedUrl: 'https://www.palisadestahoe.com/x' }, allowed_hosts: ['www.palisadestahoe.com'], allowed_methods: ['html'], page_cap: 4 },
        }),
        curlHttp: () => {
          rec.curlHttp++;
          return async (req: { url: string }) => {
            rec.http.push(req);
            if (req.url.endsWith('/robots.txt')) return { status: 200, body: robots, complete: true, exit: 0, truncated: false };
            return { status: 200, body: page, complete: true, exit: 0, truncated: false };
          };
        },
      });
      const run = mainOf(manualRead)(['palisades-tahoe'], deps);
      await vi.runAllTimersAsync();
      await run;
      expect(rec.logs.some((l) => l.includes('drops=') && l.includes('"contact_in_fact"'))).toBe(true);
      expect(rec.logs.some((l) => /requests=\d+/.test(l) && /robots=\d+/.test(l))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

});

describe('tdrpd-refresh.ts main(argv, deps)', () => {
  const sqlRows = [{ config: { catalogUrl: 'https://secure.rec1.com/CA/tdrpd/catalog', tz: 'America/Los_Angeles', town: 'Truckee', venues: [] }, page_cap: 80, family: 'rec1_catalog', ok: true }];
  it("--requested -> manualGrant('tdrpd-rec1', { requested: true })", async () => {
    const { deps, rec } = fakeDeps({ sqlRows });
    await mainOf(tdrpd)(['--requested'], deps);
    expect(rec.grant).toEqual([['tdrpd-rec1', { requested: true }]]);
  });
  it('a withdrawn request -> exit 3, "request withdrawn: nothing read", zero source requests', async () => {
    const { deps, rec } = fakeDeps({ sqlRows, grant: async () => ({ grant: '', refused: 'withdrawn' }) });
    expect(await mainOf(tdrpd)(['--requested'], deps)).toBe(3);
    expect(rec.logs.some((l) => l.includes('request withdrawn: nothing read'))).toBe(true);
    expect(rec.http).toHaveLength(0);
    expect(rec.curlHttp).toBe(0);
    expect(rec.submit).toHaveLength(0);
  });
  it("no flag -> manualGrant('tdrpd-rec1', { requested: false }); a gated grant exits 3 with zero requests", async () => {
    const { deps, rec } = fakeDeps({ sqlRows });
    expect(await mainOf(tdrpd)([], deps)).toBe(3);
    expect(rec.grant).toEqual([['tdrpd-rec1', { requested: false }]]);
    expect(rec.http).toHaveLength(0);
  });
  it('manualGrant rejecting grant_call_failed -> main rejects, zero source requests', async () => {
    const { deps, rec } = fakeDeps({ sqlRows, grant: () => Promise.reject(new Error('grant_call_failed')) });
    await expect(mainOf(tdrpd)(['--requested'], deps)).rejects.toThrow('grant_call_failed');
    expect(rec.http).toHaveLength(0);
  });
});

const BAR_SOURCE = {
  slug: 'bar-of-america',
  config: { family: 'manual_gcal', url: 'https://calendar.google.com/calendar/ical/x/basic.ics', allowed_hosts: ['calendar.google.com'], allowed_methods: ['feed'], page_cap: 2 },
};

describe('manual read block (AC-M2b-02)', () => {
  beforeEach(async () => {
    const mod = await import('./manual');
    vi.spyOn(mod, 'manualAdapter').mockReturnValue({
      version: 'manual.test',
      family: 'manual_gcal',
      fetch: async () => { throw new mod.ManualBlock(403); },
    });
    vi.spyOn(mod, 'postProcess').mockImplementation((items: unknown[]) => ({ items: items as never[], invalid: 0, noticeDropped: 0, cancelled: 0 }));
  });
  afterEach(() => vi.restoreAllMocks());
  it('AC-B3A-06 manual-read refused slug= before recordBlock', async () => {
    const { deps, rec } = fakeDeps({ grant: async () => ({ grant: 'g-m2b', source: BAR_SOURCE }) });
    expect(await mainOf(manualRead)(['bar-of-america'], deps)).toBe(2);
    expect(rec.logs.some((l) => l.includes('refused slug=bar-of-america http=403'))).toBe(true);
    expect(rec.events).toEqual(['refused', 'recordBlock']);
  });
  it('tdrpd-refresh.ts prints refused slug= before recordBlock on site_block', async () => {
    const tdrpdSrc = {
      slug: 'tdrpd-rec1', family: 'rec1_catalog', page_cap: 80, allowed_hosts: ['secure.rec1.com'], allowed_methods: ['html', 'api'],
      config: { catalogUrl: 'https://secure.rec1.com/CA/tdrpd/catalog', tz: 'America/Los_Angeles', venues: [] },
    };
    const sqlRows = [{ config: tdrpdSrc.config, page_cap: 80, family: 'rec1_catalog', ok: true }];
    const { deps, rec } = fakeDeps({ sqlRows, grant: async () => ({ grant: 'g-tdrpd', source: tdrpdSrc }) });
    expect(await mainOf(tdrpd)([], deps)).toBe(2);
    expect(rec.logs.some((l) => l.includes('refused slug=tdrpd-rec1 http=403'))).toBe(true);
    expect(rec.events).toEqual(['refused', 'recordBlock']);
  });
});
