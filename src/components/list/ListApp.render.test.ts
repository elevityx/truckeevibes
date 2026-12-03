// AC-M1-75 (b, e) and AC-R1b-04: the server render of the list already has the snapshot rows, the tiles, and useClock's first render uses the given time.
// effects do not run in renderToString, so the live read is pending by construction.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { VibeEvent } from '@/lib/data/types';

vi.mock('@/config/public-env', () => ({ supabaseConfigured: () => true, publicEnv: { siteUrl: 'https://truckeevibes.com' } }));
vi.mock('@/lib/data/public', () => ({ listEventsWithMeta: () => new Promise(() => {}) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => createElement('a', { href, ...rest }, children as never),
}));

import { parseSnapshot } from '@/components/list/snapshot';
import { firstPaint } from '@/lib/data/firstPaint';
import { useClock } from '@/lib/time/useClock';
import ListApp from './ListApp';

const row = {
  id: '00000000-0000-4000-8000-0000000000a1', slug: 'snapshot-static-sentinel', title: 'SNAPSHOT-STATIC-SENTINEL', summary: 's',
  startsAt: '2026-11-06T02:00:00.000Z', endsAt: null, allDay: false, startDate: null, endDate: null, timeKnown: true,
  venue: 'Example Hall', address: '1 Example St, Truckee, CA 96161', town: 'Truckee', area: 'truckee', lat: null, lng: null,
  categories: ['music'], priceKind: 'free', priceMin: null, priceMax: null, age: 'all_ages', featured: false,
  url: 'https://example.org/x', ticketUrl: null, sources: ['Example Source'],
} as VibeEvent;

const props = (snapshot: { builtAt: string | null; events: VibeEvent[] }) => {
  const fp = firstPaint({ ...snapshot, sources: [] }, 'all');
  return { list: 'all' as const, ...fp, picks: [] };
};

describe('AC-M1-75 (b) ListApp server render', () => {
  it('has the snapshot row and not the loading copy while the live call is pending', () => {
    const html = renderToString(createElement(ListApp, props({ builtAt: '2026-11-05T18:00:00.000Z', events: [row] })));
    expect(html).toContain('SNAPSHOT-STATIC-SENTINEL');
    expect(html).not.toContain('Checking');
  });
  it('an empty snapshot with the live call pending still shows the loading state', () => {
    const html = renderToString(createElement(ListApp, props({ builtAt: null, events: [] })));
    expect(html).toContain('Checking');
  });
});

