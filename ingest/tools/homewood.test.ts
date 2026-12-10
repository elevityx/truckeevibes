// Spec_Coverage_Gaps_B3 Amendment H (#88): Homewood Mountain Resort read in honest mode through the real manual-read main
// (fake deps), its migration row parsed from 20261201000700_homewood.sql, and the region-edge migration text (AC-H-10 .. AC-H-15).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManualReadDeps } from './manual-read';
import type { CurlReq, CurlResult } from './manualDb';
import type { GrantOut, SourceEvent } from '../types';
import { HONEST_UA } from './honest';
import { fixture, source } from '../testing/fakes';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIG_DIR = join(ROOT, 'supabase/migrations');
const NAME = '20261201000700_homewood.sql';
const read = (p: string) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
const MIGRATION = read(join(MIG_DIR, NAME));
const PGTAP43 = read(join(ROOT, 'supabase/tests/43_homewood.test.sql'));
const NOW = Date.parse('2026-11-30T20:00:00Z');
const ROBOTS = 'User-agent: *\nCrawl-delay: 10\nDisallow: /wp-admin/\n';
const SENTINELS = ['SENTINEL', 'sentinel@example.test', 'sentinel%40example.test', '530-555-0142', 'img.example.test', 'other.example.test'];
const PIN = { venueName: 'Homewood Mountain Resort', address: '5145 West Lake Blvd, Homewood, CA 96141', lat: 39.084097, lng: -120.159576, town: 'Homewood' };

/** The homewood row exactly as the migration inserts it (config, hosts, family, page_cap); methods from its terms call. */
function migrationSource(): GrantOut['source'] {
  const line = MIGRATION.split('\n').find((l) => l.includes("values ('homewood',"));
  if (!line) throw new Error('no migration row homewood');
  const m = /values \('homewood', '[^']*', '[^']*', '\{([^}]*)\}', '([a-z0-9_]+)', '[a-z]+'::public\.source_class, '(\d+h)', (\d+), '[a-z]+'::public\.source_trust, '(\{.*\})'::jsonb\);/.exec(line);
  if (!m) throw new Error('unparsed migration row homewood');
  const methods = /record_source_terms\('homewood', 'permitted', array\[([^\]]*)\]/.exec(MIGRATION)?.[1].match(/'([a-z]+)'/g)?.map((x) => x.slice(1, -1)) ?? [];
  return source({ slug: 'homewood', allowed_hosts: m[1].split(','), family: m[2], page_cap: Number(m[4]), allowed_methods: methods, config: JSON.parse(m[5]) });
}

type Route = (url: URL) => Partial<CurlResult>;
const ok = (body: string): Partial<CurlResult> => ({ status: 200, body });

async function runMain(route: Route) {
  const src = migrationSource();
  const http: Array<{ url: string; at: number }> = [];
  const events: string[] = [];
  const submits: Array<{ status: string; items: SourceEvent[]; extra: Record<string, unknown>; version: string }> = [];
  const uas: Array<string | undefined> = [];
  const curl = async (req: CurlReq): Promise<CurlResult> => {
    http.push({ url: req.url, at: Date.now() });
    const r = route(new URL(req.url));
    return { status: r.status ?? 200, body: r.body ?? '', complete: r.complete ?? true, truncated: r.truncated ?? false, location: r.location, exit: r.exit ?? 0 };
  };
  const deps: ManualReadDeps = {
    sql: (async () => [{ family: src.family }]) as unknown as ManualReadDeps['sql'],
    manualGrant: (async () => ({ grant: 'g-homewood', source: src })) as unknown as ManualReadDeps['manualGrant'],
    pendingRequests: (async () => []) as unknown as ManualReadDeps['pendingRequests'],
    curlHttp: ((_d: string, _j: boolean, _l: unknown, _t: number, ua?: string) => { uas.push(ua); return curl; }) as unknown as ManualReadDeps['curlHttp'],
    submit: (async (_g: string, _s: string, status: string, items: unknown[], extra: Record<string, unknown>, version: string) => {
      events.push('submit');
      submits.push({ status, items: items as SourceEvent[], extra, version });
      return { status, new: items.length };
    }) as unknown as ManualReadDeps['submit'],
    recordBlock: (async () => { events.push('recordBlock'); }) as unknown as ManualReadDeps['recordBlock'],
    drain: (async () => {}) as unknown as ManualReadDeps['drain'],
    log: (l) => { events.push(`log:${l}`); },
  };
  const { main } = await import('./manual-read');
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  try {
    let done = false;
    const p = main(['homewood'], deps).finally(() => { done = true; });
    for (let i = 0; i < 200 && !done; i++) await vi.advanceTimersByTimeAsync(1_000);
    const code = await p;
    return { code, http, events, submits, uas, logs: events.filter((e) => e.startsWith('log:')).map((e) => e.slice(4)) };
  } finally {
    vi.useRealTimers();
  }
}

