import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSnapshot } from '@/components/list/snapshot';
import { parseManifest } from '../../../scripts/lib/manifest';
import { eventRoutes } from './routes';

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