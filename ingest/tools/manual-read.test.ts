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

type Main = (argv: string[], deps: ManualReadDeps) => Promise<number>;
interface Rec { grant: unknown[][]; http: unknown[]; curlHttp: number; submit: unknown[][]; logs: string[]; events: string[] }
interface Over {
  grant?: () => Promise<{ grant: string; source?: unknown; refused?: string }>;
  pending?: unknown[];
  sqlRows?: unknown[];
  curlHttp?: ManualReadDeps['curlHttp'];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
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
    ...(o.now ? { now: o.now } : {}),
    ...(o.sleep ? { sleep: o.sleep } : {}),
  } as ManualReadDeps;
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

it.each([true, false])('submits complete fixed feed coverage only to a capable grant (%s)', async (supported) => {
  const { fixture, source } = await import('../testing/fakes');
  const src = source({ family: 'ics', last_calendar_sweep_failed: supported ? false : undefined,
    allowed_hosts: ['feed.example.test'], allowed_methods: ['feed'], config: { mapper: 'manual_gcal',
      feedUrl: 'https://feed.example.test/events.ics', link: 'https://feed.example.test/events' } });
  const { deps, rec } = fakeDeps({ grant: async () => ({ grant: 'g-test', source: src }),
    curlHttp: () => async () => ({ status: 200, exit: 0, complete: true, truncated: false, body: fixture('ics/empty.ics') }) });
  const code = await mainOf(manualRead)(['bar-of-america'], deps);
  expect(code).toBe(supported ? 0 : 3);
  expect(rec.submit[0][4]).toMatchObject(supported ? { inventory_complete: true, inventory_series_complete: true }
    : { error_code: 'calendar_schema_pending' });
});

it('manual Google Calendar sends only hashed identifiers for bounded recurrence rules', async () => {
  const { createHash } = await import('node:crypto');
  const { fixture, source } = await import('../testing/fakes');
  const src = source({ family: 'ics', allowed_hosts: ['feed.example.test'], allowed_methods: ['feed'],
    config: { mapper: 'manual_gcal', feedUrl: 'https://feed.example.test/events.ics', link: 'https://feed.example.test/events' } });
  const { deps, rec } = fakeDeps({ grant: async () => ({ grant: 'g-test', source: src }),
    curlHttp: () => async () => ({ status: 200, exit: 0, complete: true, truncated: false, body: fixture('ics/rrule_weekly.ics') }) });
  expect(await mainOf(manualRead)(['bar-of-america'], deps)).toBe(0);
  expect(rec.submit[0][4]).toMatchObject({ inventory_complete: true,
    inventory_rule_hashes: [createHash('sha256').update('rrule-weekly@example.test').digest('hex')] });
  expect(JSON.stringify(rec.submit[0][4])).not.toContain('example.test');
});

const ROUND_CFG = {
  mapper: 'manual_mindbody',
  readMode: 'honest',
  widgetId: 'd2521324707',
  weeks: 4,
  link: 'https://www.truckeeroundhouse.org/classes',
  tz: 'America/Los_Angeles',
  town: 'Truckee',
  hints: ['learning'],
  venue: {
    name: 'Truckee Roundhouse',
    address: '12116 Chandelle Way, Truckee, CA 96161',
    lat: 39.320445227072,
    lng: -120.149772863832,
  },
};
const ROUND_SOURCE = {
  last_calendar_sweep_failed: false,
  slug: 'truckee-roundhouse',
  family: 'mindbody_widget',
  allowed_hosts: ['widgets.mindbodyonline.com', 'www.truckeeroundhouse.org'],
  allowed_methods: ['feed'],
  page_cap: 4,
  config: ROUND_CFG,
};

const MB_URLS = [
  'https://widgets.mindbodyonline.com/widgets/schedules/d2521324707/load_markup?options%5Bstart_date%5D=2026-12-01',
  'https://widgets.mindbodyonline.com/widgets/schedules/d2521324707/load_markup?options%5Bstart_date%5D=2026-12-08',
  'https://widgets.mindbodyonline.com/widgets/schedules/d2521324707/load_markup?options%5Bstart_date%5D=2026-12-15',
  'https://widgets.mindbodyonline.com/widgets/schedules/d2521324707/load_markup?options%5Bstart_date%5D=2026-12-22',
];