const isRobots = (u: URL) => u.pathname === '/robots.txt';
const isApi = (u: URL) => u.pathname === '/wp-json/tribe/events/v1/events';
const page = (events: unknown[], next?: string) => JSON.stringify({ events, total: events.length, total_pages: 1, ...(next ? { next_rest_url: next } : {}) });
const tribeEvent = (id: number, title: string, day: string) => ({
  id, url: `https://skihomewood.com/event/e${id}/`, title, all_day: false, start_date: `${day} 10:00:00`, end_date: `${day} 11:00:00`,
  utc_start_date: `${day} 18:00:00`, utc_end_date: `${day} 19:00:00`, cost: '', categories: [], venue: [],
});

function goldenHomewood(): unknown[] {
  const block = /-- BEGIN golden homewood\n([\s\S]*?)\n-- END golden/.exec(PGTAP43)?.[1];
  const lit = block && /\$golden\$([\s\S]*)\$golden\$/.exec(block)?.[1];
  if (!lit) throw new Error('pgTAP 43 has no golden homewood block');
  return JSON.parse(lit) as unknown[];
}

afterEach(() => { vi.useRealTimers(); });

describe('AC-H-10/11 Homewood honest read (real main, fake deps, migration row)', () => {
  it('the migration row is a tribe honest row with api only, page_cap 2, one own host and the Homewood pin', () => {
    const s = migrationSource();
    expect(s.family).toBe('tribe');
    expect(s.allowed_hosts).toEqual(['skihomewood.com']);
    expect(s.allowed_methods).toEqual(['api']);
    expect(s.page_cap).toBe(2);
    expect(s.config).toEqual({
      base: 'https://skihomewood.com', readMode: 'honest', tz: 'America/Los_Angeles', town: 'Homewood',
      venue: { name: PIN.venueName, address: PIN.address, lat: PIN.lat, lng: PIN.lng },
    });
  });

  it('the fixture carries every sentinel (the payload check below is not vacuous)', () => {
    const raw = fixture('tribe/homewood.json');
    for (const s of SENTINELS) expect(raw).toContain(s);
  });

  it('robots first, one content request >= 10 s later, honest UA; exactly the two clean items at the Homewood pin', async () => {
    const r = await runMain((u) => (isRobots(u) ? ok(ROBOTS) : isApi(u) ? ok(fixture('tribe/homewood.json')) : { status: 404, body: 'unrouted' }));
    expect(r.code, r.logs.join('\n')).toBe(1);
    expect(r.uas).toEqual([HONEST_UA]);
    expect(r.http.map((h) => new URL(h.url).hostname + new URL(h.url).pathname)).toEqual(['skihomewood.com/robots.txt', 'skihomewood.com/wp-json/tribe/events/v1/events']);
    const q = new URL(r.http[1].url).searchParams;
    expect([q.get('start_date'), q.get('page'), q.get('per_page')]).toEqual(['2026-11-30', '1', '50']);
    expect(r.http[1].at - r.http[0].at).toBeGreaterThanOrEqual(10_000);
    expect(r.submits).toHaveLength(1);
    const sub = r.submits[0];
    expect(sub.status).toBe('ok');
    expect(sub.version).toBe('tribe.2-c6-h');
    expect(sub.extra).toMatchObject({ error_code: 'partial_calendar', error_detail: 'invalid_event', calendar_sweep: 'month',
      covered_from: '2026-11-30', covered_until: '2026-11-30' });
    expect(sub.extra.robots).toEqual({ hash: createHash('sha256').update(ROBOTS, 'utf8').digest('hex'), ai_bots_blocked: false });
    expect(sub.items.map((i) => `${i.externalKey}|${i.startsAt}|${i.allDay}`)).toEqual([
      '9101|2026-12-11T00:00:00Z|true',
      '9102|2026-12-20T01:00:00Z|false',
    ]);
    const [a, b] = sub.items;
    expect(a.title).toBe('Sample Opening Weekend – Ribbon & Gondola');
    expect([a.startDate, a.endDate]).toEqual(['2026-12-11', '2026-12-13']);
    expect(b.title).toBe('Sample Torch Parade');
    for (const it of sub.items) {
      expect({ venueName: it.venueName, address: it.address, lat: it.lat, lng: it.lng, town: it.town }).toEqual(PIN);
      expect(new URL(it.url ?? '').hostname).toBe('skihomewood.com');
      expect(it.priceText).toBeUndefined();
      expect(it.ageText).toBeUndefined();
      expect(it.ticketUrl).toBeUndefined();
    }
    const blob = JSON.stringify(sub.items).toLowerCase();
    for (const s of SENTINELS) expect(blob).not.toContain(s.toLowerCase());
    const drops = r.logs.find((l) => l.includes(' drops='));
    expect(drops).toContain('"contact_in_fact":1');
    expect(drops).toContain('"off_host_link":1');
    expect(r.logs.some((l) => /found=4 kept=2 /.test(l))).toBe(true);
    if (process.env.PRINT_GOLDEN) process.stdout.write(`\nGOLDEN\n[${sub.items.map((x) => JSON.stringify(x)).join(',\n')}]\nEND GOLDEN\n`);
    expect(sub.items).toEqual(goldenHomewood());
  }, 30_000);
});

