// Amendment R3 item 5 (rereview finding 3): one real-main test of `manual-read.ts --requested tcpud-rec1` through the fetch path.
// The real manual-read main dispatches to the real rec1-read main (toRec1ReadDeps), the real honest client and the real Rec1 reader;
// only the database calls and curl are fakes (A.14 TCPUD fixtures). manual-read.test.ts stubs runRead, so this lives in its own file.
import { describe, expect, it, vi } from 'vitest';
import type { ManualReadDeps } from './manual-read';
import type { CurlReq, CurlResult } from './manualDb';
import { HONEST_UA } from './honest';
import { fixture } from '../testing/fakes';

vi.mock('./manualDb', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const refuse = (name: string) => () => Promise.reject(new Error(`test: real manualDb.${name} must never run`));
  return {
    ...real, sql: refuse('sql'), manualGrant: refuse('manualGrant'), pendingRequests: refuse('pendingRequests'), submit: refuse('submit'),
    recordBlock: refuse('recordBlock'), drain: refuse('drain'),
    curlHttp: () => { throw new Error('test: real manualDb.curlHttp must never run'); },
  };
});

const CFG = { readMode: 'honest', catalogUrl: 'https://secure.rec1.com/CA/tcpud/catalog', tabs: ['youthprograms'], tz: 'America/Los_Angeles', town: 'Tahoe City', venues: [] };
const GRANT = { slug: 'tcpud-rec1', family: 'rec1_catalog', page_cap: 12, allowed_hosts: ['secure.rec1.com'], allowed_methods: ['html', 'api'], config: CFG };
const ROUTES: Array<[RegExp, string]> = [
  [/\/catalog$/, 'rec1/catalog.html'], [/\/getTabs\//, 'rec1/tcpud-tabs.json'], [/\/getItems\//, 'rec1/tcpud-items.json'],
  [/\/getActivitySessions\/.*\/9101$/, 'rec1/tcpud-group-g1.json'], [/\/getActivitySessions\/.*\/9102$/, 'rec1/tcpud-group-g2.json'],
];

describe('R3-5 manual-read.ts --requested tcpud-rec1 (real main, fetch path, fakes)', () => {
  it('request-bound grant, robots, catalog, getTabs, getItems, both groups with the bot UA; one ok submit; drain; exit 0', async () => {
    const grants: unknown[][] = [];
    const http: Array<{ method: string; url: string; ua?: string; form?: Record<string, string> }> = [];
    const submits: unknown[][] = [];
    const logs: string[] = [];
    let drained = 0;
    const deps = {
      sql: async (q: string) => (/select family from public\.sources/.test(q) ? [{ family: 'rec1_catalog' }]
        : /select config, page_cap, family/.test(q) ? [{ config: CFG, page_cap: 12, family: 'rec1_catalog', ok: true }] : []),
      manualGrant: async (slug: string, opts?: unknown) => { grants.push([slug, opts]); return { grant: 'g-req-tcpud', source: GRANT }; },
      pendingRequests: async () => [],
      curlHttp: (_dir: string, _jar: boolean, _log?: (s: string) => void, _max?: number, ua?: string) => async (req: CurlReq): Promise<CurlResult> => {
        http.push({ method: req.method, url: req.url, ua, form: req.form });
        if (new URL(req.url).pathname === '/robots.txt') return { status: 404, body: '', complete: true, truncated: false, exit: 0 };
        const hit = ROUTES.find(([re]) => re.test(req.url));
        if (!hit) return { status: 404, body: 'unrouted', complete: true, truncated: false, exit: 0 };
        return { status: 200, body: fixture(hit[1]), complete: true, truncated: false, exit: 0 };
      },
      submit: async (...a: unknown[]) => { submits.push(a); return { status: 'ok', new: (a[3] as unknown[]).length }; },
      recordBlock: async () => { throw new Error('unexpected block'); },
      drain: async () => { drained++; },
      log: (l: string) => { logs.push(l); },
    } as unknown as ManualReadDeps;

    const { main } = await import('./manual-read');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(Date.parse('2026-11-30T20:00:00Z'));
    let code: number;
    try {
      let done = false;
      const p = main(['--requested', 'tcpud-rec1'], deps).finally(() => { done = true; });
      for (let i = 0; i < 200 && !done; i++) await vi.advanceTimersByTimeAsync(10_000);
      code = await p;
    } finally {
      vi.useRealTimers();
    }

    expect(code, logs.join('\n')).toBe(0);
    expect(grants).toEqual([['tcpud-rec1', { requested: true }]]);
    expect(http.every((h) => h.ua === HONEST_UA)).toBe(true);
    expect(http.map((h) => `${h.method} ${h.url.replace(/^https:\/\/secure\.rec1\.com/, '').replace(/\/[0-9a-f]{32}/, '/KEY')}`)).toEqual([
      'GET /robots.txt',
      'GET /CA/tcpud/catalog',
      'GET /CA/tcpud/catalog/getTabs/KEY',
      'POST /CA/tcpud/catalog/getItems/KEY/20788',
      'POST /CA/tcpud/catalog/getActivitySessions/KEY/20788/9101',
      'POST /CA/tcpud/catalog/getActivitySessions/KEY/20788/9102',
    ]);
    expect(submits).toHaveLength(1);
    const [grant, , status, items, meta, parser] = submits[0] as [string, string, string, Array<{ title: string }>, { robots?: unknown }, string];
    expect(grant).toBe('g-req-tcpud');
    expect(status).toBe('ok');
    expect(parser).toBe('rec1_catalog.3-h');
    expect(items.map((i) => i.title).sort()).toEqual(['Youth Art Studio', 'Youth Ice Skating: Youth Learn to Skate']);
    expect(meta.robots).toBeDefined();
    expect(logs).toContain('manual-read tcpud-rec1: sessions=3 kept=2 drops={"contact_in_fact":1}');
    expect(logs.some((l) => /^manual-read tcpud-rec1: read status=ok requests=\d+ robots=1 /.test(l))).toBe(true);
    expect(drained).toBe(1);
  }, 30_000);
});