describe('AC-B4-06 truckee-roundhouse honest manual read', () => {
  it('robots once, 4 content GETs in order, >= 6 s apart, TruckeeVibesBot UA', async () => {
    const { fixture: loadFx } = await import('../testing/fakes');
    const week = loadFx('mindbody/week-a.json');
    const robots = loadFx('honest/allow.txt');
    let t = Date.parse('2026-12-01T20:00:00Z');
    const gaps: number[] = [];
    const seen: { url: string; ua?: string; at: number }[] = [];
    vi.useFakeTimers({ now: t });
    const { deps, rec } = fakeDeps({
      grant: async () => ({ grant: 'g-rh', source: ROUND_SOURCE }),
      now: () => t,
      sleep: async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); t += ms; },
      curlHttp: (_d, _j, _l, _m, ua) => async (req: { url: string }) => {
        const at = t;
        if (seen.length) gaps.push(at - seen[seen.length - 1].at);
        seen.push({ url: req.url, ua, at });
        if (req.url.endsWith('/robots.txt')) return { status: 200, body: robots, complete: true, exit: 0, truncated: false };
        const weekStart = new URL(req.url).searchParams.get('options[start_date]');
        const body = weekStart === '2026-12-01' ? week : loadFx('mindbody/empty-week.json').replaceAll('2026-12-15', weekStart!);
        return { status: 200, body, complete: true, exit: 0, truncated: false };
      },
    });
    let code = 1;
    try {
      const run = mainOf(manualRead)(['truckee-roundhouse'], deps);
      await vi.runAllTimersAsync();
      code = await run;
    } finally {
      vi.useRealTimers();
    }
    expect(code).toBe(0);
    expect(rec.logs.some((l) => /requests=4/.test(l) && /robots=1/.test(l))).toBe(true);
    const content = seen.filter((s) => !s.url.includes('robots.txt'));
    expect(content.map((s) => s.url)).toEqual(MB_URLS);
    expect(seen.every((s) => s.ua === 'TruckeeVibesBot/1.0 (+https://truckeevibes.com/bot/)')).toBe(true);
    for (let i = 1; i < content.length; i++) expect(content[i].at - content[i - 1].at).toBeGreaterThanOrEqual(6_000);
  });
});

