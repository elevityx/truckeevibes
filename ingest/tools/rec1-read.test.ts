// Spec_Coverage_Gaps_B3 Part A (AC-B3A-01, 04, 06, 13-16): generalized rec1-read.ts.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HONEST_UA } from './honest';
import type { Rec1ReadDeps } from './rec1-read';
import { fixture } from '../testing/fakes';
import { runRead, type Rec1Config } from './rec1';
import { curlArgs } from './manualDb';

vi.mock('./manualDb', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const refuse = (name: string) => () => Promise.reject(new Error(`test: real manualDb.${name}`));
  return { ...real, sql: refuse('sql'), manualGrant: refuse('manualGrant'), submit: refuse('submit'), recordBlock: refuse('recordBlock'), drain: refuse('drain') };
});

type Main = (argv: string[], deps: Rec1ReadDeps, prefix?: string) => Promise<number>;

const TCPUD_CFG = { readMode: 'honest', catalogUrl: 'https://secure.rec1.com/CA/tcpud/catalog', tabs: ['youthprograms'], tz: 'America/Los_Angeles', town: 'Tahoe City', venues: [] };
const TCPUD_GRANT = {
  slug: 'tcpud-rec1', family: 'rec1_catalog', page_cap: 12, allowed_hosts: ['secure.rec1.com'], allowed_methods: ['html', 'api'],
  config: TCPUD_CFG,
};

function fakeDeps(over: Partial<Rec1ReadDeps> & { httpBodies?: Map<string, string> } = {}) {
  const logs: string[] = [];
  const httpLog: { url: string; ua?: string }[] = [];
  const submit: unknown[][] = [];
  const events: string[] = [];
  let curlUa: string | undefined;
  const deps: Rec1ReadDeps = {
    sql: over.sql ?? (async () => [{ config: TCPUD_CFG, page_cap: 12, family: 'rec1_catalog', ok: true }]),
    log: (s) => {
      logs.push(s);
      if (/refused slug=/.test(s)) events.push('refused');
    },
    curlHttp: (jar, _log, _max, ua) => {
      curlUa = ua;
      return async (req) => {
        httpLog.push({ url: req.url, ua });
        if (over.httpBodies?.get(req.url) !== undefined) return { status: 200, body: over.httpBodies.get(req.url)!, complete: true, exit: 0, truncated: false };
        return { status: 200, body: '{}', complete: true, exit: 0, truncated: false };
      };
    },
    now: () => Date.now(),
    sleep: async () => {},
    manualGrant: (over.manualGrant ?? (async () => ({ grant: 'tok-tcpud', source: TCPUD_GRANT }))) as Rec1ReadDeps['manualGrant'],
    submit: async (...a) => { submit.push(a); return {}; },
    recordBlock: async () => { events.push('recordBlock'); },
    drain: async () => {},
    ...over,
  };
  return { deps, logs, httpLog, submit, events, curlUa: () => curlUa };
}

let rec1Main: Main;
let tdrpdMain: Main;
beforeAll(async () => {
  vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  rec1Main = ((await import('./rec1-read')) as { main: Main }).main;
  tdrpdMain = ((await import('./tdrpd-refresh')) as unknown as { main: Main }).main;
});

describe('AC-B3A-13 block before transport', () => {
  it('status 0 challenge -> 1 content request, refused before submit, exit 2', async () => {
    const { deps, logs, submit, events } = fakeDeps({
      sql: async () => [{ config: { readMode: 'honest', catalogUrl: 'https://secure.rec1.com/CA/tcpud/catalog', tabs: ['youthprograms'], tz: 'America/Los_Angeles', venues: [] }, page_cap: 12, family: 'rec1_catalog', ok: true }],
    });
  // Override curl to return challenge on first content call
    deps.curlHttp = () => async () => ({ status: 0, body: 'verify you are human', complete: false, exit: 28, truncated: false });
    const code = await rec1Main(['tcpud-rec1'], deps, 'rec1-read tcpud-rec1');
    expect(code).toBe(2);
    expect(logs.some((l) => l.includes('refused slug=tcpud-rec1'))).toBe(true);
    expect(events.indexOf('refused')).toBeLessThan(events.indexOf('recordBlock'));
    expect(submit).toHaveLength(0);
  });
});