describe('AC-H-12 pagination stays within page_cap 2, spaced by the crawl-delay', () => {
  it('records the attempted month when the first transfer is incomplete', async () => {
    const r = await runMain(u => isRobots(u) ? ok(ROBOTS) : { status: 200, body: '{}', complete: false, exit: 28 });
    expect(r.code).toBe(1);
    expect(r.submits).toMatchObject([{ status: 'http_error', items: [], extra: { error_code: 'transport_incomplete', calendar_sweep: 'month' } }]);
    expect(r.http).toHaveLength(2);
  });
  it('marks a month observation-only when validation removes an unreadable event', async () => {
    const r = await runMain(u => isRobots(u) ? ok(ROBOTS) : ok(page([
      tribeEvent(9401, 'Sample Show', '2026-12-12'), tribeEvent(9402, '', '2026-12-13'),
    ])));
    expect(r.code).toBe(1);
    expect(r.submits).toMatchObject([{ status: 'ok', items: [{ externalKey: '9401' }],
      extra: { error_code: 'partial_calendar', error_detail: 'invalid_event', covered_from: '2026-11-30', covered_until: '2026-11-30' } }]);
  });
  it('page 2 follows next_rest_url; a third page is never requested', async () => {
    const r = await runMain((u) => {
      if (isRobots(u)) return ok(ROBOTS);
      if (!isApi(u)) return { status: 404, body: 'unrouted' };
      const n = u.searchParams.get('page');
      return ok(page([tribeEvent(n === '1' ? 9201 : 9202, `Sample Page ${String(n)}`, n === '1' ? '2026-12-12' : '2026-12-13')], 'https://skihomewood.com/wp-json/tribe/events/v1/events?page=9'));
    });
    expect(r.code, r.logs.join('\n')).toBe(1);
    const api = r.http.filter((h) => isApi(new URL(h.url)));
    expect(api.map((h) => new URL(h.url).searchParams.get('page'))).toEqual(['1', '2']);
    expect(api[1].at - api[0].at).toBeGreaterThanOrEqual(10_000);
    expect(r.http).toHaveLength(3);
    expect(r.submits.map((s) => s.status)).toEqual(['ok']);
    expect(r.submits[0].items.map((i) => i.externalKey)).toEqual(['9201', '9202']);
    expect(r.submits[0].extra).toMatchObject({ error_code: 'partial_calendar', error_detail: 'page_cap', calendar_sweep: 'month',
      covered_from: '2026-11-30', covered_until: '2026-11-30' });
  }, 30_000);
});

describe('AC-H-13 a block is refused before any database write, exit 2, never retried', () => {
  for (const [label, res] of [['403', { status: 403, body: 'Forbidden' }], ['challenge 200', { status: 200, body: '<html>Please verify you are human</html>' }]] as const) {
    it(`content ${label}`, async () => {
      const r = await runMain((u) => (isRobots(u) ? ok(ROBOTS) : res));
      expect(r.code).toBe(2);
      expect(r.http.filter((h) => isApi(new URL(h.url)))).toHaveLength(1);
      const refused = r.events.findIndex((e) => e.startsWith(`log:manual-read homewood: refused slug=homewood http=${res.status}`));
      const block = r.events.indexOf('recordBlock');
      expect(refused).toBeGreaterThanOrEqual(0);
      expect(block).toBeGreaterThan(refused);
      expect(r.submits).toHaveLength(0);
    }, 30_000);
  }
});