describe('AC-B4-07 block and stops on truckee-roundhouse', () => {
  it('403 on week 2: refused line before recordBlock, exit 2, no 3rd GET', async () => {
    const { fixture: loadFx } = await import('../testing/fakes');
    const week = loadFx('mindbody/week-a.json');
    let t = Date.parse('2026-12-01T20:00:00Z');
    let n = 0;
    vi.useFakeTimers({ now: t });
    const { deps, rec } = fakeDeps({
      grant: async () => ({ grant: 'g-rh', source: ROUND_SOURCE }),
      now: () => t,
      sleep: async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); t += ms; },
      curlHttp: () => async (req: { url: string }) => {
        if (req.url.endsWith('/robots.txt')) return { status: 200, body: loadFx('honest/allow.txt'), complete: true, exit: 0, truncated: false };
        n++;
        if (n === 1) return { status: 200, body: week, complete: true, exit: 0, truncated: false };
        if (n === 2) return { status: 403, body: 'denied', complete: true, exit: 0, truncated: false };
        return { status: 200, body: week, complete: true, exit: 0, truncated: false };
      },
    });
  let code = 1;
  try {
    const run = mainOf(manualRead)(['truckee-roundhouse'], deps);
    await vi.runAllTimersAsync();
    code = await run;
  } finally { vi.useRealTimers(); }
    expect(code).toBe(2);
    expect(rec.logs.some((l) => l.includes('refused slug=truckee-roundhouse'))).toBe(true);
    expect(rec.events.indexOf('refused')).toBeLessThan(rec.events.indexOf('recordBlock'));
    expect(n).toBe(2);
  });
  it('non-JSON 200 -> layout_changed exit 1', async () => {
    const { fixture: loadFx } = await import('../testing/fakes');
    let t = Date.parse('2026-12-01T20:00:00Z');
    let n = 0;
    vi.useFakeTimers({ now: t });
    const { deps, rec } = fakeDeps({
      grant: async () => ({ grant: 'g-rh', source: ROUND_SOURCE }),
      now: () => t,
      sleep: async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); t += ms; },
      curlHttp: () => async (req: { url: string }) => {
        if (req.url.endsWith('/robots.txt')) return { status: 200, body: loadFx('honest/allow.txt'), complete: true, exit: 0, truncated: false };
        n++;
        if (n === 1) return { status: 200, body: loadFx('mindbody/week-a.json'), complete: true, exit: 0, truncated: false };
        return { status: 200, body: loadFx('mindbody/not-json.txt'), complete: true, exit: 0, truncated: false };
      },
    });
    let code = 0;
    try {
      const run = mainOf(manualRead)(['truckee-roundhouse'], deps);
      await vi.runAllTimersAsync();
      code = await run;
    } finally { vi.useRealTimers(); }
    expect(code).toBe(1);
    expect(rec.logs.some((l) => /layout_changed/.test(l))).toBe(true);
    expect(n).toBe(2);
    expect(rec.submit[0][4]).toMatchObject({ error_code: 'partial_calendar', error_detail: 'layout_changed',
      calendar_sweep: 'month', covered_from: '2026-12-01', covered_until: '2026-12-08' });
  });
  it('incomplete week 3 preserves observations and coverage from the first two weeks', async () => {
    const { fixture: loadFx } = await import('../testing/fakes');
    let t = Date.parse('2026-12-01T20:00:00Z');
    let n = 0;
    vi.useFakeTimers({ now: t });
    const { deps, rec } = fakeDeps({
      grant: async () => ({ grant: 'g-rh', source: ROUND_SOURCE }),
      now: () => t,
      sleep: async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); t += ms; },
      curlHttp: () => async (req: { url: string }) => {
        if (req.url.endsWith('/robots.txt')) return { status: 200, body: loadFx('honest/allow.txt'), complete: true, exit: 0, truncated: false };
        n++;
        if (n <= 2) return { status: 200, body: loadFx(n === 1 ? 'mindbody/week-a.json' : 'mindbody/week-b.json'), complete: true, exit: 0, truncated: false };
        return { status: 200, body: '', complete: false, exit: 28, truncated: true };
      },
    });
    let code = 0;
    try {
      const run = mainOf(manualRead)(['truckee-roundhouse'], deps);
      await vi.runAllTimersAsync();
      code = await run;
    } finally { vi.useRealTimers(); }
    expect(code).toBe(1);
    expect(rec.logs.some((l) => /transport_incomplete/.test(l))).toBe(true);
    expect(rec.submit).toHaveLength(1);
    expect(rec.submit[0][2]).toBe('ok');
    expect((rec.submit[0][3] as unknown[]).length).toBeGreaterThan(0);
    expect(rec.submit[0][4]).toMatchObject({ error_code: 'partial_calendar', error_detail: 'transport_incomplete',
      calendar_sweep: 'month', covered_from: '2026-12-01', covered_until: '2026-12-15' });
    expect(n).toBe(3);
  });
  it.each([1, 2])('continues collecting later weeks after one unreadable card in week %s', async (badWeek) => {
    const { fixture } = await import('../testing/fakes');
    vi.useFakeTimers({ now: Date.parse('2026-12-01T20:00:00Z') });
    try {
      const weeks: string[] = [];
      const { deps, rec } = fakeDeps({
        grant: async () => ({ grant: 'g-rh', source: ROUND_SOURCE }),
        now: () => Date.now(), sleep: async ms => { vi.advanceTimersByTime(ms); },
        curlHttp: () => async req => {
          let body = fixture('honest/allow.txt');
          if (!req.url.endsWith('/robots.txt')) {
            const start = new URL(req.url).searchParams.get('options[start_date]')!;
            weeks.push(start);
            const page = JSON.parse(fixture('mindbody/week-b.json'));
            page.class_sessions = page.class_sessions.replaceAll('date-2026-12-08', 'date-' + start)
              .replaceAll(/datetime="2026-12-\d{2}/g, 'datetime="' + start)
              .replaceAll('88801', '88' + String(weeks.length));
            if (weeks.length === badWeek) page.class_sessions = page.class_sessions.replace('Wood Shop 101 - 2 Days - $145', 'Wood Shop $145 course');
            body = JSON.stringify(page);
          }
          return { status: 200, body, complete: true, truncated: false, exit: 0 };
        },
      });
      expect(await mainOf(manualRead)(['truckee-roundhouse'], deps)).toBe(1);
      expect(weeks).toEqual(['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22']);
      expect(rec.submit[0][4]).toMatchObject({ error_code: 'partial_calendar', error_detail: 'invalid_event',
        covered_from: '2026-12-01', covered_until: weeks[badWeek - 1] });
      expect(rec.submit[0][3]).toEqual(expect.arrayContaining([expect.objectContaining({ externalKey: 'mindbody:d2521324707#884' })]));
    } finally { vi.useRealTimers(); }
  });
  it('a repeated week does not age any events in the requested second week', async () => {
    const { fixture } = await import('../testing/fakes');
    const at = Date.parse('2026-12-01T20:00:00Z');
    vi.useFakeTimers({ now: at });
    try {
      const { deps, rec } = fakeDeps({
        grant: async () => ({ grant: 'g-rh', source: ROUND_SOURCE }),
        now: () => Date.now(),
        sleep: async ms => { vi.advanceTimersByTime(ms); },
        curlHttp: () => async req => ({ status: 200, complete: true, truncated: false, exit: 0,
          body: fixture(req.url.endsWith('/robots.txt') ? 'honest/allow.txt' : 'mindbody/week-a.json') }),
      });
      expect(await mainOf(manualRead)(['truckee-roundhouse'], deps)).toBe(1);
      expect(rec.submit[0][4]).toMatchObject({ error_code: 'partial_calendar', covered_from: '2026-12-01', covered_until: '2026-12-08' });
      expect((rec.submit[0][3] as unknown[]).length).toBeGreaterThan(0);
    } finally { vi.useRealTimers(); }
  });
  it('weeks 5 with page_cap 4 -> config_mindbody_invalid, zero source requests', async () => {
    const { deps, rec } = fakeDeps({
      grant: async () => ({ grant: 'g-rh', source: { ...ROUND_SOURCE, config: { ...ROUND_CFG, weeks: 5 } } }),
    });
    expect(await mainOf(manualRead)(['truckee-roundhouse'], deps)).toBe(1);
    expect(rec.logs.some((l) => l.includes('config_mindbody_invalid'))).toBe(true);
    expect(rec.http).toHaveLength(0);
  });
});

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
