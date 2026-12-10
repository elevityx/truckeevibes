// AC-M1-13 (Tribe fixture, 2 pages) and AC-M1-56 (A2 config.filter over vlt_filter.json).
// Contract assumed: each adapter module exports `adapter: Adapter`; AdapterResult adds `filtered?: number`.
import { describe, expect, it } from 'vitest';
import { adapter } from './tribe';
import { classifyObserver, isCancelledTitle } from './common';
import { DESC_SENTINEL, fakeNet, fakePolite, fixture, makeClock, SOURCE_EVENT_KEYS, source, text } from '../testing/fakes';
import { createPoliteFetch, FetchError } from '../core/politeFetch';
import { classify } from '../core/classify';
import { applySourceDefaults } from '../run';

const NOW = new Date('2026-10-15T19:00:00Z'); // 2026-10-15 12:00 in Los Angeles
const BASE = 'https://events.example.test';
const cfg = (extra: Record<string, unknown> = {}) => ({ base: BASE, tz: 'America/Los_Angeles', ...extra });
const ctx = (net: ReturnType<typeof fakePolite>, config: Record<string, unknown>, over = {}) =>
  ({ source: source({ slug: 'tribe-sample', family: 'tribe', config, allowed_methods: ['api'], page_cap: 10, ...over }), fetch: net.fetch as never, now: NOW });

const twoPages = () => fakePolite((u) => ({ body: fixture(u.searchParams.get('page') === '2' ? 'tribe/events_p2.json' : 'tribe/events_p1.json') }));

