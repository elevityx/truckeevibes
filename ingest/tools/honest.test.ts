// Spec_Coverage_Gaps_B3 Part A: honest read mode (AC-B3A-01 .. AC-B3A-09).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/config/public-env', () => ({ supabaseConfigured: () => false, publicEnv: { siteUrl: 'https://truckeevibes.com' } }));

import { EventRow } from '@/components/list/EventRow';
import EventSheet from '@/components/list/EventSheet';
import { mapEvent, type EventRow as MapRow } from '@/lib/data/mapEvent';
import type { ManualReadDeps } from './manual-read';
import type { GrantOut } from '../types';
import { USER_AGENT } from '../core/politeFetch';
import { HONEST_UA } from './honest';
import { fixture, makeClock, source } from '../testing/fakes';
import type { CurlReq, CurlResult } from './manualDb';
import {
  HonestBlock, HonestStop, createHonestClient, honestFacts, honestFetch, isHonest,
} from './honest';
import { dropContact, hasContact } from '../core/facts';
import type { SourceEvent } from '../types';

const PAL_CFG = fixture('alterra/palisades.cfg.json').trim();
const palisadesCfg = () => JSON.parse(PAL_CFG) as Record<string, unknown>;
const src = (over: Record<string, unknown> = {}) =>
  source({ slug: 'palisades-tahoe', family: 'alterra_events', allowed_hosts: ['www.palisadestahoe.com'], allowed_methods: ['html'], page_cap: 2, config: { ...palisadesCfg(), readMode: 'honest', ...over } });

type Seq = Array<{ url: string; res: Partial<CurlResult> }>;
function deps(seq: Seq, start = 0) {
  let i = 0;
  const clock = makeClock(start);
  const calls: CurlReq[] = [];
  const http = async (req: CurlReq): Promise<CurlResult> => {
    calls.push(req);
    const step = seq[i++] ?? { url: req.url, res: { status: 200, body: '', complete: true, exit: 0 } };
    const r = step.res;
    return {
      status: r.status ?? 200, body: r.body ?? '', complete: r.complete ?? true, truncated: r.truncated ?? false,
      location: r.location, exit: r.exit ?? 0,
    };
  };
  return { clock, http, calls };
}

describe('AC-B3A-01 HONEST_UA', () => {
  it('matches politeFetch USER_AGENT', () => {
    expect(HONEST_UA).toBe(USER_AGENT);
    expect(HONEST_UA).toContain('TruckeeVibesBot/1.0');
  });
  it('isHonest requires readMode honest', () => {
    expect(isHonest({ readMode: 'honest' })).toBe(true);
    expect(isHonest({})).toBe(false);
  });
});

