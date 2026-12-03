// Lift Workspace (#166): ics_proximity adapter (AC-LW-01..05).
import { describe, expect, it } from 'vitest';
import { adapter } from './icsProximity';
import { fakePolite, fixture, source } from '../testing/fakes';

const ICS_URL = 'https://members.liftworkspace.com/events/ics';
const LIFT_CFG = {
  icsUrl: ICS_URL,
  tz: 'America/Los_Angeles',
  venue: {
    name: 'Lift Workspace',
    address: '10266 Truckee Airport Rd Suite C, Truckee, CA 96161',
    town: 'Truckee',
  },
  defaultCategories: ['community', 'learning'],
};

function ctx(
  net: ReturnType<typeof fakePolite>,
  now: Date,
  configOver: Record<string, unknown> = {},
  sourceOver: Parameters<typeof source>[0] = {},
) {
  return {
    source: source({
      slug: 'lift-workspace',
      family: 'ics_proximity',
      allowed_hosts: ['members.liftworkspace.com'],
      allowed_methods: ['feed'],
      page_cap: 1,
      config: { ...LIFT_CFG, ...configOver },
      ...sourceOver,
    }),
    fetch: net.fetch as never,
    now,
  };
}

function netWithIcs(name: string) {
  return fakePolite(() => ({ body: fixture(`proximity/${name}`) }));
}

describe('AC-LW-01 config_proximity_invalid before any fetch', () => {
  const now = new Date('2026-12-02T12:00:00Z');
  const cases: [string, Record<string, unknown>, Parameters<typeof source>[0]][] = [
    ['missing venue', { venue: undefined }, {}],
    ['venue name > 80 chars', { venue: { name: 'x'.repeat(81), address: '1 Example St', town: 'Truckee' } }, {}],
    ['http icsUrl', { icsUrl: 'http://members.liftworkspace.com/events/ics' }, {}],
    ['host not in allowed_hosts', {}, { allowed_hosts: ['other.example.test'] }],
  ];
  for (const [name, configOver, sourceOver] of cases) {
    it(name, async () => {
      const net = netWithIcs('lift-mixed.ics');
      await expect(adapter.fetch(ctx(net, now, configOver, sourceOver))).rejects.toThrow('config_proximity_invalid');
      expect(net.calls).toHaveLength(0);
    });
  }
});

describe('AC-LW-02 lift-current.ics synthetic series feed', () => {
  it('now = 2026-12-02T12:00Z yields 0 items, status ok', async () => {
    const net = netWithIcs('lift-current.ics');
    const r = await adapter.fetch(ctx(net, new Date('2026-12-02T12:00:00Z')));
    expect(r.status).toBe('ok');
    expect(r.items).toHaveLength(0);
  });
  it('now = 2026-09-20T12:00Z yields 0 items and filteredBy.series_span = 1', async () => {
    const net = netWithIcs('lift-current.ics');
    const r = await adapter.fetch(ctx(net, new Date('2026-09-20T12:00:00Z')));
    expect(r.status).toBe('ok');
    expect(r.items).toHaveLength(0);
    expect(r.filteredBy).toEqual({ series_span: 1 });
  });
});

describe('AC-LW-03 lift-mixed.ics', () => {
  it('filters and keeps expected items at now = 2026-12-02T12:00Z', async () => {
    const net = netWithIcs('lift-mixed.ics');
    const r = await adapter.fetch(ctx(net, new Date('2026-12-02T12:00:00Z')));
    expect(r.status).toBe('ok');
    expect(r.items.map((i) => [i.externalKey, i.startsAt, i.title]).sort()).toEqual([
      ['lw-a-learning-lunch#', '2026-12-09T20:00:00Z', 'Sample Learning Lunch'],
      ['lw-f-seven-day#', '2026-12-12T18:00:00Z', 'Sample Seven Day Intensive'],
      ['lw-g-location#', '2026-12-13T20:00:00Z', 'Sample Offsite Talk'],
      ['lw-h-no-separator#', '2026-12-14T20:00:00Z', 'May 2024 Sample Recap'],
      ['lw-i-short-tail#', '2026-12-15T20:00:00Z', 'Dec 9 -'],
      ['lw-j-decision#', '2026-12-16T20:00:00Z', 'Decision 12 - Sample Budget'],
      ['lw-k-colon-time#', '2026-12-17T01:30:00Z', 'May 5:30 Sample Show'],
    ]);
    expect(r.filteredBy).toEqual({ members_only: 3, private: 1, series_span: 1 });
    const lunch = r.items.find((i) => i.externalKey.startsWith('lw-a-learning-lunch'))!;
    expect(lunch.venueName).toBe('Lift Workspace');
    expect(lunch.address).toBe('10266 Truckee Airport Rd Suite C, Truckee, CA 96161');
    expect(lunch.town).toBe('Truckee');
    expect(lunch.url).toBe('https://members.liftworkspace.com/events/sample-learning-lunch');
    const offsite = r.items.find((i) => i.externalKey.startsWith('lw-g-location'))!;
    expect(offsite.venueName).toBe('Sample Hall');
    expect(offsite.address).toBe('1 Example St, Truckee, CA');
  });
});

describe('AC-LW-03 r2 review fixes (lift-edge.ics)', () => {
  it('sticky UID drops, screened overrides, CONFIDENTIAL, all-day and DURATION spans, range prefix, folded URL', async () => {
    const net = netWithIcs('lift-edge.ics');
    const r = await adapter.fetch(ctx(net, new Date('2026-12-02T12:00:00Z')));
    expect(r.status).toBe('ok');
    expect(r.items.map((i) => [i.externalKey, i.startsAt, i.title]).sort()).toEqual([
      ['lw-r-range#', '2026-12-14T18:00:00Z', 'Sample Retreat'],
      ['lw-s-pipe-time#', '2026-12-15T18:00:00Z', 'Mar 3 | 5pm'],
    ]);
    // lw-m-dup: 2 entries, lw-n-weekly: 3 occurrences (members override) -> 5 members_only; lw-o -> private; lw-p, lw-q -> series_span
    expect(r.filteredBy).toEqual({ members_only: 5, private: 1, series_span: 2 });
    expect(r.filtered).toBe(8);
    expect(r.items.some((i) => /Mixer|Weekly/.test(i.title))).toBe(false);
    const retreat = r.items.find((i) => i.externalKey === 'lw-r-range#')!;
    expect(retreat.url).toBe('https://members.liftworkspace.com/events/14-dec-2026-sample-retreat-with-a-long-folded-slug');
  });
});

describe('AC-LW-04 fetch contract', () => {
  const now = new Date('2026-12-02T12:00:00Z');
  it('exactly one conditional feed GET to icsUrl', async () => {
    const net = netWithIcs('lift-current.ics');
    await adapter.fetch(ctx(net, now));
    expect(net.calls).toEqual([{ url: ICS_URL, kind: 'feed', conditional: true }]);
  });
  it('304 -> not_modified, no items', async () => {
    const net = fakePolite(() => ({ status: 304, notModified: true }));
    const r = await adapter.fetch(ctx(net, now));
    expect(r).toMatchObject({ status: 'not_modified', items: [] });
  });
  it('404 -> http_error, no items', async () => {
    const net = fakePolite(() => ({ status: 404, body: 'nf' }));
    const r = await adapter.fetch(ctx(net, now));
    expect(r).toMatchObject({ status: 'http_error', httpStatus: 404, items: [] });
  });
});

describe('AC-LW-05 identity', () => {
  it('adapter family and version', () => {
    expect(adapter.family).toBe('ics_proximity');
    expect(adapter.version).toBe('ics_proximity.1');
  });
});