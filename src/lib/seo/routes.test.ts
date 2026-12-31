import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSnapshot } from '@/components/list/snapshot';
import { parseManifest } from '../../../scripts/lib/manifest';
import { AREA_MIN } from '@/lib/areas';
import { STATIC_PAGES, areaRoutes, eventRoutes, listRoutes } from './routes';

const ROOT = join(import.meta.dirname, '../../..');
const snap = parseSnapshot(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/snapshot-seo.json'), 'utf8')));
const man = parseManifest(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/event-pages-seo.json'), 'utf8')));
const at = Date.parse('2026-12-04T18:00:00.000Z');

describe('AC-SEO-S2-04 eventRoutes on SEO fixture', () => {
  const base = () => eventRoutes(snap, man, at);

  it('route states match the fixture table', () => {
    const { routes } = base();
    expect(routes.get('example-free-show-aa0001')?.state).toBe('upcoming');
    expect(routes.get('example-ended-show-aa0101')?.state).toBe('ended');
    expect(routes.get('example-cancelled-aa0102')?.state).toBe('cancelled');
    expect(routes.get('example-cancelled-old-aa0103')?.state).toBe('cancelled-ended');
    expect(routes.get('example-market-days-aa0104')?.state).toBe('upcoming');
    expect(routes.get('example-craft-fair-aa0105')?.state).toBe('ended');
  });

  it('example-missing-aa0300 is absent with upcomingMissing 1', () => {
    const { routes, warnings } = base();
    expect(routes.has('example-missing-aa0300')).toBe(false);
    expect(warnings.upcomingMissing).toBe(1);
  });

  it('redirects and redirectDropped', () => {
    const { redirects, warnings } = base();
    expect(redirects).toEqual([{ from: 'example-old-name-aa0201', to: 'example-free-show-aa0001' }]);
    expect(warnings.redirectDropped).toBe(1);
  });

  it('M4 has fromList false, area null, ticketUrl null', () => {
    const r = base().routes.get('example-market-days-aa0104');
    expect(r?.fromList).toBe(false);
    expect(r?.event.area).toBeNull();
    expect(r?.event.ticketUrl).toBeNull();
  });

  it('skips Bad Slug and duplicate slug', () => {
    const m = parseManifest({
      ...JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/event-pages-seo.json'), 'utf8')),
      pageTotal: 3,
      redirectTotal: 0,
      pages: [
        { slug: 'Bad Slug', pageState: 'upcoming' },
        { slug: 'example-free-show-aa0001', pageState: 'upcoming' },
        { slug: 'example-free-show-aa0001', pageState: 'upcoming' },
      ],
      redirects: [],
    });
    const snapMini = { ...snap, events: snap.events.filter((e) => e.slug === 'example-free-show-aa0001') };
    const { routes, warnings } = eventRoutes(snapMini, m, at);
    expect(routes.size).toBe(1);
    expect(warnings.badSlug).toBe(2);
  });
});
describe('AC-SEO-S5-01 listRoutes and areaRoutes on SEO fixture', () => {
  const lists = listRoutes(snap, at);
  const areas = areaRoutes(snap, at);

  it('returns all 7 lists (no All) and all 7 areas', () => {
    expect(lists.map((l) => l.slug)).toEqual(['art', 'music', '21-plus', 'kids', 'family', 'outdoors', 'food-drink']);
    expect(lists.map((l) => l.path)).toEqual(['/art/', '/music/', '/21-plus/', '/kids/', '/family/', '/outdoors/', '/food-drink/']);
    expect(areas.map((a) => a.def.slug)).toEqual([
      'truckee', 'donner-lake', 'tahoe-city-west-shore', 'olympic-valley-northstar', 'kings-beach-north-shore', 'incline-crystal-bay', 'reno-carson',
    ]);
    expect(areas.map((a) => a.path)).toEqual(areas.map((a) => `/area/${a.def.slug}/`));
  });

  it('outdoors and kids have count 0 and are not indexable; the others with events are', () => {
    const by = Object.fromEntries(lists.map((l) => [l.slug, l]));
    expect(by.outdoors).toMatchObject({ count: 0, last: null, indexable: false });
    expect(by.kids).toMatchObject({ count: 0, last: null, indexable: false });
    for (const s of ['art', 'music', '21-plus', 'family', 'food-drink']) {
      expect(by[s].count, s).toBeGreaterThanOrEqual(1);
      expect(by[s].indexable, s).toBe(true);
      expect(by[s].last, s).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('truckee has >= AREA_MIN and is indexable; incline-crystal-bay has 1 and is not', () => {
    const by = Object.fromEntries(areas.map((a) => [a.def.slug, a]));
    expect(by.truckee.count).toBeGreaterThanOrEqual(AREA_MIN);
    expect(by.truckee.indexable).toBe(true);
    expect(by['incline-crystal-bay']).toMatchObject({ count: 1, indexable: false });
    for (const a of areas.filter((x) => x.def.slug !== 'truckee')) expect(a.indexable, a.def.slug).toBe(false);
  });

  it('counts only events still on at build time (ended rows never count)', () => {
    const ended = { ...snap.events[0], id: 'x-ended', slug: 'x-ended', startsAt: '2026-11-01T18:00:00.000Z', endsAt: null, area: 'truckee' as const, categories: ['music'] };
    const more = { ...snap, events: [...snap.events, ended] };
    expect(listRoutes(more, at).find((l) => l.slug === 'music')!.count).toBe(lists.find((l) => l.slug === 'music')!.count);
    expect(areaRoutes(more, at)[0].count).toBe(areas[0].count);
  });

  it('STATIC_PAGES lists the static pages', () => {
    expect([...STATIC_PAGES]).toEqual(['/', '/about/', '/sources/', '/submit/', '/bot/', '/privacy/', '/developers/']);
  });
});
