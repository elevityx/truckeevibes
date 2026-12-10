// A14 (AC-M1-139): curated_dates makes no network calls and emits only the dates its config lists.
import { describe, expect, it } from 'vitest';
import { adapter } from './curatedDates';
import { createPoliteFetch } from '../core/politeFetch';
import { fakeNet, makeClock, source, text } from '../testing/fakes';

const NOW = Date.parse('2026-10-19T12:00:00Z');
// The migration's EAA config (20261023000500_bars_aviation.sql), verbatim.
const EAA = {
  tz: 'America/Los_Angeles', provenance: 'listed on tahoe.com, checked 2026-10-19', title: 'EAA Chapter 1073 Pancake Breakfast',
  venueName: 'Truckee Tahoe Airport', address: '10356 Truckee Airport Rd, Truckee, CA 96161', town: 'Truckee', lat: 39.3180851, lng: -120.1381025,
  url: 'https://www.tahoe.com/business/eea-truckee/events', priceText: '$5–$7', categories: ['family', 'kids', 'outdoors', 'learning'],
  dates: [{ date: '2026-11-14', start: '08:00', end: '10:00' }, { date: '2026-12-12', start: '08:00' }, { date: '2027-01-09', start: '08:00' }],
};

function setup(over: Record<string, unknown> = {}, now = NOW) {
  const clock = makeClock(now);
  const net = fakeNet(() => text('nf', 404), clock.now);
  const src = source({ slug: 'eaa-1073-breakfast', family: 'curated_dates', allowed_hosts: ['tahoe.com'], allowed_methods: ['feed'], page_cap: 1, config: { ...EAA, ...over } });
  const pf = createPoliteFetch(src, { fetch: net.fetch, now: clock.now, sleep: clock.sleep });
  return { run: () => adapter.fetch({ source: src, fetch: pf, now: new Date(now) }), net };
}

describe('identity', () => {
  it('is the curated_dates family', () => {
    expect(adapter.family).toBe('curated_dates');
    expect(adapter.version).toBe('curated_dates.1');
  });
});