describe('AC-B3A-01 honest UA on Rec1 path', () => {
  it('curlHttp receives HONEST_UA for tcpud-rec1 honest mode', async () => {
    const { deps, curlUa } = fakeDeps();
    try { await rec1Main(['tcpud-rec1'], deps); } catch { /* stub */ }
    expect(curlUa()).toBe(HONEST_UA);
  });
});

describe('AC-B3A-15 TDRPD legacy pin', () => {
  it('tdrpd uses prefix tdrpd-refresh: and legacy parser version in submit', async () => {
    const tdrpdGrant = {
      slug: 'tdrpd-rec1', family: 'rec1_catalog', page_cap: 80, allowed_hosts: ['secure.rec1.com'], allowed_methods: ['html', 'api'],
      config: { catalogUrl: 'https://secure.rec1.com/CA/tdrpd/catalog', tz: 'America/Los_Angeles', venues: [] },
    };
    const { deps, logs } = fakeDeps({
      sql: async () => [{ config: tdrpdGrant.config, page_cap: 80, family: 'rec1_catalog', ok: true }],
      manualGrant: (async () => ({ grant: 'g-tdrpd', source: tdrpdGrant })) as Rec1ReadDeps['manualGrant'],
    });
    const code = await tdrpdMain([], deps);
    // the default fake answers '{}' for the catalog page: no checkout key -> layout_changed, a zero-item non-ok run, exit 1
    expect(code).toBe(1);
    expect(logs.some((l) => l.startsWith('tdrpd-refresh:'))).toBe(true);
    expect(logs.some((l) => /stopped: layout_changed/.test(l))).toBe(true);
  });
  it('legacy curl has no -A (honest UA undefined)', async () => {
    // R3-4: the granted row decides honest mode, so the fake grant is TDRPD's own legacy row (not the honest TCPUD grant)
    const legacy = { catalogUrl: 'https://secure.rec1.com/CA/tdrpd/catalog', tz: 'America/Los_Angeles', venues: [] };
    const { deps, curlUa } = fakeDeps({
      sql: async () => [{ config: legacy, page_cap: 80, family: 'rec1_catalog', ok: true }],
      manualGrant: (async () => ({ grant: 'g-tdrpd', source: { slug: 'tdrpd-rec1', family: 'rec1_catalog', page_cap: 80, allowed_hosts: ['secure.rec1.com'], allowed_methods: ['html', 'api'], config: legacy } })) as Rec1ReadDeps['manualGrant'],
    });
    try { await tdrpdMain([], deps); } catch { /* */ }
    expect(curlUa()).toBeUndefined();
  });
});