describe('tribe: two-page fixture (AC-M1-13)', () => {
  it('requests api pages with start_date today (local), end_date 30-day discovery, per_page 50, following next_rest_url', async () => {
    const net = twoPages();
    const r = await adapter.fetch(ctx(net, cfg()));
    expect(r.status).toBe('ok');
    expect(net.calls).toHaveLength(2);
    expect(net.calls.every((c) => c.kind === 'api')).toBe(true);
    const first = new URL(net.calls[0].url);
    expect(first.origin + first.pathname).toBe(`${BASE}/wp-json/tribe/events/v1/events`);
    expect(first.searchParams.get('start_date')).toBe('2026-10-15');
    expect(first.searchParams.get('end_date')).toBe('2026-11-13');
    expect(first.searchParams.get('per_page')).toBe('50');
    expect(first.searchParams.get('page')).toBe('1');
    expect(new URL(net.calls[1].url).searchParams.get('page')).toBe('2');
    expect(r.items).toHaveLength(4);
  });
  it('maps ids, UTC times, venue, price and categories', async () => {
    const r = await adapter.fetch(ctx(twoPages(), cfg()));
    const byKey = Object.fromEntries(r.items.map((i) => [i.externalKey, i]));
    expect(Object.keys(byKey).sort()).toEqual(['101', '102', '103', '201']);
    const a = byKey['101'];
    expect(a.title).toBe('Sample Concert Night – Main Stage');
    expect(a.startsAt).toBe('2026-10-18T02:00:00Z');
    expect(a.endsAt).toBe('2026-10-18T04:00:00Z');
    expect(a.allDay).toBe(false);
    expect(a.timeKnown).toBe(true);
    expect(a.tz).toBe('America/Los_Angeles');
    expect([a.venueName, a.address, a.town, a.lat, a.lng]).toEqual(['Example Hall', '100 Sample Way', 'Truckee', 39.33, -120.18]);
    expect(a.url).toBe('https://events.example.test/event/sample-concert-night/');
    expect(a.priceText).toBe('$15');
    expect(a.categoriesHint).toContain('music');
  });
  it('assigns the reviewed program venue only to exact organizer links when venue facts are missing', async () => {
    const program = { name: 'Museum', address: '1 Sample Way', town: 'Truckee', lat: 39.33, lng: -120.18 };
    const make = (id: number, url: string, venue: unknown) => ({
      id, url, title: 'Sample Show', start_date: '2026-10-19 10:00:00', end_date: '2026-10-19 12:00:00', venue,
    });
    const known = BASE + '/event/family-room/';
    const events = [make(1, known + '2026-10-19/', []), make(2, known, {}), make(3, BASE + '/event/family-room-special/', []),
      make(4, 'https://another.example.test/event/family-room/', []), make(5, known, { venue: 'Offsite Hall' }),
      make(6, known, { address: '101 Elsewhere Rd' }), make(7, known + 'extra/', []), make(8, known + '2026-10-19/2/', []),
      make(9, known + '2026-10-19/extra/', [])];
    const r = await adapter.fetch(ctx(fakePolite(() => ({ body: JSON.stringify({ events }) })), cfg({
      venue: program, venueEventPaths: ['/event/family-room/'],
    })));
    expect(r.items.map(i => i.externalKey)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(r.items.slice(0, 2).every(i => i.venueName === 'Museum' && i.town === 'Truckee' && i.lat === 39.33)).toBe(true);
    expect(r.items.slice(2).map(i => i.lat)).toEqual([undefined, undefined, undefined, undefined, undefined, 39.33, undefined]);
    expect(r.items[4].venueName).toBe('Offsite Hall');
    expect(r.items[5].address).toBe('101 Elsewhere Rd');
  });
  it('all-day rows: startDate local date, endDate = local end date + 1 day (exclusive), timeKnown false', async () => {
    const r = await adapter.fetch(ctx(twoPages(), cfg()));
    const d = r.items.find((i) => i.externalKey === '102')!;
    expect(d.allDay).toBe(true);
    expect(d.timeKnown).toBe(false);
    expect(d.startDate).toBe('2026-10-31');
    expect(d.endDate).toBe('2026-11-01');
    expect(d.startsAt).toBe('2026-10-31T07:00:00Z');
  });
  it('an event with venue: [] has no venue fields and empty cost has no priceText', async () => {
    const r = await adapter.fetch(ctx(twoPages(), cfg()));
    const t = r.items.find((i) => i.externalKey === '103')!;
    expect(t.venueName ?? null).toBeNull();
    expect(t.lat ?? null).toBeNull();
    expect(t.priceText).toBe('Free');
    const d = r.items.find((i) => i.externalKey === '102')!;
    expect(d.priceText ?? null).toBeNull();
  });
  it('classifies the organizer cost "Free" as free with price:text_free (AC-R4b-13)', async () => {
    const r = await adapter.fetch(ctx(twoPages(), cfg()));
    const t = r.items.find((i) => i.externalKey === '103')!;
    expect(t.priceKind).toBe('free');
    expect(t.tagReasons).toContain('price:text_free');
  });
  it('maps the Tribe category slug through the family map and records cat:source_map', async () => {
    const r = await adapter.fetch(ctx(twoPages(), cfg()));
    const a = r.items.find((i) => i.externalKey === '101')!;
    expect(a.categoriesHint).toContain('music');
    expect(a.tagReasons).toContain('cat:source_map');
  });
  it('item keys are a subset of the SourceEvent key set and no description text leaves the adapter', async () => {
    const r = await adapter.fetch(ctx(twoPages(), cfg()));
    for (const i of r.items) for (const k of Object.keys(i)) expect(SOURCE_EVENT_KEYS.has(k), k).toBe(true);
    expect(JSON.stringify(r)).not.toContain(DESC_SENTINEL);
  });
  it('stops at page_cap even when next_rest_url is present', async () => {
    const net = twoPages();
    const r = await adapter.fetch(ctx(net, cfg(), { page_cap: 1 }));
    expect(net.calls).toHaveLength(1);
    expect(r.status).toBe('ok');
    expect(r.items).toHaveLength(3);
    expect(r).toMatchObject({ errorCode: 'partial_calendar', errorDetail: 'page_cap', coveredFrom: '2026-10-15', coveredUntil: '2026-10-15' });
  });
  it('a non-2xx page -> http_error with the status and no items', async () => {
    const net = fakePolite(() => ({ status: 503, body: 'down' }));
    const r = await adapter.fetch(ctx(net, cfg()));
    expect(r.status).toBe('http_error');
    expect(r.httpStatus).toBe(503);
    expect(r.items).toEqual([]);
  });
  it('a broken second page keeps the validated first page without certifying any dates', async () => {
    const net = fakePolite(u => ({ body: u.searchParams.get('page') === '1' ? fixture('tribe/events_p1.json') : '{' }));
    const r = await adapter.fetch(ctx(net, cfg()));
    expect(r).toMatchObject({ status: 'ok', errorCode: 'partial_calendar', errorDetail: 'bad_page', coveredFrom: '2026-10-15', coveredUntil: '2026-10-15' });
    expect(r.items).toHaveLength(3);
  });
  it('keeps readable dates but suppresses absence evidence when another row is malformed', async () => {
    const payload = JSON.parse(fixture('tribe/events_p2.json'));
    payload.events.push({ id: 202, title: 'Sample event', start_date: '2026-11-32' });
    const net = fakePolite(() => ({ body: JSON.stringify(payload) }));
    const r = await adapter.fetch(ctx(net, cfg()));
    expect(r.items.map(item => item.externalKey)).toEqual(['201']);
    expect(r).toMatchObject({ status: 'ok', errorCode: 'partial_calendar', errorDetail: 'invalid_event',
      coveredFrom: '2026-10-15', coveredUntil: '2026-10-15' });
  });
  it('a policy failure on a subsequent page aborts the whole read', async () => {
    const net = fakePolite(u => {
      if (u.searchParams.get('page') === '1') return { body: fixture('tribe/events_p1.json') };
      throw new FetchError('robots_blocked');
    });
    await expect(adapter.fetch(ctx(net, cfg()))).rejects.toMatchObject({ code: 'robots_blocked' });
  });
  it('invalid first page returns parse_error', async () => {
    const net = fakePolite(() => ({ body: '<html>not json</html>' }));
    await expect(adapter.fetch(ctx(net, cfg()))).resolves.toMatchObject({ status: 'parse_error', errorCode: 'bad_page', items: [] });
  });
  it('config.base is required', async () => {
    await expect(adapter.fetch(ctx(twoPages(), { tz: 'America/Los_Angeles' }))).rejects.toBeInstanceOf(Error);
  });
});

describe('tribe: config.filter over vlt_filter.json (AC-M1-56)', () => {
  const FILTER = { windowDays: 45, towns: ['truckee', 'tahoe city', 'incline village'], maxDurationDays: 14, excludeCategorySlugs: ['tours'], maxItems: 10 };
  const one = () => fakePolite(() => ({ body: fixture('tribe/vlt_filter.json') }));

  it('the 30-day discovery respects the configured 45-day ceiling', async () => {
    const net = one();
    await adapter.fetch(ctx(net, cfg({ filter: FILTER })));
    expect(new URL(net.calls[0].url).searchParams.get('end_date')).toBe('2026-11-13');
  });
  it('keeps exactly the in-town, <= maxDurationDays, non-excluded rows with a venue; reports filtered', async () => {
    const r = await adapter.fetch(ctx(one(), cfg({ filter: FILTER })));
    expect(r.status).toBe('ok');
    expect(r.items.map((i) => i.externalKey).sort()).toEqual(['301', '302', '307']);
    expect(r.filtered).toBe(4);
  });
  it('maxItems 2 with 3 survivors -> parse_error/filter_cap with items: [] (fail closed, never truncated)', async () => {
    const r = await adapter.fetch(ctx(one(), cfg({ filter: { ...FILTER, maxItems: 2 } })));
    expect(r.status).toBe('parse_error');
    expect(r.errorCode).toBe('filter_cap');
    expect(r.items).toEqual([]);
  });
  it('maxItems equal to the survivor count is fine', async () => {
    const r = await adapter.fetch(ctx(one(), cfg({ filter: { ...FILTER, maxItems: 3 } })));
    expect(r.status).toBe('ok');
    expect(r.items).toHaveLength(3);
  });
  it('without config.filter (Diamond Peak shape) nothing is filtered and the initial window covers 30 days', async () => {
    const net = one();
    const r = await adapter.fetch(ctx(net, cfg()));
    expect(r.items).toHaveLength(7);
    expect(r.filtered ?? 0).toBe(0);
    expect(new URL(net.calls[0].url).searchParams.get('end_date')).toBe('2026-11-13');
  });
});

// AC-M1-56 (A5-1 adapter part, A6-3): Visit Lake Tahoe's exclusions, any-match, trimmed and lower-cased on both sides.
describe('tribe: category exclusion (AC-M1-56 A5-1 / A6-3)', () => {
  const VLT = ['attractions-events', 'wellness', 'tahoe-blue-event-center'];
  const FILTER = { windowDays: 45, towns: ['truckee'], maxDurationDays: 14, excludeCategorySlugs: VLT, maxItems: 20 };
  const tev = (id: number, cats?: string[]) => ({
    id, url: `https://events.example.test/event/sample-${id}/`, title: `Sample Listing ${id}`, all_day: false,
    start_date: '2026-10-20 19:00:00', end_date: '2026-10-20 21:00:00', utc_start_date: '2026-10-20 19:00:00', utc_end_date: '2026-10-20 21:00:00',
    cost: '', ...(cats ? { categories: cats.map((slug) => ({ slug, name: slug })) } : {}),
    venue: { venue: `Example Venue ${id}`, address: '1 Sample Way', city: 'Truckee', geo_lat: 39.3, geo_lng: -120.1 },
  });
  const net = (events: unknown[]) => fakePolite(() => ({ body: JSON.stringify({ events }) }));
  const keys = (r: { items: { externalKey: string }[] }) => r.items.map((i) => i.externalKey).sort();

  it('any match drops: [music-dance-events, attractions-events], [wellness], [headliners-events, tahoe-blue-event-center]; kept: [kids-families-events, free-events] and no categories', async () => {
    const r = await adapter.fetch(ctx(net([
      tev(1, ['music-dance-events', 'attractions-events']), tev(2, ['wellness']), tev(3, ['headliners-events', 'tahoe-blue-event-center']),
      tev(4, ['kids-families-events', 'free-events']), tev(5),
    ]), cfg({ filter: FILTER })));
    expect(r.status).toBe('ok');
    expect(keys(r)).toEqual(['4', '5']);
    expect(r.filtered).toBe(3);
  });

  it('an API slug " Wellness " (case/whitespace) is dropped and counted in filtered', async () => {
    const r = await adapter.fetch(ctx(net([tev(1, [' Wellness ']), tev(2, ['free-events'])]), cfg({ filter: FILTER })));
    expect(keys(r)).toEqual(['2']);
    expect(r.filtered).toBe(1);
  });

  it('a config value " Wellness " drops an API "wellness"; every category drop counts in filtered', async () => {
    const r = await adapter.fetch(ctx(net([tev(1, ['wellness']), tev(2, ['music-dance-events', 'wellness']), tev(3, ['free-events']), tev(4)]),
      cfg({ filter: { ...FILTER, excludeCategorySlugs: [' Wellness '] } })));
    expect(keys(r)).toEqual(['3', '4']);
    expect(r.filtered).toBe(2);
  });
});

// AC-M1-166 (A15): VLT category labels through the adapter and the classifier.
describe('tribe: vlt_categories.json (AC-M1-166)', () => {
  const FILTER = { windowDays: 45, towns: ['truckee', 'tahoe city', 'kings beach'], maxDurationDays: 14, excludeCategorySlugs: ['attractions-events', 'wellness', 'tahoe-blue-event-center'], maxItems: 20 };
  it('derives categories, price and reasons; reports no unmapped labels', async () => {
    const unmapped: string[] = [];
    classifyObserver.current = (e) => unmapped.push(...e.unmapped);
    let r;
    try { r = await adapter.fetch(ctx(fakePolite(() => ({ body: fixture('tribe/vlt_categories.json') })), cfg({ filter: FILTER }))); } finally { classifyObserver.current = undefined; }
    expect(r.status).toBe('ok');
    const by = (k: string) => r.items.find((i) => i.externalKey === k)!;
    const cats = (k: string) => by(k).categoriesHint.join(',');
    expect(r.items).toHaveLength(7);
    expect(cats('701')).toBe('family,halloween-fall');
    expect([by('701').priceKind, by('701').tagReasons]).toEqual(['free', expect.arrayContaining(['price:source_free'])]);
    expect(cats('702')).toBe('music,nightlife');
    expect([by('702').priceKind, by('702').priceMin, by('702').priceMax]).toEqual(['paid', 25, 25]);
    expect(cats('703')).toBe('food-drink,halloween-fall');
    expect([by('703').priceKind, by('703').priceMin]).toEqual(['paid', 15]);
    expect(by('703').tagReasons).not.toContain('price:source_free');
    expect(cats('704')).toBe('nightlife');
    expect(by('704').tagReasons).toContain('conflict:adult_signal');
    expect(cats('705')).toBe('community,markets');
    expect(cats('706')).toBe('outdoors,sports');
    expect([by('706').priceKind, by('706').tagReasons]).toEqual(['free', expect.arrayContaining(['price:text_free'])]);
    expect(cats('707')).toBe('');
    expect(by('707').priceKind).toBe('unknown');
    expect(unmapped).toEqual([]);
  });
});

describe('AC-CG-16 Tahoe City Downtown (tcda_events.json)', () => {
  const TC_NOW = Date.parse('2026-11-30T20:00:00Z');
  const TC_BASE = 'https://visittahoecity.org';
  const tcCfg = { base: TC_BASE, tz: 'America/Los_Angeles', defaultCategories: ['community'] };
  const tcSrc = source({
    slug: 'visit-tahoe-city', family: 'tribe', config: tcCfg, allowed_hosts: ['visittahoecity.org'],
    allowed_methods: ['api'], page_cap: 2,
  });
  function tcRun() {
    const clock = makeClock(TC_NOW);
    const net = fakeNet((u) => {
      if (u.pathname === '/robots.txt') return new Response(null, { status: 204 });
      return text(fixture('tribe/tcda_events.json'), 200, { 'content-type': 'application/json' });
    }, clock.now);
    const pf = createPoliteFetch({ ...tcSrc, ingest_disposition: 'permitted', terms_recheck_at: '2027-12-01T00:00:00Z' },
      { fetch: net.fetch, now: clock.now, sleep: clock.sleep });
    return { run: () => adapter.fetch({ source: tcSrc, fetch: pf, now: new Date(TC_NOW) }), pf, net };
  }

  it('ok, six all-day items on three days with venue geo', async () => {
    const { run } = tcRun();
    const r = await run();
    expect(r.status).toBe('ok');
    expect(r.items).toHaveLength(6);
    expect(r.items.every((i) => i.allDay)).toBe(true);
    const days = new Set(r.items.map((i) => i.startDate));
    expect(days).toEqual(new Set(['2026-12-04', '2026-12-11', '2026-12-18']));
    expect(r.items.filter((i) => i.startDate === '2026-12-04')).toHaveLength(2);
    for (const i of r.items) {
      expect(i.endDate).toBe(i.startDate === '2026-12-04' ? '2026-12-05' : i.startDate === '2026-12-11' ? '2026-12-12' : '2026-12-19');
      expect(i.lat).toBe(39.1677134);
      expect(i.lng).toBe(-120.1451812);
      expect(i.town).toBe('Tahoe City');
      expect(i.venueName).toBe('Example Plaza');
    }
  });
  it('requests robots then the Tribe API for the fixture window', async () => {
    const { run, net } = tcRun();
    await run();
    expect(net.urls()).toEqual([
      `${TC_BASE}/robots.txt`,
      `${TC_BASE}/wp-json/tribe/events/v1/events?start_date=2026-11-30&end_date=2026-12-29&per_page=50&page=1`,
    ]);
  });
  it('robots 204 -> allowed hash e3b0c442…', async () => {
    const { pf } = tcRun();
    await pf.fetchRobots('visittahoecity.org');
    expect(pf.robotsInfo('visittahoecity.org')).toEqual({
      hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      aiBotsBlocked: false,
    });
  });
  it('applySourceDefaults adds community and cat:default', async () => {
    const r = await tcRun().run();
    expect(r.items.every((i) => i.categoriesHint.length === 0)).toBe(true);
    const d = applySourceDefaults(r.items[0], tcCfg);
    expect(d.categoriesHint).toEqual(['community']);
    expect(d.tagReasons).toContain('cat:default');
  });
});

const NVDM_CFG = {
  base: 'https://nvdm.example.test',
  tz: 'America/Los_Angeles',
  localTimes: true,
  defaultCategories: ['family', 'learning'],
  ageTextByCategory: { 'adults-only': '18+' },
  filter: { windowDays: 120, excludeCategorySlugs: ['holiday-hours'] },
};
const nvdmCtx = () => ({
  source: source({ slug: 'nvdm-discovery', family: 'tribe', config: NVDM_CFG, allowed_hosts: ['nvdm.example.test'], allowed_methods: ['api'], page_cap: 2 }),
  fetch: fakePolite(() => ({ body: fixture('tribe/nvdm-age.json') })).fetch as never,
  now: new Date('2026-12-01T20:00:00Z'),
});

describe('AC-B4-24 ageTextByCategory (NVDM)', () => {
  it('adults-only category -> 18_plus, no kids/family despite defaultCategories', async () => {
    const r = await adapter.fetch(nvdmCtx());
    const adults = r.items.find((i) => i.title === 'Sample Adults Night')!;
    const c = classify(applySourceDefaults(adults, { family: 'tribe', config: NVDM_CFG, defaultCategories: NVDM_CFG.defaultCategories }));
    expect(c.age).toBe('18_plus');
    expect(c.categories).not.toContain('kids');
    expect(c.categories).not.toContain('family');
  });
  it('21+ title wins over category map -> 21_plus', async () => {
    const r = await adapter.fetch(nvdmCtx());
    const band = r.items.find((i) => i.title === 'Sample Band 21+')!;
    const c = classify(applySourceDefaults(band, { family: 'tribe', config: NVDM_CFG, defaultCategories: NVDM_CFG.defaultCategories }));
    expect(c.age).toBe('21_plus');
  });
  it('family-labelled event without adults-only keeps family', async () => {
    const r = await adapter.fetch(nvdmCtx());
    const fam = r.items.find((i) => i.title === 'Sample Family Day')!;
    const c = classify(applySourceDefaults(fam, { family: 'tribe', config: NVDM_CFG, defaultCategories: NVDM_CFG.defaultCategories }));
    expect(c.categories).toContain('family');
    expect(c.age).not.toBe('18_plus');
  });
  it('a Tribe source without ageTextByCategory matches the two-page fixture baseline', async () => {
    const r = await adapter.fetch(ctx(twoPages(), cfg()));
    const byKey = Object.fromEntries(r.items.map((i) => [i.externalKey, i]));
    expect(Object.keys(byKey).sort()).toEqual(['101', '102', '103', '201']);
    expect(byKey['101'].startsAt).toBe('2026-10-18T02:00:00Z');
    expect(byKey['101'].endsAt).toBe('2026-10-18T04:00:00Z');
    expect(byKey['102'].allDay).toBe(true);
    expect(byKey['103'].priceText).toBe('Free');
  });
});

describe('AC-B4-24 localTimes (NVDM fixed offset)', () => {
  const locCfg = { ...cfg({ localTimes: true }), filter: { windowDays: 120 } };
  const offCfg = { base: 'https://nvdm.example.test', tz: 'America/Los_Angeles', filter: { windowDays: 120 } };
  const locCtx = () => ({
    source: source({ slug: 'nvdm-discovery', family: 'tribe', config: locCfg, allowed_hosts: ['nvdm.example.test'], allowed_methods: ['api'], page_cap: 2 }),
    fetch: fakePolite(() => ({ body: fixture('tribe/nvdm-local-times.json') })).fetch as never,
    now: new Date('2026-12-01T20:00:00Z'),
  });
  const offCtx = () => ({
    source: source({ slug: 'nvdm-discovery', family: 'tribe', config: offCfg, allowed_hosts: ['nvdm.example.test'], allowed_methods: ['api'], page_cap: 2 }),
    fetch: fakePolite(() => ({ body: fixture('tribe/nvdm-local-times.json') })).fetch as never,
    now: new Date('2026-12-01T20:00:00Z'),
  });
  it('DST local wall time uses America/Los_Angeles, not fixed UTC-8 (Leprechaun 08:30 -> 15:30Z)', async () => {
    const r = await adapter.fetch(locCtx());
    const race = r.items.find((i) => i.title === '15th Annual Leprechaun Race')!;
    expect(race.startsAt).toBe('2027-03-14T15:30:00Z');
    expect(race.endsAt).toBe('2027-03-14T17:00:00Z');
  });
  it('winter item is unchanged vs localTimes off', async () => {
    const on = await adapter.fetch(locCtx());
    const off = await adapter.fetch(offCtx());
    const winterOn = on.items.find((i) => i.title === 'Winter Science Talk')!;
    const winterOff = off.items.find((i) => i.title === 'Winter Science Talk')!;
    expect(winterOn.startsAt).toBe(winterOff.startsAt);
    expect(winterOn.startsAt).toBe('2026-12-11T03:00:00Z');
  });
  it('without localTimes key still prefers utc_*', async () => {
    const r = await adapter.fetch(offCtx());
    const race = r.items.find((i) => i.title === '15th Annual Leprechaun Race')!;
    expect(race.startsAt).toBe('2027-03-14T16:30:00Z');
  });
});

// Victorian Christmas RCA (2026-12-04): IVGID retitled its cancelled trip "CANCELLED: Victorian Christmas In Nevada City"; Tribe REST has no
// status field, so the title is the only signal. The item must reach ingest as cancelled (title unchanged).
describe('tribe: a CANCELLED title marks the item cancelled', () => {
  const ev = (id: number, title: string) => ({
    id, url: `https://events.example.test/event/sample-${id}/`, title, all_day: false,
    start_date: '2026-12-06 11:00:00', end_date: '2026-12-06 17:30:00', utc_start_date: '2026-12-06 19:00:00', utc_end_date: '2026-12-07 01:30:00',
    cost: '', venue: { venue: 'Example Venue', address: '1 Sample Way', city: 'Truckee', geo_lat: 39.3, geo_lng: -120.1 },
  });
  it('IVGID shape: "CANCELLED: …" is cancelled; the same title without the prefix is not', async () => {
    const net = fakePolite(() => ({ body: JSON.stringify({ events: [ev(9671, 'CANCELLED: Victorian Christmas In Nevada City'), ev(2, 'Victorian Christmas In Nevada City')] }) }));
    const r = await adapter.fetch(ctx(net, cfg()));
    const byKey = Object.fromEntries(r.items.map((i) => [i.externalKey, i]));
    expect(byKey['9671'].cancelled).toBe(true);
    expect(byKey['9671'].title).toBe('CANCELLED: Victorian Christmas In Nevada City');
    expect(byKey['2'].cancelled).toBeUndefined();
  });
  it('isCancelledTitle: live prefix/suffix/bracket forms count; a title-case word with no separator or a mid-title mention does not', () => {
    for (const t of ['CANCELLED: Trip', 'Canceled - Trip', 'Cancelled – Trip', 'CANCELED | Trip', '[Cancelled] Trip', '(CANCELED) Trip', 'Trip (Cancelled)', ' cancelled:Trip ',
      'CANCELLED Never Felt Better', 'Cancelled (12/8 only) Truckee Trivia Tuesdays', 'Ikon Pass First Tracks presented by AG1 - Cancelled']) {
      expect(isCancelledTitle(t), t).toBe(true);
    }
    for (const t of ['Cancelled Plans Comedy Night', 'Trip cancelled', 'Not Cancelled: A Play', 'Cancellation Policy Workshop', 'Victorian Christmas',
      'Cancelled Plans', 'Not-Cancelled', 'Show-Cancelled Club', 'Canceled-out Night']) {
      expect(isCancelledTitle(t), t).toBe(false);
    }
  });
});