describe('AC-R1b-04 tiles', () => {
  const snap = parseSnapshot(JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures/snapshot-visual.json'), 'utf8')));
  const html = renderToString(createElement(ListApp, { list: 'all', ...firstPaint(snap, 'all'), picks: [] })).replace(/<!-- -->/g, '');
  // SEO S5 (LIST_ROUTES_LIVE): the tiles are a <nav aria-label="Lists"> of links to each list page.
  const nav = /<nav[^>]*aria-label="Lists"[^>]*>(.*?)<\/nav>/.exec(html)![1];
  const tiles = [...nav.matchAll(/<(button|a)\b[^>]*class="tile[^"]*"[^>]*>.*?<\/\1>/g)].map((m) => m[0]);
  it('8 tiles in LISTS order, all anchors with each list path', () => {
    expect(tiles).toHaveLength(8);
    expect(tiles.every((t) => t.startsWith('<a '))).toBe(true);
    expect(tiles.map((t) => /href="([^"]*)"/.exec(t)![1])).toEqual(['/', '/art/', '/music/', '/21-plus/', '/kids/', '/family/', '/outdoors/', '/food-drink/']);
    const labels = tiles.map((t) => /<span class="lb">([^<]*)<\/span>/.exec(t)![1]);
    expect(labels).toEqual(['All', 'Art', 'Music', '21+', 'Kids', 'Family friendly', 'Outdoors', 'Food & drink'].map((l) => l.replace('&', '&amp;')));
  });
  it('AC-K-40: the Kids tile shows its count and no tile says Soon', () => {
    const kids = tiles[4];
    expect(kids).not.toContain('Soon');
    expect(kids.replace(/<[^>]*>/g, '')).toMatch(/\d/);
    for (const t of tiles) expect(t).not.toContain('Soon');
    expect(kids).not.toContain('aria-disabled');
  });
  it('aria-current="page" on All only, and no aria-pressed', () => {
    expect(tiles[0]).toContain('aria-current="page"');
    for (const t of tiles.slice(1)) expect(t).not.toContain('aria-current');
    for (const t of tiles) expect(t).not.toContain('aria-pressed');
  });
  it('counts', () => {
    expect(tiles.map((t) => /<span class="n">([^<]*)<\/span>/.exec(t)![1])).toEqual(['35', '11', '10', '2', '0', '1', '6', '23']);
  });
  it('AC-S3-08/10 Pick a list label, ListIcon glyphs with per-list ink and 2.2 stroke', () => {
    expect(html).toContain('<p class="tiles-lbl">Pick a list</p>');
    const slugs = ['all', 'art', 'music', '21-plus', 'kids', 'family', 'outdoors', 'food-drink'] as const;
    for (let i = 0; i < slugs.length; i++) {
      expect(tiles[i]).toContain(`glyph ink-${slugs[i]}`);
      expect(tiles[i]).toMatch(/stroke-width="2\.2"/);
    }
  });
});

describe('AC-R1b-14 empty snapshot render', () => {
  const html = renderToString(createElement(ListApp, { ...props({ builtAt: '2026-10-15T13:04:00Z', events: [] }), list: 'all' })).replace(/<!-- -->/g, '');
  it('no "0 local calendars", no zero tile or rail counts, no zero hero numbers', () => {
    expect(html).not.toMatch(/(^|\D)0 local calendars/);
    expect(html).not.toMatch(/<span class="n">0<\/span>/);
    expect(html).not.toContain('0 things');
  });
  it('the tiles are a nav of links (r2.1, recheck SP6)', () => {
    const nav = /<nav[^>]*aria-label="Lists"[^>]*>(.*?)<\/nav>/.exec(html);
    expect(nav).not.toBeNull();
    expect([...nav![1].matchAll(/<a\b[^>]*class="tile[^"]*"/g)]).toHaveLength(8);
  });
});

describe('AC-M1-75 (e) useClock first render', () => {
  it('prints the given initial time', () => {
    const T = Date.parse('2026-11-05T18:00:00.000Z');
    const Probe = () => createElement('span', null, `now=${useClock(60_000, T)}`);
    expect(renderToString(createElement(Probe))).toContain(`now=${T}`);
  });
});

describe('AC-R1c-09 picks in the render', async () => {
  const { loadPicks } = await import('@/lib/picks');
  const snap = parseSnapshot(JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures/snapshot-visual.json'), 'utf8')));
  const file = JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures/picks-visual.json'), 'utf8'));
  const picks = loadPicks(file, snap.events, () => {});
  const html = (p: typeof picks) =>
    renderToString(createElement(ListApp, { list: 'all', ...firstPaint(snap, 'all'), picks: p })).replace(/<!-- -->/g, '');
  // S4: rows are <a class="drow" href="/e/<slug>/"> (plain click still opens the sheet).
  const rows = (h: string) => [...h.matchAll(/<a class="drow[^"]*" href="\/e\/[^"]+\/"[^>]*>.*?<\/a>/g)].map((m) => m[0]);

  it('the fixture has three picks inside the week', () => expect(picks).toHaveLength(3));
  it('a picked event\'s row carries the Our pick tag and the aspen class; an unpicked row carries neither', () => {
    const h = html(picks);
    const r = rows(h);
    const picked = r.filter((x) => x.startsWith('<a class="drow pick"'));
    expect(picked).toHaveLength(3);
    for (const x of picked) expect(x).toContain('<span class="tg pick">Our pick</span>');
    const plain = r.filter((x) => !x.startsWith('<a class="drow pick"'));
    expect(plain.length).toBeGreaterThan(0);
    for (const x of plain) expect(x).not.toContain('Our pick');
  });
  it('3 picks: the row shows its heading and three cards; the cards open the sheet by id', () => {
    const h = html(picks);
    expect(h).toContain('Three a week, from the local who keeps this list.');
    expect(h.match(/class="card pick"/g)).toHaveLength(3);
  });
  it('Amendment H1: the Music lede names the Our pick tag only while picks are on (its hidden height copy is on every page)', () => {
    expect(html(picks)).toContain('with the facts and a link to the organizer. The ones we would go to wear the Our pick tag.');
    expect(html([])).toContain('Live sets, open mics and bluegrass nights, with the facts and a link to the organizer.');
  });
  it('no picks (the owner veto): no Our picks text and no pick tag anywhere', () => {
    const h = html([]);
    expect(h).not.toContain('Our pick');
    expect(h).not.toContain('class="card pick"');
  });
});