// The A.14 TCPUD fixtures in the real Rec1 grammar: catalog page, getTabs, getItems (two deferred groups), getActivitySessions.
const TCPUD_ROUTES: Array<[RegExp, string]> = [
  [/\/robots\.txt$/, ''], [/\/catalog$/, 'rec1/catalog.html'], [/\/getTabs\//, 'rec1/tcpud-tabs.json'], [/\/getItems\//, 'rec1/tcpud-items.json'],
  [/\/getActivitySessions\/.*\/9101$/, 'rec1/tcpud-group-g1.json'], [/\/getActivitySessions\/.*\/9102$/, 'rec1/tcpud-group-g2.json'],
];
function tcpudDeps(over: { tabs?: string } = {}) {
  const f = fakeDeps();
  f.deps.curlHttp = () => async (req) => {
    f.httpLog.push({ url: req.url });
    const hit = TCPUD_ROUTES.find(([re]) => re.test(req.url));
    if (!hit) return { status: 404, body: 'unrouted', complete: true, exit: 0, truncated: false };
    if (hit[1] === '') return { status: 404, body: '', complete: true, exit: 0, truncated: false };
    const body = hit[1] === 'rec1/tcpud-tabs.json' && over.tabs !== undefined ? over.tabs : fixture(hit[1]);
    return { status: 200, body, complete: true, exit: 0, truncated: false };
  };
  return f;
}

describe('AC-B3A-14 tcpud-rec1 happy path', () => {
  // The tcpud fixtures hold sessions on 2026-12-05, 12-06 and 12-19, and the mapper reads the real clock
  // (rec1-read.ts mapSessions(..., new Date())); pin Date before the first session. Time still advances.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(new Date('2026-12-01T12:00:00-08:00')); });
  afterEach(() => { vi.useRealTimers(); });
  it('exit 0: robots once, catalog, getTabs, getItems, both groups; one ok submit with the youth sessions; within page_cap 12', async () => {
    const { deps, submit, httpLog, logs } = tcpudDeps();
    const code = await rec1Main(['tcpud-rec1'], deps);
    expect(code, logs.join('\n')).toBe(0);
    expect(httpLog.filter((h) => h.url.endsWith('/robots.txt'))).toHaveLength(1);
    const content = httpLog.filter((h) => !h.url.endsWith('/robots.txt')).map((h) => h.url.replace(/^.*\/catalog/, 'catalog').replace(/\/[0-9a-f]{32}/, '/KEY'));
    expect(content).toEqual(['catalog', 'catalog/getTabs/KEY', 'catalog/getItems/KEY/20788', 'catalog/getActivitySessions/KEY/20788/9101', 'catalog/getActivitySessions/KEY/20788/9102']);
    expect(content.length).toBeLessThanOrEqual(12);
    expect(submit).toHaveLength(1);
    const [, , status, items] = submit[0] as [string, string, string, Array<{ title: string; url: string }>];
    expect(status).toBe('ok');
    expect(items.length).toBeGreaterThan(0);
    // three sessions; the one with a phone number in its location is dropped (contact_in_fact)
    expect(items.map((i) => i.title).sort()).toEqual(['Youth Art Studio', 'Youth Ice Skating: Youth Learn to Skate']);
    expect(logs).toContain('rec1-read tcpud-rec1: sessions=3 kept=2 drops={"contact_in_fact":1}');
    expect(JSON.stringify(items)).not.toMatch(/530-555-0142/);
  });
  it('exit 1: getTabs without the Youth Programs tab -> layout_changed, a zero-item non-ok submit', async () => {
    const { deps, submit } = tcpudDeps({ tabs: '{"tabs":[{"id":"20786","label":"Welcome!"},{"id":"20790","label":"Adult Programs"}]}' });
    expect(await rec1Main(['tcpud-rec1'], deps)).toBe(1);
    expect(submit).toHaveLength(1);
    expect(submit[0][2]).toBe('parse_error');
    expect(submit[0][3]).toEqual([]);
    expect((submit[0][4] as { error_code?: string }).error_code).toBe('layout_changed');
  });
  it('exit 3: grant refused -> nothing read, nothing submitted', async () => {
    const { deps, submit, httpLog } = tcpudDeps();
    deps.manualGrant = (async () => ({ grant: '', refused: 'gate' })) as Rec1ReadDeps['manualGrant'];
    expect(await rec1Main(['tcpud-rec1'], deps)).toBe(3);
    expect(submit).toHaveLength(0);
    expect(httpLog).toHaveLength(0);
  });
  it('exit 3: row not enabled/manual-only -> nothing read', async () => {
    const { deps, submit, httpLog } = tcpudDeps();
    deps.sql = async () => [{ config: TCPUD_CFG, page_cap: 12, family: 'rec1_catalog', ok: false }];
    expect(await rec1Main(['tcpud-rec1'], deps)).toBe(3);
    expect(submit).toHaveLength(0);
    expect(httpLog).toHaveLength(0);
  });
});

describe('AC-B3A-15 --from map-only', () => {
  it('rejects unknown args and does not call manualGrant on --from', async () => {
    const grant = vi.fn(async () => ({ grant: 'g' }));
    const code = await rec1Main(['tdrpd-rec1', '--from', '/tmp/saved', '--bogus'], { ...fakeDeps().deps, manualGrant: grant });
    expect(code).toBe(1);
    expect(grant).not.toHaveBeenCalled();
  });
});

describe('AC-B3A-06 refused before recordBlock on Rec1', () => {
  it('recordBlock failure still exits 2 with refusal line', async () => {
    const { deps, logs } = fakeDeps({
      recordBlock: async () => { throw new Error('db'); },
    });
    deps.curlHttp = () => async () => ({ status: 403, body: 'denied', complete: true, exit: 0, truncated: false });
    const code = await rec1Main(['tcpud-rec1'], deps);
    expect(code).toBe(2);
    expect(logs.some((l) => l.includes('refused slug=tcpud-rec1'))).toBe(true);
  });
});
// Amendment R3 item 4 (rereview finding 6): after the grant, the granted source row is the only authority (config: catalogUrl, tabs,
// tz; honest mode; hosts; methods; page_cap). The pre-grant read only picks the dispatch path. A GET to the getTabs API endpoint needs
// `api` in allowed_methods.
describe('R3-4 the granted row is the only authority after the grant', () => {
  const LEGACY_PRE = { catalogUrl: 'https://secure.rec1.com/CA/tcpud-old/catalog', tabs: ['youthprograms'], tz: 'America/Los_Angeles', town: 'Tahoe City', venues: [] };
  const NEW_URL = 'https://secure.rec1.com/CA/tcpud-new/catalog';
  const withGrant = (source: Record<string, unknown>, pre: Record<string, unknown> = LEGACY_PRE) => {
    const f = tcpudDeps();
    let ua: string | undefined = 'unset';
    const inner = f.deps.curlHttp;
    f.deps.curlHttp = (jar, log, max, u) => { ua = u; return inner(jar, log, max, u); };
    f.deps.sql = async () => [{ config: pre, page_cap: 80, family: 'rec1_catalog', ok: true }];
    f.deps.manualGrant = (async () => ({ grant: 'tok-tcpud', source: { ...TCPUD_GRANT, ...source } })) as Rec1ReadDeps['manualGrant'];
    return { ...f, ua: () => ua };
  };
  const content = (h: { url: string }[]) => h.filter((x) => !x.url.endsWith('/robots.txt')).map((x) => x.url);

  it('honest grant with a changed catalogUrl: the new URL, the bot UA and robots, although the pre-grant row is legacy', async () => {
    const f = withGrant({ config: { ...TCPUD_CFG, catalogUrl: NEW_URL } });
    const code = await rec1Main(['tcpud-rec1'], f.deps);
    expect(code, f.logs.join('\n')).toBe(0);
    expect(f.ua()).toBe(HONEST_UA);
    expect(f.httpLog[0]?.url).toBe('https://secure.rec1.com/robots.txt');
    const urls = content(f.httpLog);
    expect(urls[0]).toBe(NEW_URL);
    expect(urls.every((u) => u.startsWith(`${NEW_URL}`))).toBe(true);
    expect(urls.some((u) => u.includes('tcpud-old'))).toBe(false);
    expect((f.submit[0] as unknown[])[5]).toBe('rec1_catalog.3-h');
  });

  it('legacy grant (no readMode) over an honest pre-grant row: no bot UA, no robots request', async () => {
    const { readMode: _drop, ...legacyCfg } = TCPUD_CFG;
    void _drop;
    const f = withGrant({ config: legacyCfg }, TCPUD_CFG);
    await rec1Main(['tcpud-rec1'], f.deps);
    expect(f.ua()).toBeUndefined();
    expect(f.httpLog.some((h) => h.url.endsWith('/robots.txt'))).toBe(false);
    expect((f.submit[0] as unknown[])[5]).toBe('rec1_catalog.2-c5');
  });

  it('HTML-only grant: the catalog page is read, no getTabs request; stopped method_not_allowed, exit 1', async () => {
    const f = withGrant({ allowed_methods: ['html'] }, TCPUD_CFG);
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(1);
    const urls = content(f.httpLog);
    expect(urls).toEqual(['https://secure.rec1.com/CA/tcpud/catalog']);
    expect(urls.some((u) => u.includes('/getTabs/'))).toBe(false);
    expect(f.submit).toHaveLength(1);
    expect((f.submit[0] as unknown[])[2]).toBe('parse_error');
    expect(((f.submit[0] as unknown[])[4] as { error_code?: string }).error_code).toBe('method_not_allowed');
  });

  it('API-only grant: not even the catalog page (an html GET) is requested', async () => {
    const f = withGrant({ allowed_methods: ['api'] }, TCPUD_CFG);
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(1);
    expect(content(f.httpLog)).toEqual([]);
  });

  it('the grant tabs decide the youth tabs (a grant tab missing from getTabs -> layout_changed)', async () => {
    const f = withGrant({ config: { ...TCPUD_CFG, tabs: ['nosuchtab'] } }, TCPUD_CFG);
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(1);
    expect(((f.submit[0] as unknown[])[4] as { error_code?: string }).error_code).toBe('layout_changed');
  });

  it('the grant page_cap is the budget, not the pre-grant row (cap 2 -> stopped before the groups)', async () => {
    const f = withGrant({ page_cap: 2 }, TCPUD_CFG);
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(1);
    expect(content(f.httpLog).length).toBeLessThanOrEqual(2);
  });

  it('a grant with no allowed_hosts is not widened to secure.rec1.com: nothing is fetched', async () => {
    const f = withGrant({ allowed_hosts: [], config: { ...TCPUD_CFG } }, TCPUD_CFG);
    await rec1Main(['tcpud-rec1'], f.deps);
    expect(content(f.httpLog)).toEqual([]);
  });

  it('a grant with no allowed_methods is not widened: nothing is fetched', async () => {
    const f = withGrant({ allowed_methods: [] }, TCPUD_CFG);
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(1);
    expect(content(f.httpLog)).toEqual([]);
  });
});

// Amendment R3 item 6 (rereview finding 4): a failed live read keeps its raw answers + a manifest (mode 700, outside the repo, under
// deps.rawRoot = ~/.truckeevibes by default) so `--from <dir>` can replay them; success and blocks keep nothing.
describe('R3-6 failed live reads keep raw answers for --from', () => {
  const roots: string[] = [];
  afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
  const mkRoot = () => { const r = mkdtempSync(join(tmpdir(), 'tv-r3-6-')); roots.push(r); return r; };
  const keptDirs = (root: string) => {
    const base = join(root, 'tcpud-rec1');
    return existsSync(base) ? readdirSync(base).map((d) => join(base, d)) : [];
  };
  const withBodies = (bodies: Record<string, string>, rawRoot: string, grant: Record<string, unknown> = {}) => {
    const f = tcpudDeps();
    const inner = f.deps.curlHttp(true);
    f.deps.curlHttp = () => async (req) => {
      const k = Object.keys(bodies).find((p) => req.url.endsWith(p));
      if (k !== undefined) { f.httpLog.push({ url: req.url }); return { status: 200, body: bodies[k], complete: true, exit: 0, truncated: false }; }
      return inner(req);
    };
    f.deps.manualGrant = (async () => ({ grant: 'tok-tcpud', source: { ...TCPUD_GRANT, ...grant } })) as Rec1ReadDeps['manualGrant'];
    (f.deps as Rec1ReadDeps).rawRoot = rawRoot;
    return f;
  };

  it('layout_changed (a bad group answer): raw + manifest kept mode 700/600; after the mapper fix --from replays it offline', async () => {
    const root = mkRoot();
    const f = withBodies({ '/9102': '{"weird":1}' }, root);
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(1);
    const dirs = keptDirs(root);
    expect(dirs).toHaveLength(1);
    const dir = dirs[0];
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const names = readdirSync(dir).sort();
    expect(names).toEqual(['group-20788-9101-p1.json', 'group-20788-9102-p1.json', 'manifest.json', 'tab-20788.json', 'tabs.json']);
    for (const n of names) expect(statSync(join(dir, n)).mode & 0o777).toBe(0o600);
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { outcome?: string; slug?: string };
    expect(manifest.outcome).toBe('layout_changed');
    expect(manifest.slug).toBe('tcpud-rec1');
    expect(f.logs.some((l) => l.includes(`raw kept for the mapper fix: ${dir}`))).toBe(true);
    expect(dir.startsWith(process.cwd())).toBe(false);

    // the saved answer, as is, replays to the same failure; with a good answer in its place the replay maps (no grant, no network)
    const grant = vi.fn();
    const r1 = fakeDeps({ manualGrant: grant as unknown as Rec1ReadDeps['manualGrant'] });
    expect(await rec1Main(['tcpud-rec1', '--from', dir], r1.deps)).toBe(1);
    writeFileSync(join(dir, 'group-20788-9102-p1.json'), fixture('rec1/tcpud-group-g2.json'));
    const r2 = fakeDeps({ manualGrant: grant as unknown as Rec1ReadDeps['manualGrant'] });
    expect(await rec1Main(['tcpud-rec1', '--from', dir], r2.deps)).toBe(0);
    expect(r2.logs.some((l) => /replay status=ok/.test(l))).toBe(true);
    expect(r2.logs.some((l) => /sessions=3 /.test(l))).toBe(true);
    expect(grant).not.toHaveBeenCalled();
    expect(r1.httpLog.length + r2.httpLog.length).toBe(0);
  });

  it('a stop thrown mid-read (HonestStop: method_not_allowed) keeps what it got + a manifest', async () => {
    const root = mkRoot();
    const f = withBodies({}, root, { allowed_methods: ['html'] });
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(1);
    const dirs = keptDirs(root);
    expect(dirs).toHaveLength(1);
    const m = JSON.parse(readFileSync(join(dirs[0], 'manifest.json'), 'utf8')) as { outcome?: string };
    expect(m.outcome).toBe('method_not_allowed');
  });

  it('an incomplete read (page_cap) keeps the answers it got', async () => {
    const root = mkRoot();
    const f = withBodies({}, root, { page_cap: 3 });
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(1);
    const dirs = keptDirs(root);
    expect(dirs).toHaveLength(1);
    expect(readdirSync(dirs[0])).toContain('tabs.json');
  });

  it('a successful read keeps nothing', async () => {
    const root = mkRoot();
    const f = withBodies({}, root);
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(0);
    expect(keptDirs(root)).toEqual([]);
  });

  it('a block keeps nothing', async () => {
    const root = mkRoot();
    const f = withBodies({}, root);
    f.deps.curlHttp = () => async () => ({ status: 403, body: 'denied', complete: true, exit: 0, truncated: false });
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(2);
    expect(keptDirs(root)).toEqual([]);
  });

  it('a raw root inside the repo is refused (nothing written there)', async () => {
    const inside = join(process.cwd(), '.build', 'r3-6-should-not-exist');
    const f = withBodies({ '/9102': '{"weird":1}' }, inside);
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(1);
    expect(existsSync(inside)).toBe(false);
    expect(f.logs.some((l) => /raw not kept/.test(l))).toBe(true);
  });
});

describe('R3-6 the manual-read bridge carries the raw folder', () => {
  it('toRec1ReadDeps passes rawRoot through (manual-read REAL sets ~/.truckeevibes)', async () => {
    const { toRec1ReadDeps } = await import('./rec1Deps');
    const { RAW_ROOT } = await import('./rec1-read');
    const d = toRec1ReadDeps({ rawRoot: '/somewhere/private' } as unknown as Parameters<typeof toRec1ReadDeps>[0]);
    expect(d.rawRoot).toBe('/somewhere/private');
    expect(RAW_ROOT.startsWith(process.cwd())).toBe(false);
    expect(RAW_ROOT.endsWith('/.truckeevibes')).toBe(true);
  });
});

// Amendment R3 item 7 (rereview finding 9): the HonestStop and HonestBlock paths print the count summary before returning.
describe('AC-B4-25 TDRPD request plan unchanged with adultLocations', () => {
  const venue = { match: 'community arts center', name: 'Truckee Community Arts Center', address: '10046 Church St, Truckee, CA 96161', lat: 39.328984576966, lng: -120.183398415446 };
  const TDRPD_ROUTES: Array<[RegExp, string]> = [
    [/\/robots\.txt$/, ''], [/\/catalog$/, 'rec1/catalog.html'], [/\/getTabs\//, 'rec1/tabs.json'],
    [/\/getItems\/.*\/1001$/, 'rec1/items-1001.json'], [/\/getItems\/.*\/1002$/, 'rec1/items-1002.json'],
    [/\/getItems\/.*\/1004$/, '{"hasMoreResults":false,"items":[]}'], [/\/getItems\/.*\/1005$/, '{"hasMoreResults":false,"items":[]}'],
  ];
  function tdrpdHarness(config: Record<string, unknown>, opts: { failOnce?: boolean } = {}) {
    const curls: string[][] = [];
    const source = { slug: 'tdrpd-rec1', family: 'rec1_catalog', page_cap: 80, allowed_hosts: ['secure.rec1.com'], allowed_methods: ['html', 'api'], config };
    const f = fakeDeps({
      sql: async () => [{ config, page_cap: 80, family: 'rec1_catalog', ok: true }],
      manualGrant: (async () => ({ grant: 'g-tdrpd', source })) as Rec1ReadDeps['manualGrant'],
    });
    let failedOnce = false;
    f.deps.curlHttp = (jar, _log, maxTime, ua) => {
      return async (req) => {
        // the real argument builder (manualDb.curlArgs), with placeholder output/jar paths
        curls.push(curlArgs(req as never, 'OUT', jar ? 'JAR' : undefined, maxTime, ua));
        f.httpLog.push({ url: req.url, ua });
        // one transport timeout (curl exit 28, no status) on the first 1002 fetch: the reader must retry it once
        if (opts.failOnce && !failedOnce && /\/getItems\/.*\/1002$/.test(req.url)) { failedOnce = true; return { status: 0, body: '', complete: false, exit: 28, truncated: false }; }
        const hit = TDRPD_ROUTES.find(([re]) => re.test(req.url));
        if (!hit) return { status: 404, body: '', complete: true, exit: 0, truncated: false };
        if (hit[1] === '') return { status: 404, body: '', complete: true, exit: 0, truncated: false };
        return { status: 200, body: hit[1].startsWith('{') ? hit[1] : fixture(hit[1]), complete: true, exit: 0, truncated: false };
      };
    };
    return { ...f, curls };
  }
  async function runTdrpd(config: Record<string, unknown>, opts: { failOnce?: boolean } = {}) {
    const h = tdrpdHarness(config, opts);
    const code = await tdrpdMain([], h.deps);
    return {
      code,
      logs: h.logs,
      urls: h.httpLog.filter((e) => !e.url.endsWith('/robots.txt')).map((e) => e.url.replace(/^.*\/catalog/, 'catalog').replace(/\/[0-9a-f]{32}/, '/KEY')),
      curls: h.curls,
    };
  }
  it('adultLocations records the same request list, order, curl args, budget 80 as the legacy config', async () => {
    const legacy = { catalogUrl: 'https://secure.rec1.com/CA/tdrpd/catalog', tz: 'America/Los_Angeles', town: 'Truckee', venues: [] as unknown[] };
    const withAdult = { ...legacy, adultLocations: ['community arts center'], venues: [venue] };
    const a = await runTdrpd(legacy);
    const b = await runTdrpd(withAdult);
    expect(a.code, a.logs.join('\n')).toBe(0);
    expect(b.code, b.logs.join('\n')).toBe(0);
    expect(a.urls).toEqual(b.urls);
    expect(a.urls).toEqual([
      'catalog', 'catalog/getTabs/KEY', 'catalog/getItems/KEY/1001', 'catalog/getItems/KEY/1002',
      'catalog/getItems/KEY/1004', 'catalog/getItems/KEY/1005',
    ]);
    expect(a.urls.length).toBeLessThanOrEqual(80);
    expect(a.curls).toEqual(b.curls);
    expect(a.curls.every((c) => !c.includes('-A'))).toBe(true);
    expect(a.curls.every((c) => c[0] === '-q')).toBe(true);
    expect(a.curls.some((c) => c.some((x) => x.startsWith('--data-urlencode')) || c.includes('--data-urlencode'))).toBe(true);
    expect(a.curls.every((c) => c[c.indexOf('--max-time') + 1] === '60')).toBe(true);
  });
  it('with adultLocations a transport timeout on a group fetch is retried exactly once, same as legacy (main path)', async () => {
    const legacy = { catalogUrl: 'https://secure.rec1.com/CA/tdrpd/catalog', tz: 'America/Los_Angeles', town: 'Truckee', venues: [] as unknown[] };
    const withAdult = { ...legacy, adultLocations: ['community arts center'], venues: [venue] };
    const a = await runTdrpd(legacy, { failOnce: true });
    const b = await runTdrpd(withAdult, { failOnce: true });
    expect(a.code, a.logs.join('\n')).toBe(0);
    expect(b.code, b.logs.join('\n')).toBe(0);
    expect(b.urls.filter((u) => u.endsWith('/1002'))).toHaveLength(2);
    expect(b.urls).toEqual(a.urls);
    expect(b.curls).toEqual(a.curls);
  });
  it('a transport failure on a group fetch is retried once (runRead, same path rec1-read main uses)', async () => {
    const REC1_CFG: Rec1Config = {
      catalogUrl: 'https://secure.rec1.com/CA/tdrpd/catalog', tz: 'America/Los_Angeles', town: 'Truckee',
      venues: [{ match: 'pool', name: 'Truckee Community Pool', address: '10939 Truckee Way, Truckee, CA 96161', lat: 39.3384825, lng: -120.1719775 }],
    };
    type Call = { method: string; url: string; at: number; form?: string };
    let t = 0;
    const calls: Call[] = [];
    const deferredTab = {
      errors: [], items: [], groups: [], hasMoreResults: false,
      sections: [{ id: '1', name: 'Youth', order: 0, groups: [
        { id: '301', name: 'Swim', type: 'activity', deferredLoading: true, itemCount: '12', items: [] },
        { id: '302', name: 'Art', type: 'activity', deferredLoading: true, itemCount: '2', items: [] },
      ] }],
    };
    const clay = [{ id: '200', text: 'Kids Clay Studio', features: [{ name: 'dates', value: '11/12/2026 - 12/10/2026' }, { name: 'times', value: '4:00 PM - 5:00 PM' }, { name: 'ageGender', value: '6y - 11y' }, { name: 'location', value: 'Steve Randall Community Recreation Center' }, { name: 'spots', value: '4' }] }];
    const route = (c: Call) => {
      if (c.url.endsWith('/catalog')) return { status: 200, body: fixture('rec1/catalog.html') };
      if (c.url.includes('/getTabs/')) return { status: 200, body: fixture('rec1/tabs.json') };
      if (c.url.includes('/getItems/')) return { status: 200, body: JSON.stringify(c.url.endsWith('/1001') ? deferredTab : { hasMoreResults: false, items: [] }) };
      if (c.url.endsWith('/1001/301')) return { status: 200, body: JSON.stringify({ items: clay, itemCount: '1' }) };
      if (c.url.endsWith('/1001/302')) return { status: 200, body: JSON.stringify({ items: clay, itemCount: '1' }) };
      return { status: 404, body: '' };
    };
    let n = 0;
    const deps = {
      now: () => t,
      sleep: async (ms: number) => { t += ms; },
      http: async (req: { method: 'GET' | 'POST'; url: string; form?: Record<string, string> }) => {
        const c = { method: req.method, url: req.url, at: t, form: req.form ? new URLSearchParams(req.form).toString() : undefined };
        calls.push(c);
        if (c.url.endsWith('/1001/302') && n++ === 0) return { status: 0, body: '' };
        return route(c);
      },
    };
    const r = await runRead(REC1_CFG, deps);
    expect(r.status).toBe('ok');
    const two = calls.filter((c) => c.url.endsWith('/1001/302'));
    expect(two).toHaveLength(2);
    expect(two[1].at - two[0].at).toBeGreaterThanOrEqual(30_000);
    expect(two[0].method).toBe('POST');
  });
});

describe('R3-7 stop and block receipts carry the counts', () => {
  const PFX = 'rec1-read tcpud-rec1: ';
  it('HonestStop (html-only grant): read status=<code> requests= robots= line and the batch line, then exit 1', async () => {
    const f = tcpudDeps();
    f.deps.manualGrant = (async () => ({ grant: 'tok-tcpud', source: { ...TCPUD_GRANT, allowed_methods: ['html'] } })) as Rec1ReadDeps['manualGrant'];
    f.deps.submit = (async () => ({ status: 'parse_error', new: 0, changed: 0, gone: 0, invalid: 0 })) as unknown as Rec1ReadDeps['submit'];
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(1);
    expect(f.logs).toContain(`${PFX}read status=method_not_allowed requests=1 robots=1 http=- notes={}`);
    expect(f.logs).toContain(`${PFX}stopped: method_not_allowed; a zero-item non-ok run was recorded`);
    expect(f.logs).toContain(`${PFX}batch status=parse_error new=0 changed=0 gone=0 invalid=0`);
  });
  it('HonestBlock (403 on the catalog page): the counts line comes before the refusal and the database write, exit 2', async () => {
    const f = tcpudDeps();
    const order: string[] = [];
    f.deps.curlHttp = () => async (req) => (req.url.endsWith('/robots.txt')
      ? { status: 404, body: '', complete: true, exit: 0, truncated: false }
      : { status: 403, body: 'denied', complete: true, exit: 0, truncated: false });
    const log = f.deps.log;
    f.deps.log = (s) => { order.push(s.replace(PFX, '').split(' ')[0] + (s.includes('read status=') ? ':read' : '')); log(s); };
    f.deps.recordBlock = (async () => { order.push('recordBlock'); }) as Rec1ReadDeps['recordBlock'];
    expect(await rec1Main(['tcpud-rec1'], f.deps)).toBe(2);
    expect(f.logs).toContain(`${PFX}read status=site_block requests=1 robots=1 http=403 notes={}`);
    const i = order.findIndex((x) => x.endsWith(':read'));
    expect(i).toBeGreaterThan(-1);
    expect(i).toBeLessThan(order.indexOf('refused'));
    expect(order.indexOf('refused')).toBeLessThan(order.indexOf('recordBlock'));
  });
});
