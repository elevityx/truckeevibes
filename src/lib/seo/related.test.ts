import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSnapshot } from '@/components/list/snapshot';
import { parseManifest } from '../../../scripts/lib/manifest';
import { eventRoutes } from './routes';
import { related } from './related';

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
});