describe('AC-H-14 robots decides before any content request', () => {
  it('Disallow /wp-json/ -> robots_disallowed, zero content requests, exit 1', async () => {
    const r = await runMain((u) => (isRobots(u) ? ok('User-agent: *\nDisallow: /wp-json/\n') : ok(fixture('tribe/homewood.json'))));
    expect(r.code).toBe(1);
    expect(r.http.filter((h) => isApi(new URL(h.url)))).toHaveLength(0);
    expect(r.submits.map((s) => `${s.status}:${String(s.extra.error_code)}:${s.items.length}`)).toEqual(['parse_error:robots_disallowed:0']);
    expect(r.submits[0].extra.calendar_sweep).toBe('month');
  }, 30_000);
  it('robots 403 -> block, zero content requests, exit 2', async () => {
    const r = await runMain((u) => (isRobots(u) ? { status: 403, body: 'no' } : ok(fixture('tribe/homewood.json'))));
    expect(r.code).toBe(2);
    expect(r.http.filter((h) => isApi(new URL(h.url)))).toHaveLength(0);
    expect(r.events).toContain('recordBlock');
    expect(r.submits).toHaveLength(0);
  }, 30_000);
});

describe('AC-H-16 Tribe drops impossible calendar dates and clocks (H r1)', () => {
  it('only the valid item survives; no Date.UTC overflow', async () => {
    const bad = (id: number, start: string, utc?: string) => ({ ...tribeEvent(id, `Sample Bad ${id}`, '2027-01-05'), start_date: start, end_date: start, utc_start_date: utc ?? '2027-01-05 18:00:00', utc_end_date: utc ?? '2027-01-05 19:00:00' });
    const events = [
      { ...bad(9301, '2027-02-30 18:00:00'), utc_start_date: undefined, utc_end_date: undefined },
      { ...bad(9302, '2027-02-28 25:00:00'), utc_start_date: undefined, utc_end_date: undefined },
      { ...bad(9303, '2027-02-29 10:00:00'), utc_start_date: undefined, utc_end_date: undefined },
      bad(9304, '2027-01-05 10:00:00', '2027-13-01 18:00:00'),
      bad(9305, '2027-01-05 10:00:00', '2027-01-05 18:61:00'),
      tribeEvent(9306, 'Sample Valid Day', '2027-01-06'),
    ];
    const r = await runMain((u) => (isRobots(u) ? ok(ROBOTS) : isApi(u) ? ok(page(events)) : { status: 404, body: 'unrouted' }));
    expect(r.code, r.logs.join('\n')).toBe(1);
    expect(r.submits).toHaveLength(1);
    expect(r.submits[0].items.map((i) => `${i.externalKey}|${i.startsAt}`)).toEqual(['9306|2027-01-06T18:00:00Z']);
    expect(r.logs.some((l) => /found=1 kept=1 /.test(l))).toBe(true);
  }, 30_000);
});

describe('AC-H-15 migration text', () => {
  const code = MIGRATION.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  const block = (text: string, name: string) => new RegExp(`-- BEGIN ${name}\\n([\\s\\S]*?)\\n-- END ${name}`).exec(text)?.[1];
  it('exists, sorts after 20261201000500, unique versions', () => {
    const files = readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
    expect(files).toContain(NAME);
    expect(NAME > '20261201000500_squarespace_sources.sql').toBe(true);
    const versions = files.map((f) => f.slice(0, 14));
    expect(new Set(versions).size).toBe(versions.length);
  });
  it('data only: no grant, revoke, function or table; lights_mirror_box untouched', () => {
    expect(code).not.toMatch(/\bgrant\s/i);
    expect(code).not.toMatch(/\brevoke\s/i);
    expect(code).not.toMatch(/create\s+(?:or\s+replace\s+)?(?:function|table)/i);
    expect(code).not.toMatch(/lights_mirror_box/);
  });
  it('the region update is guarded and moves both southern edges to 39.07 only', () => {
    const region = block(MIGRATION, 'region') ?? '';
    expect(region).toContain("update public.regions set drive_min_lat = 39.07, local_min_lat = 39.07");
    expect(region).toContain("where slug = 'truckee' and drive_min_lat in (39.09, 39.07) and local_min_lat in (39.10, 39.07)");
    expect(region).not.toMatch(/max_l|min_lng/);
  });
  it("trust review, never 'auto'; setup only on a new row; self-check raises homewood_region_state", () => {
    expect(/'([a-z_]+)'::public\.source_trust/.exec(MIGRATION.split('\n').find((l) => l.includes("values ('homewood',")) ?? '')?.[1]).toBe('review');
    expect(code).not.toMatch(/'auto'::public\.source_trust|trust\s*=\s*'auto'/);
    expect(code).toContain("if exists (select 1 from public.sources where slug = 'homewood') then return; end if;");
    expect(code).toContain('homewood_region_state');
  });
  it('the region and rows blocks are byte-identical in the migration and pgTAP 43', () => {
    for (const name of ['region', 'rows']) {
      expect(block(MIGRATION, name), name).toBeTruthy();
      expect(block(PGTAP43, name), name).toBe(block(MIGRATION, name));
    }
  });
});
