// SEO S8 (Review_SEO_S8): server render of the home proof links and of the `when` mode chrome, against A3-5/A3-9 for list mode.
// Effects do not run in renderToString, so the live read is pending and "now" is the build time (useClock's first render).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { VibeEvent } from '@/lib/data/types';

vi.mock('@/config/public-env', () => ({ supabaseConfigured: () => true, publicEnv: { siteUrl: 'https://truckeevibes.com' } }));
vi.mock('@/lib/data/public', () => ({ listEventsWithMeta: () => new Promise(() => {}) }));

import { parseSnapshot } from '@/components/list/snapshot';
import Hero, { heroProof } from '@/components/home/Hero';
import { firstPaint } from '@/lib/data/firstPaint';
import { LISTS } from '@/lib/lists';
import ListApp from './ListApp';

const clean = (h: string) => h.replace(/<!-- -->/g, '');
const text = (h: string) => h.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&');
const proofP = (h: string, cls: 'dsk' | 'phn') => [...h.matchAll(new RegExp(`<p class="proof ${cls}">(.*?)</p>`, 'g'))].map((m) => m[1]);

describe('AC-SEO-S8-06 home proof line links (server render)', () => {
  const snap = parseSnapshot(JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures/snapshot-visual.json'), 'utf8')));
  const fp = firstPaint(snap, 'all');
  const now = Date.parse(snap.builtAt!);
  const render = (hero: typeof fp.counts.hero) =>
    clean(
      renderToString(
        createElement(Hero, { now, list: LISTS[0], listCount: 0, listLast: null, hero, activeSources: 4, picksOn: false, ghosts: true }),
      ),
    );

  it('the visible proof text equals heroProof for desktop and phone (phone has no "through" date)', () => {
    const h = render(fp.counts.hero);
    const cur = /<div class="hero-cur">(.*?)<\/div>/.exec(h)![1];
    expect(text(proofP(cur, 'dsk')[0])).toBe(heroProof(fp.counts.hero!, 4, 'desktop'));
    expect(text(proofP(cur, 'phn')[0])).toBe(heroProof(fp.counts.hero!, 4, 'phone'));
  });

  it('both counts link the when pages in the current head; ghost copies hold no anchors', () => {
    const h = render(fp.counts.hero);
    const cur = /<div class="hero-cur">(.*?)<\/div>/.exec(h)![1];
    for (const cls of ['dsk', 'phn'] as const) {
      const p = proofP(cur, cls)[0];
      expect(p).toMatch(/<a href="\/this-week\/">9 things in (the next )?7 days<\/a>/);
      expect(p).toContain('<a href="/this-weekend/">5 this weekend</a>');
    }
    const ghosts = [...h.matchAll(/<div class="hero-ghost" aria-hidden="true">(.*?)<\/div>/g)].map((m) => m[1]).join('');
    expect(ghosts).not.toContain('<a ');
    expect(h.match(/href="\/this-week\/"/g)).toHaveLength(2);
  });

  it('a count of 0 is plain text (no link)', () => {
    const h = render({ n7: 0, nw: 0, total: 3, lastStart: '2026-11-11' });
    expect(h).not.toContain('/this-week/');
    expect(h).not.toContain('/this-weekend/');
  });
});

const row = (id: string, startsAt: string): VibeEvent =>
  ({
    id, slug: `when-row-${id.slice(-2)}`, title: `WHEN-ROW-${id.slice(-2)}`, summary: 's', startsAt, endsAt: null, allDay: false,
    startDate: null, endDate: null, timeKnown: true, venue: 'Example Hall', address: '1 Example St, Truckee, CA 96161', town: 'Truckee',
    area: 'truckee', lat: null, lng: null, categories: ['music'], priceKind: 'free', priceMin: null, priceMax: null, age: 'all_ages',
    featured: false, url: 'https://example.org/x', ticketUrl: null, sources: ['Example Source'],
  }) as VibeEvent;

describe('SEO S8 when mode vs list mode (server render)', () => {
  // Built Thu 2026-10-15 08:00 PT. One row on Sat (inside this week and the weekend), one 10 days out (outside both).
  const BUILT = '2026-10-15T15:00:00.000Z';
  const events = [row('00000000-0000-4000-8000-0000000000b1', '2026-10-18T02:00:00.000Z'), row('00000000-0000-4000-8000-0000000000b2', '2026-10-26T02:00:00.000Z')];
  const snapshot = { builtAt: BUILT, events, sources: [] };
  const EMPTY_DAY = 'Nothing listed yet. Organizers:';

  it('list mode with All active keeps the empty-day filler (A3-5: home/list mode, not only home)', () => {
    const h = clean(renderToString(createElement(ListApp, { list: 'all', mode: 'list', ...firstPaint(snapshot, 'all'), picks: [] })));
    expect(h).toContain(EMPTY_DAY);
  });

  it('when mode: window rows only, no empty days, no When pills or button, crumb, tiles without aria-current', () => {
    const h = clean(
      renderToString(
        createElement(ListApp, {
          list: 'all',
          mode: 'when',
          when: '7d',
          whenPage: 'this-week',
          head: { title: 'Truckee events this week', lede: 'x' },
          ...firstPaint(snapshot, 'all', { when: '7d' }),
          picks: [],
        }),
      ),
    );
    expect(h).toContain('WHEN-ROW-b1');
    expect(h).not.toContain('WHEN-ROW-b2');
    expect(h).not.toContain(EMPTY_DAY);
    expect(h).not.toContain('class="when-in"');
    expect(h).not.toContain('whenbtn');
    expect(h).not.toContain('Show Next 7 days');
    const crumb = /<nav[^>]*aria-label="Breadcrumb"[^>]*>(.*?)<\/nav>/.exec(h)![1];
    expect(crumb).toMatch(/<a href="\/">Home<\/a>/);
    expect(text(crumb)).toBe('HomeTruckee events this week'); // the › separator is CSS
    expect(/<nav[^>]*aria-label="Lists"[^>]*>(.*?)<\/nav>/.exec(h)![1]).not.toContain('aria-current');
    expect(h).toContain('Oct 15–21 in Truckee');
  });

  it('when mode with rows loaded but none in the window: the when empty state', () => {
    // The rows the client holds (here the first paint) are outside the window, as after a day rolls over.
    const fp = firstPaint({ builtAt: BUILT, events: [events[1]], sources: [] }, 'all');
    const h = clean(
      renderToString(
        createElement(ListApp, {
          list: 'all',
          mode: 'when',
          when: 'weekend',
          whenPage: 'this-weekend',
          head: { title: 'Truckee events this weekend', lede: 'x' },
          ...fp,
          picks: [],
        }),
      ),
    );
    expect(h).toContain('Nothing listed for Oct 16–18 yet');
    expect(h).toMatch(/<a class="btn" href="\/">See everything coming up<\/a>/);
  });
});
