import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSnapshot } from '@/components/list/snapshot';
import { parseManifest } from '../../../scripts/lib/manifest';
import { eventRoutes } from './routes';
import { related } from './related';
import { interval, REGION_TZ } from '@/lib/filters/predicates';
import { rowList } from '@/lib/lists';
import { localDate } from '@/lib/time/pacific';

const ROOT = join(import.meta.dirname, '../../..');
const snap = parseSnapshot(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/snapshot-seo.json'), 'utf8')));
const man = parseManifest(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/event-pages-seo.json'), 'utf8')));
const at = Date.parse('2026-12-04T18:00:00.000Z');

function routesMap() {
  return eventRoutes(snap, man, at).routes;
}

describe('AC-SEO-S3-05 related', () => {
  it('returns at most 6 rows, never self, only upcoming', () => {
    const all = routesMap();
    const self = all.get('example-free-show-aa0001')!;
    const { rows } = related(self, all, at);
    expect(rows.length).toBeLessThanOrEqual(6);
    expect(rows.every((r) => r.slug !== self.slug)).toBe(true);
    expect(rows.every((r) => r.state === 'upcoming')).toBe(true);
  });

  it('prefers same venue then same day and area, deduped', () => {
    const all = routesMap();
    const self = all.get('example-free-show-aa0001')!;
    const { rows } = related(self, all, at);
    const slugs = rows.map((r) => r.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    const venueFirst = rows.filter((r) => r.event.venue === self.event.venue);
    expect(venueFirst.length).toBeLessThanOrEqual(2);
    for (let i = 0; i < venueFirst.length; i++) {
      expect(rows[i].event.venue).toBe(self.event.venue);
    }
  });

  it('includes list link when rows match first list', () => {
    const all = routesMap();
    const self = all.get('example-free-show-aa0001')!;
    const { list } = related(self, all, at);
    expect(list?.slug).toBe('music');
  });

  it('A2-8: venue bucket (<= 2), then same Pacific day + same area (<= 2), then list rows starting >= max(start, builtAt); why labels line up', () => {
    const all = routesMap();
    const self = all.get('example-free-show-aa0001')!;
    const { rows, why } = related(self, all, at);
    expect(why).toHaveLength(rows.length);
    const dayOf = (r: typeof self) =>
      r.event.allDay && r.event.startDate ? r.event.startDate : localDate(interval(r.event, REGION_TZ)[0], REGION_TZ);
    const [selfStart] = interval(self.event, REGION_TZ);
    const order = { venue: 0, day: 1, list: 2 } as const;
    for (let i = 1; i < why.length; i++) expect(order[why[i]]).toBeGreaterThanOrEqual(order[why[i - 1]]);
    expect(why.filter((w) => w === 'venue').length).toBeLessThanOrEqual(2);
    expect(why.filter((w) => w === 'day').length).toBeLessThanOrEqual(2);
    rows.forEach((r, i) => {
      if (why[i] === 'venue') expect(r.event.venue).toBe(self.event.venue);
      if (why[i] === 'day') {
        expect(r.event.area).toBe(self.event.area);
        expect(dayOf(r)).toBe(dayOf(self));
      }
      if (why[i] === 'list') {
        expect(rowList(r.event, 'all')).toBe('music');
        expect(interval(r.event, REGION_TZ)[0]).toBeGreaterThanOrEqual(Math.max(selfStart, at));
      }
    });
    // The fixture fills each bucket: 2 at Example Hall, 1 the same evening in Truckee (F5), then the July show on Music.
    expect(rows.map((r) => r.slug)).toEqual([
      'example-filler-aa0013',
      'example-filler-aa0014',
      'example-members-aa0005',
      'example-july-show-aa0012',
    ]);
    expect(why).toEqual(['venue', 'venue', 'day', 'list']);
  });

  it('A2-8: list rows start at or after builtAt when the page itself started earlier (ended page)', () => {
    const all = new Map(routesMap());
    const self = all.get('example-ended-show-aa0101')!; // Music, Wed Dec 2 7 pm, before builtAt (Fri Dec 4 10 am)
    const f1 = all.get('example-free-show-aa0001')!;
    // A synthetic upcoming Music row between the page's start and builtAt: must not be offered.
    const between = {
      ...f1,
      slug: 'example-between-zz0001',
      event: { ...f1.event, id: 'zz', slug: 'example-between-zz0001', venue: 'Elsewhere', area: null, startsAt: '2026-12-03T20:00:00.000Z', endsAt: null },
    };
    all.set(between.slug, between);
    const { rows, why } = related(self, all, at);
    expect(rows.map((r) => r.slug)).not.toContain('example-between-zz0001');
    const listRows = rows.filter((_, i) => why[i] === 'list');
    expect(listRows.length).toBeGreaterThan(0);
    for (const r of listRows) expect(interval(r.event, REGION_TZ)[0]).toBeGreaterThanOrEqual(at);
  });
});