describe('AC-M1-139 happy path', () => {
  it('makes 0 network requests and emits exactly the 3 listed dates', async () => {
    const s = setup();
    const r = await s.run();
    expect(s.net.calls).toHaveLength(0);
    expect(r.status).toBe('ok');
    expect(r.items).toHaveLength(3);
    expect(r).toMatchObject({ inventoryComplete: true, coveredFrom: '2026-10-19', coveredUntil: '2027-10-21' });
    expect(r.items.map((i) => [i.startsAt, i.endsAt])).toEqual([
      ['2026-11-14T16:00:00Z', '2026-11-14T18:00:00Z'], ['2026-12-12T16:00:00Z', undefined], ['2027-01-09T16:00:00Z', undefined],
    ]);
    expect(r.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });
  it('keeps an eight-month announced date without making a request and preserves the organizer key when moved', async () => {
    const july = setup({ dates: [{ id: 'race-2027', date: '2027-07-12', allDay: true }] });
    const moved = setup({ dates: [{ id: 'race-2027', date: '2027-07-19', allDay: true }] });
    const [first] = (await july.run()).items;
    const [revised] = (await moved.run()).items;
    expect(first).toMatchObject({ externalKey: 'curated:eaa-1073-breakfast#id:race-2027', startDate: '2027-07-12', endDate: '2027-07-13', timeKnown: false });
    expect(revised).toMatchObject({ externalKey: first.externalKey, startDate: '2027-07-19' });
    expect(july.net.calls).toHaveLength(0);
    expect(moved.net.calls).toHaveLength(0);
  });
  it('item shape: key, no series, title, venue, categories, price, url', async () => {
    const r = await setup().run();
    for (const [n, d] of ['2026-11-14', '2026-12-12', '2027-01-09'].entries()) {
      const i = r.items[n];
      expect(i.externalKey).toBe(`curated:eaa-1073-breakfast#${d}`);
      expect(i.seriesUid).toBeUndefined();
      expect(i.allDay).toBe(false);
      expect(i.title).toBe('EAA Chapter 1073 Pancake Breakfast');
      expect(i.title).not.toMatch(/young eagles/i);
      expect(i.venueName).toBe('Truckee Tahoe Airport');
      expect(i.address).toBe('10356 Truckee Airport Rd, Truckee, CA 96161');
      expect(i.town).toBe('Truckee');
      expect(i.lat).toBe(39.3180851);
      expect(i.lng).toBe(-120.1381025);
      for (const c of ['family', 'kids', 'outdoors', 'learning']) expect(i.categoriesHint).toContain(c);
      expect(i.priceMin).toBe(5);
      expect(i.priceMax).toBe(7);
      expect(i.url).toBe('https://www.tahoe.com/business/eea-truckee/events');
      expect(i.rawSummaryLength).toBe(0);
    }
  });
  it('generates nothing: no 2027-02-13 item; after the last date there are 0 items and the status is ok', async () => {
    const r = await setup().run();
    expect(r.items.some((i) => i.externalKey.endsWith('2027-02-13'))).toBe(false);
    const late = await setup({}, Date.parse('2027-01-10T12:00:00Z')).run();
    expect(late.status).toBe('ok');
    expect(late.items).toHaveLength(0);
  });
  it('a date earlier than today is skipped; dated announcements more than 120 days out are included', async () => {
    const mid = await setup({}, Date.parse('2026-11-20T12:00:00Z')).run();
    expect(mid.items.map((i) => i.externalKey)).toEqual(['curated:eaa-1073-breakfast#2026-12-12', 'curated:eaa-1073-breakfast#2027-01-09']);
    const far = await setup({ dates: [{ date: '2026-10-20', start: '08:00' }, { date: '2027-03-01', start: '08:00' }] }).run();
    expect(far.items.map((i) => i.externalKey)).toEqual(['curated:eaa-1073-breakfast#2026-10-20', 'curated:eaa-1073-breakfast#2027-03-01']);
  });
});

const BLOCK_PARTY = {
  tz: 'America/Los_Angeles',
  provenance: 'Truckee Roundhouse post, checked 2026-12-01',
  title: 'Holiday Block Party at Nonprofit Row',
  venueName: 'Nonprofit Row, Truckee Tahoe Airport',
  address: '12116 Chandelle Way, Truckee, CA 96161',
  town: 'Truckee',
  lat: 39.320445227072,
  lng: -120.149772863832,
  url: 'https://www.truckeeroundhouse.org/news/holidayblockparty2026',
  priceText: 'Free',
  categories: ['holiday', 'markets', 'family', 'community'],
  dates: [{ date: '2026-12-10', start: '16:30', end: '20:30' }],
};

const FUTUREPRENEURS = {
  tz: 'America/Los_Angeles',
  provenance: 'Lift event page dates list, checked 2026-12-02',
  title: 'FuturePreneurs Club Monthly Meetup',
  venueName: 'Lift Workspace',
  address: '10266 Truckee Airport Rd Suite C, Truckee, CA 96161',
  town: 'Truckee',
  lat: 39.3185864,
  lng: -120.146143,
  url: 'https://members.liftworkspace.com/events/30-sep-2026-futurepreneurs-club-monthly-meetup',
  categories: ['learning', 'community'],
  dates: [
    { date: '2026-12-16', start: '17:30', end: '18:30' },
    { date: '2027-01-27', start: '17:30', end: '18:30' },
    { date: '2027-02-24', start: '17:30', end: '18:30' },
  ],
};

describe('AC-LW-08 lift-futurepreneurs frozen clock', () => {
  it('now = 2026-12-03T08:00Z yields 3 items at 01:30Z on the following UTC days', async () => {
    const now = Date.parse('2026-12-03T08:00:00Z');
    const clock = makeClock(now);
    const net = fakeNet(() => text('nf', 404), clock.now);
    const src = source({
      slug: 'lift-futurepreneurs',
      family: 'curated_dates',
      allowed_hosts: ['members.liftworkspace.com'],
      allowed_methods: ['feed'],
      page_cap: 1,
      config: FUTUREPRENEURS,
    });
    const pf = createPoliteFetch(src, { fetch: net.fetch, now: clock.now, sleep: clock.sleep });
    const r = await adapter.fetch({ source: src, fetch: pf, now: new Date(now) });
    expect(r.items).toHaveLength(3);
    expect(r.items.map((i) => i.startsAt)).toEqual([
      '2026-12-17T01:30:00Z',
      '2027-01-28T01:30:00Z',
      '2027-02-25T01:30:00Z',
    ]);
    for (const i of r.items) {
      expect(i.venueName).toBe('Lift Workspace');
      expect(i.categoriesHint).toEqual(expect.arrayContaining(['learning']));
    }
  });
});

describe('AC-B4-12 airport-holiday-block-party frozen clock', () => {
  it('now = 2026-12-01T20:00:00Z yields exactly 1 item 2026-12-10 16:30–20:30 America/Los_Angeles', async () => {
    const now = Date.parse('2026-12-01T20:00:00Z');
    const clock = makeClock(now);
    const net = fakeNet(() => text('nf', 404), clock.now);
    const src = source({ slug: 'airport-holiday-block-party', family: 'curated_dates', allowed_hosts: ['www.truckeeroundhouse.org'], allowed_methods: ['feed'], page_cap: 1, config: BLOCK_PARTY });
    const pf = createPoliteFetch(src, { fetch: net.fetch, now: clock.now, sleep: clock.sleep });
    const r = await adapter.fetch({ source: src, fetch: pf, now: new Date(now) });
    expect(r.items).toHaveLength(1);
    const i = r.items[0];
    expect(i.title).toBe('Holiday Block Party at Nonprofit Row');
    expect(i.startsAt).toBe('2026-12-11T00:30:00Z');
    expect(i.endsAt).toBe('2026-12-11T04:30:00Z');
    expect(i.venueName).toBe('Nonprofit Row, Truckee Tahoe Airport');
    expect(i.priceKind).toBe('free');
    expect(i.categoriesHint).toEqual(expect.arrayContaining(['holiday', 'family', 'community']));
  });
});

describe('AC-M1-139 config failures -> config_dates_invalid', () => {
  const bad: [string, Record<string, unknown>][] = [
    ['dates out of order', { dates: [{ date: '2026-12-12', start: '08:00' }, { date: '2026-11-14', start: '08:00' }] }],
    ['duplicate dates', { dates: [{ date: '2026-11-14', start: '08:00' }, { date: '2026-11-14', start: '09:00' }] }],
    ['end before start', { dates: [{ date: '2026-11-14', start: '08:00', end: '07:00' }] }],
    ['foreign url', { url: 'https://evil.example/' }],
    ['http url', { url: 'http://www.tahoe.com/x' }],
    ['unknown category (aviation)', { categories: ['aviation'] }],
    ['a date past the announcement horizon', { dates: [{ date: '2028-01-01', start: '08:00' }] }],
    ['missing provenance', { provenance: undefined }],
    ['short provenance', { provenance: 'short' }],
    ['no dates', { dates: [] }],
    ['13 dates', { dates: Array.from({ length: 13 }, (_, i) => ({ date: `2026-${String(11 + Math.floor(i / 28)).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`, start: '08:00' })) }],
    ['impossible date', { dates: [{ date: '2026-02-30', start: '08:00' }] }],
    ['bad time', { dates: [{ date: '2026-11-14', start: '25:00' }] }],
    ['unknown key', { ageRule: '21_plus' }],
  ];
  for (const [name, over] of bad) {
    it(name, async () => {
      await expect(setup(over).run()).rejects.toThrow('config_dates_invalid');
    });
  }
});