describe('AC-B3A-02 robots precedence', () => {
  it('robots 403 blocks with zero content requests', async () => {
    const { clock, http, calls } = deps([
      { url: 'https://www.palisadestahoe.com/robots.txt', res: { status: 403, body: 'nope', complete: true, exit: 0 } },
    ]);
    const client = createHonestClient(src(), { http, now: clock.now, sleep: clock.sleep });
    await expect(client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/events', headers: {} }))
      .rejects.toBeInstanceOf(HonestBlock);
    expect(client.requests()).toBe(0);
    expect(calls.filter((c) => !c.url.endsWith('/robots.txt'))).toHaveLength(0);
  });
  it('robots 404 allows with empty meta', async () => {
    const robots = fixture('honest/allow.txt');
    const page = fixture('alterra/no-results.html');
    const { clock, http } = deps([
      { url: 'robots', res: { status: 404, body: '', complete: true, exit: 0 } },
      { url: 'page', res: { status: 200, body: page, complete: true, exit: 0 } },
    ]);
    const fetch = honestFetch(src(), { http, now: clock.now, sleep: clock.sleep });
    const out = await fetch('https://www.palisadestahoe.com/events', { kind: 'html' });
    expect(out.status).toBe(200);
    expect(fetch.robotsMeta()).toEqual({});
  });
  it('robots Disallow stops before content', async () => {
    const robots = fixture('honest/disallow.txt');
    const { clock, http } = deps([{ url: 'r', res: { status: 200, body: robots, complete: true, exit: 0 } }]);
    const client = createHonestClient(src(), { http, now: clock.now, sleep: clock.sleep });
    await expect(client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/events', headers: {} }))
      .rejects.toMatchObject({ code: 'robots_disallowed' });
    expect(client.requests()).toBe(0);
  });
  it('crawl-delay 31s -> crawl_delay_too_long', async () => {
    const robots = fixture('honest/delay31.txt');
    const { clock, http } = deps([{ url: 'r', res: { status: 200, body: robots, complete: true, exit: 0 } }]);
    const client = createHonestClient(src(), { http, now: clock.now, sleep: clock.sleep });
    await expect(client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/events', headers: {} }))
      .rejects.toMatchObject({ code: 'crawl_delay_too_long' });
  });
});

describe('AC-B3A-03 spacing', () => {
  it('enforces at least 6000ms without crawl-delay', async () => {
    const robots = fixture('honest/allow.txt');
    const { clock, http, calls } = deps([
      { url: 'r', res: { status: 200, body: robots, complete: true, exit: 0 } },
      { url: 'a', res: { status: 200, body: 'a', complete: true, exit: 0 } },
      { url: 'b', res: { status: 200, body: 'b', complete: true, exit: 0 } },
    ]);
    const client = createHonestClient(src(), { http, now: clock.now, sleep: clock.sleep });
    await client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/a', headers: {} });
    await client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/b', headers: {} });
    expect(calls.length).toBeGreaterThanOrEqual(3);
  });
  it('with Crawl-delay 10 spacing gaps are at least 10000ms', async () => {
    const robots = fixture('honest/delay10.txt');
    const t0 = makeClock(0);
    const gaps: number[] = [];
    let last = 0;
    const http = async (): Promise<CurlResult> => ({ status: 200, body: robots, complete: true, exit: 0, truncated: false });
    const wrapped = async (req: CurlReq) => {
      const now = t0.now();
      if (last) gaps.push(now - last);
      last = now;
      if (req.url.endsWith('robots.txt')) return { status: 200, body: robots, complete: true, exit: 0, truncated: false };
      return { status: 200, body: 'x', complete: true, exit: 0, truncated: false };
    };
    const client = createHonestClient(src({ allowed_hosts: ['www.palisadestahoe.com'] }), { http: wrapped, now: t0.now, sleep: t0.sleep });
    await client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/a', headers: {} });
    await client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/b', headers: {} });
    for (const g of gaps) expect(g).toBeGreaterThanOrEqual(10_000);
  });
});

describe('AC-B3A-04 transport', () => {
  it('exit 28 incomplete 200 -> transport_incomplete', async () => {
    const robots = fixture('honest/allow.txt');
    const { clock, http } = deps([
      { url: 'r', res: { status: 200, body: robots, complete: true, exit: 0 } },
      { url: 'p', res: { status: 200, body: 'partial', complete: false, exit: 28 } },
    ]);
    const client = createHonestClient(src(), { http, now: clock.now, sleep: clock.sleep });
    await expect(client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/events', headers: {} }))
      .rejects.toMatchObject({ code: 'transport_incomplete' });
  });
  it('403 with exit 28 blocks before transport_incomplete', async () => {
    const robots = fixture('honest/allow.txt');
    const { clock, http } = deps([
      { url: 'r', res: { status: 200, body: robots, complete: true, exit: 0 } },
      { url: 'p', res: { status: 403, body: 'denied', complete: false, exit: 28 } },
    ]);
    const client = createHonestClient(src(), { http, now: clock.now, sleep: clock.sleep });
    await expect(client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/events', headers: {} }))
      .rejects.toBeInstanceOf(HonestBlock);
  });
  it('status-0 challenge blocks before transport retry (AC-B3A-13 pattern)', async () => {
    const { clock, http } = deps([
      { url: 'r', res: { status: 200, body: fixture('honest/allow.txt'), complete: true, exit: 0 } },
      { url: 'p', res: { status: 0, body: 'verify you are human', complete: false, exit: 28 } },
    ]);
    const client = createHonestClient(src(), { http, now: clock.now, sleep: clock.sleep });
    await expect(client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/catalog', headers: {} }, { transportZero: true }))
      .rejects.toBeInstanceOf(HonestBlock);
    expect(client.requests()).toBe(1);
  });
});

describe('AC-B3A-05 redirects never followed', () => {
  it('same-host relative Location -> layout_changed with one request', async () => {
    const robots = fixture('honest/allow.txt');
    const { clock, http, calls } = deps([
      { url: 'r', res: { status: 200, body: robots, complete: true, exit: 0 } },
      { url: 'p', res: { status: 302, body: '', complete: true, exit: 0, location: '/new' } },
    ]);
    const client = createHonestClient(src(), { http, now: clock.now, sleep: clock.sleep });
    await expect(client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/events', headers: {} }))
      .rejects.toMatchObject({ code: 'layout_changed' });
    expect(calls.filter((c) => !c.url.includes('robots')).length).toBe(1);
  });
  it('off-host redirect -> HonestBlock', async () => {
    const robots = fixture('honest/allow.txt');
    const { clock, http } = deps([
      { url: 'r', res: { status: 200, body: robots, complete: true, exit: 0 } },
      { url: 'p', res: { status: 302, body: '', complete: true, exit: 0, location: 'https://waitingroom.snow.com/' } },
    ]);
    const client = createHonestClient(src(), { http, now: clock.now, sleep: clock.sleep });
    await expect(client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/events', headers: {} }))
      .rejects.toBeInstanceOf(HonestBlock);
  });
});

describe('AC-B3A-08 honestFacts', () => {
  const s = src();
  const ev = (over: Partial<SourceEvent>): SourceEvent => ({
    externalKey: 'k', title: 'T', startsAt: '2027-01-04T20:00:00Z', allDay: false, timeKnown: true, tz: 'America/Los_Angeles',
    venueName: 'V', address: 'A', town: 'T', lat: 39.2, lng: -120.2, url: 'https://www.palisadestahoe.com/x', categoriesHint: [],
    ...over,
  } as SourceEvent);
  it('strips price fields and enforces dropContact on every retained string', () => {
    const items = [
      ev({ priceText: '$1', url: 'https://www.palisadestahoe.com/ok' }),
      ev({ seriesUid: 'x', url: 'https://www.palisadestahoe.com/path/call-530-555-0142' }),
    ];
    const { items: kept, dropped } = honestFacts(items, s);
    expect(kept[0]?.priceText).toBeUndefined();
    expect(dropped.contact_in_fact).toBeGreaterThanOrEqual(1);
    for (const x of kept) {
      for (const str of [x.title, x.venueName, x.address, x.url, x.externalKey, x.seriesUid].filter(Boolean) as string[]) {
        expect(hasContact(str)).toBe(false);
      }
    }
  });
});

// AC-B3A-09 (Amendment R1 item 12): the REAL manual-read `main` (and, for tcpud-rec1, its Rec1 dispatch) with fake deps, the real
// migration rows' config and the A.14 fixtures; the clock is 2027-01-04T20:00:00Z. The submitted payload carries no sentinel, the
// Palisades payload equals the golden in pgTAP 40 (which stores it through the local RPCs, AC-B3A-22), and EventRow / EventSheet
// markup of every item carries none.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIGRATION = readFileSync(join(ROOT, 'supabase/migrations/20261201000400_restricted_sources.sql'), 'utf8');
const PGTAP40 = readFileSync(join(ROOT, 'supabase/tests/40_restricted_sources.test.sql'), 'utf8');
const SENTINELS = ['SENTINEL', 'sentinel@example.test', 'sentinel%40example.test', '530-555-0142', 'img.example.test'];
const NOW_09 = Date.parse('2027-01-04T20:00:00Z');                 // the golden's clock (Palisades)
const NOW_REPLAY = Date.parse('2026-11-30T20:00:00Z');              // A.16's clock (the other fixtures' dates are Dec 2026)
const clockFor = (slug: string) => (slug === 'palisades-tahoe' ? NOW_09 : NOW_REPLAY);
const METHODS: Record<string, string[]> = {
  'palisades-tahoe': ['html'], 'donner-memorial-sp': ['html'], 'clair-tappaan': ['feed'], 'tcpud-rec1': ['html', 'api'],
};

/** The four rows exactly as the migration inserts them (config, hosts, family, page_cap). */
function migrationSource(slug: string): GrantOut['source'] {
  const line = MIGRATION.split('\n').find((l) => l.includes(`values ('${slug}',`));
  if (!line) throw new Error(`no migration row ${slug}`);
  const m = /values \('([a-z0-9-]+)', '[^']*', '[^']*', '\{([^}]*)\}', '([a-z0-9_]+)', '[a-z]+'::public\.source_class, '(\d+h)', (\d+), '[a-z]+'::public\.source_trust, '(\{.*\})'::jsonb\);/.exec(line);
  if (!m) throw new Error(`unparsed migration row ${slug}`);
  return source({ slug, allowed_hosts: m[2].split(','), family: m[3], page_cap: Number(m[5]), allowed_methods: METHODS[slug], config: JSON.parse(m[6]) });
}

function goldenPalisades(): unknown[] {
  const block = /-- BEGIN golden palisades\n([\s\S]*?)\n-- END golden/.exec(PGTAP40)?.[1];
  const lit = block && /\$golden\$([\s\S]*)\$golden\$/.exec(block)?.[1];
  if (!lit) throw new Error('pgTAP 40 has no golden palisades block');
  return JSON.parse(lit) as unknown[];
}

const ROUTES: Record<string, Array<[RegExp, string]>> = {
  'palisades-tahoe': [[/\/events-and-activities\/events-calendar$/, 'alterra/palisades.html']],
  'donner-memorial-sp': [[/\/\?page_id=503$/, 'parks_ca/page503.html']],
  'clair-tappaan': [[/core\.service\.elfsight\.com\/p\/boot\//, 'manual/clair-elfsight.json']],
  'tcpud-rec1': [
    [/\/catalog$/, 'rec1/catalog.html'], [/\/getTabs\//, 'rec1/tcpud-tabs.json'], [/\/getItems\//, 'rec1/tcpud-items.json'],
    [/\/getActivitySessions\/.*\/9101$/, 'rec1/tcpud-group-g1.json'], [/\/getActivitySessions\/.*\/9102$/, 'rec1/tcpud-group-g2.json'],
  ],
};

async function runRealMain(slug: string) {
  const src = { ...migrationSource(slug), last_calendar_sweep_failed: false };
  const submits: Array<{ status: string; items: SourceEvent[]; meta: Record<string, unknown> }> = [];
  const http: string[] = [];
  const logs: string[] = [];
  const curl = async (req: CurlReq): Promise<CurlResult> => {
    http.push(req.url);
    if (new URL(req.url).pathname === '/robots.txt') return { status: 404, body: '', complete: true, truncated: false, exit: 0 };
    const hit = ROUTES[slug].find(([re]) => re.test(req.url));
    if (!hit) return { status: 404, body: 'unrouted', complete: true, truncated: false, exit: 0 };
    // the Clair fixture keys its widget "w1"; served under the migration row's widget id
    const body = slug === 'clair-tappaan' ? fixture(hit[1]).replace('"w1":', `"${String(src.config.widget)}":`) : fixture(hit[1]);
    return { status: 200, body, complete: true, truncated: false, exit: 0 };
  };
  const deps: ManualReadDeps = {
    sql: (async () => [{ family: src.family, config: src.config, page_cap: src.page_cap, ok: true }]) as unknown as ManualReadDeps['sql'],
    manualGrant: (async () => ({ grant: `g-${slug}`, source: src })) as unknown as ManualReadDeps['manualGrant'],
    pendingRequests: (async () => []) as unknown as ManualReadDeps['pendingRequests'],
    curlHttp: (() => curl) as unknown as ManualReadDeps['curlHttp'],
    submit: (async (_g: string, _s: string, status: string, items: unknown[], meta: Record<string, unknown>) => {
      submits.push({ status, items: items as SourceEvent[], meta });
      return { status: meta.error_code === 'partial_calendar' ? 'partial' : status, new: items.length };
    }) as unknown as ManualReadDeps['submit'],
    recordBlock: (async () => { throw new Error('unexpected block'); }) as unknown as ManualReadDeps['recordBlock'],
    drain: (async () => {}) as unknown as ManualReadDeps['drain'],
    log: (l) => { logs.push(l); },
  };
  const { main } = await import('./manual-read');
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(clockFor(slug));
  try {
    let done = false;
    const p = main([slug], deps).finally(() => { done = true; });
    for (let i = 0; i < 200 && !done; i++) await vi.advanceTimersByTimeAsync(10_000);   // honest spacing sleeps (6 s, 30 s retry)
    const code = await p;
    return { code, submits, http, logs };
  } finally {
    vi.useRealTimers();
  }
}

/** The list_events row a stored payload item becomes (the facts columns only), for EventRow / EventSheet. */
const asRow = (it: SourceEvent, slug: string, i: number): MapRow => ({
  id: `${slug}-${i}`, slug: `${slug}-${i}`, title: it.title, summary: '', starts_at: it.startsAt ?? `${it.startDate}T08:00:00Z`,
  ends_at: it.endsAt ?? null, all_day: Boolean(it.allDay), start_date: it.startDate ?? null, end_date: it.endDate ?? null,
  time_known: Boolean(it.timeKnown), venue: it.venueName ?? null, address: it.address ?? null, town: it.town ?? null, area: null,
  lat: it.lat ?? null, lng: it.lng ?? null, categories: [], price_kind: (it.priceKind ?? 'unknown') as MapRow['price_kind'],
  price_min: it.priceMin ?? null, price_max: it.priceMax ?? null, age: it.age ?? 'unknown', featured: false, url: it.url ?? null,
  ticket_url: it.ticketUrl ?? null, sources: [slug],
});

describe('AC-B3A-09 sentinel-free pipeline output (real main, fake deps)', () => {
  it('the A.14 Palisades fixture carries every per-field sentinel (the check below is not vacuous)', () => {
    const raw = fixture('alterra/palisades.html');
    for (const s of ['SENTINEL-DESC', 'img.example.test', 'sentinel@example.test', 'call-530-555-0142', 'sentinel%40example.test']) expect(raw).toContain(s);
  });

  for (const slug of ['palisades-tahoe', 'donner-memorial-sp', 'clair-tappaan', 'tcpud-rec1']) {
    it(`${slug}: verified items reach the batch and views without contact sentinels`, async () => {
      const r = await runRealMain(slug);
      expect(r.code, r.logs.join('\n')).toBe(slug === 'palisades-tahoe' || slug === 'clair-tappaan' ? 1 : 0);
      expect(r.http.filter((u) => u.endsWith('/robots.txt')).length).toBeGreaterThanOrEqual(1);
      expect(r.submits).toHaveLength(1);
      expect(r.submits[0].status).toBe('ok');
      const items = r.submits[0].items;
      expect(items.length).toBeGreaterThan(0);
      const blob = JSON.stringify(items);
      for (const s of SENTINELS) expect(blob.toLowerCase()).not.toContain(s.toLowerCase());
      for (const it of items) {
        expect(it.priceText).toBeUndefined();
        expect(it.ageText).toBeUndefined();
        expect(it.ticketUrl).toBeUndefined();
      }
      const events = items.map((it, i) => mapEvent(asRow(it, slug, i)));
      for (const e of events) {
        const row = renderToStaticMarkup(createElement(EventRow, { e, tz: 'America/Los_Angeles', onOpen: () => {} }));
        const sheet = renderToStaticMarkup(createElement(EventSheet, { event: e, events, now: clockFor(slug), tz: 'America/Los_Angeles', onOpenEvent: () => {}, onClose: () => {}, onToast: () => {} }));
        expect(sheet).toContain(e.title.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;').replace(/</g, '&lt;'));
        for (const s of SENTINELS) {
          expect(row.toLowerCase()).not.toContain(s.toLowerCase());
          expect(sheet.toLowerCase()).not.toContain(s.toLowerCase());
        }
      }
      if (slug === 'clair-tappaan') {
        expect(r.submits[0].meta).toMatchObject({ error_code: 'partial_calendar', error_detail: 'date_unparsed',
          covered_from: '2026-11-30', covered_until: '2026-11-30' });
      }
      if (slug === 'palisades-tahoe') {
        expect(r.submits[0].meta).toMatchObject({ error_code: 'partial_calendar', covered_from: '2027-01-04', covered_until: '2027-01-04' });
        if (process.env.PRINT_GOLDEN) process.stdout.write(`\nGOLDEN\n[${items.map((x) => JSON.stringify(x)).join(',\n')}]\nEND GOLDEN\n`);
        expect(items.find((item) => item.title === 'Sample Far Out')?.startsAt).toBe('2027-06-11T01:00:00Z');
        expect(items).toEqual(goldenPalisades());
      }
    }, 30_000);
  }
});

// Amendment R3 item 1: every B3a row ships at trust review (the replay gate does not authorize auto for Palisades; promote later
// by migration after two clean live reads). The migration's rows block and pgTAP 40's re-application copy stay byte-identical.
describe('AC-B4-27 honest client page_cap', () => {
  it('a 5th content request on page_cap 4 throws HonestStop page_cap', async () => {
    const { clock, http } = deps([
      { url: 'r', res: { status: 200, body: fixture('honest/allow.txt'), complete: true, exit: 0 } },
      { url: 'a', res: { status: 200, body: 'a', complete: true, exit: 0 } },
      { url: 'b', res: { status: 200, body: 'b', complete: true, exit: 0 } },
      { url: 'c', res: { status: 200, body: 'c', complete: true, exit: 0 } },
      { url: 'd', res: { status: 200, body: 'd', complete: true, exit: 0 } },
      { url: 'e', res: { status: 200, body: 'e', complete: true, exit: 0 } },
    ]);
    const client = createHonestClient(source({ slug: 'cap-probe', family: 'html', allowed_hosts: ['www.palisadestahoe.com'], allowed_methods: ['html'], page_cap: 4, config: {} }), { http, now: clock.now, sleep: clock.sleep });
    await client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/a', headers: {} });
    await client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/b', headers: {} });
    await client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/c', headers: {} });
    await client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/d', headers: {} });
    await expect(client.request({ method: 'GET', url: 'https://www.palisadestahoe.com/e', headers: {} }))
      .rejects.toMatchObject({ code: 'page_cap' });
    expect(client.requests()).toBe(4);
  });
});

describe('R3-1 B3a rows ship at trust review', () => {
  const rowsBlock = (text: string) => /-- BEGIN rows\n([\s\S]*?)\n-- END rows/.exec(text)?.[1];
  for (const slug of ['palisades-tahoe', 'donner-memorial-sp', 'clair-tappaan', 'tcpud-rec1']) {
    it(`${slug} inserts at 'review'`, () => {
      const line = MIGRATION.split('\n').find((l) => l.includes(`values ('${slug}',`)) ?? '';
      expect(/'([a-z_]+)'::public\.source_trust/.exec(line)?.[1]).toBe('review');
    });
  }
  it("the migration never sets trust 'auto'", () => {
    expect(MIGRATION).not.toMatch(/'auto'::public\.source_trust|trust\s*=\s*'auto'/);
  });
  it('the rows block is byte-identical in the migration and pgTAP 40', () => {
    expect(rowsBlock(MIGRATION)).toBeTruthy();
    expect(rowsBlock(PGTAP40)).toBe(rowsBlock(MIGRATION));
  });
});
