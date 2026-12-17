// AC-R1b-07
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const join_ = (p: string) => join(process.cwd(), p);
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { VibeEvent } from '@/lib/data/types';
import { mainList } from '@/lib/lists';
import EventGlyph from './EventGlyph';
import { EventRow, shortVenue } from './EventRow';
import { rowSchedule } from './when';

const TZ = 'America/Los_Angeles';
const base = {
  id: 'a', slug: 'a', title: 'Example Event', summary: '', startsAt: '2026-10-16T01:00:00Z', endsAt: null, allDay: false, startDate: null, endDate: null,
  timeKnown: true, venue: 'Example Ale Works - Example Public House', address: null, town: 'Truckee', area: 'truckee', lat: null, lng: null, categories: ['music'],
  priceKind: 'unknown', priceMin: null, priceMax: null, age: 'unknown', featured: false, url: null, ticketUrl: null, sources: [],
} as VibeEvent;
const html = (o: Partial<VibeEvent>) => renderToStaticMarkup(createElement(EventRow, { e: { ...base, ...o }, tz: TZ, onOpen: () => {} })).replace(/<!-- -->/g, '').replace(/&#x27;/g, "'");

describe('AC-R1b-07 EventRow', () => {
  it('does not embed organizer-submitted photos (detail surfaces load them lazily)', () => {
    expect(html(base)).not.toMatch(/org-photo|org-media|event-media/);
  });
  it('keeps a 70-character title unchanged', () => {
    const t = 'Example Harvest Supper with Live Music, Dancing and a Silent Auction!!'.slice(0, 70);
    expect(t).toHaveLength(70);
    expect(html({ title: t })).toContain(`<strong>${t}</strong>`);
  });
  it('shortVenue is the text before the first " - "', () => {
    expect(shortVenue('Example Ale Works - Example Public House')).toBe('Example Ale Works');
    expect(shortVenue('Plain Venue')).toBe('Plain Venue');
    expect(shortVenue(null)).toBe('');
  });
  it('tags', () => {
    const free = html({ priceKind: 'free' });
    expect(free.match(/>Free</g)).toHaveLength(1);
    expect(free).toContain('<span class="tg free">Free</span>');
    expect(html({ age: '21_plus' })).toContain('>21+</span>');
    expect(html({ age: '18_plus' })).toContain('>18+</span>');
    expect(html({ area: 'reno_carson' })).toContain('>Worth the drive</span>');
    const none = html({});
    for (const t of ['>Free<', '>21+<', '>18+<', 'Worth the drive']) expect(none).not.toContain(t);
  });
  it.each([
    ['paid', 15, 15, '$15'],
    ['paid', 12.5, 25, '$12.50–$25'],
    ['paid', 0, 25, '$0–$25'],
    ['paid', 5, null, '$5'],
    ['paid', null, 7, '$7'],
    ['donation', null, null, 'By donation'],
  ] as const)('renders the known %s cost (%s, %s) in the link text', (priceKind, priceMin, priceMax, label) => {
    expect(html({ priceKind, priceMin, priceMax })).toContain(`<span class="price">${label}</span>`);
  });
  it('leaves the cost blank for unknown prices and paid events without an amount', () => {
    for (const priceKind of ['unknown', 'paid'] as const) {
      const h = html({ priceKind });
      expect(h).not.toContain('class="price"');
      expect(h).not.toContain('>Paid<');
    }
  });
  it('the accessible name is the visible text (label-in-name), plus a hidden date and age words', () => {
    const h = html({ age: '18_plus' });
    expect(h).not.toContain('aria-label');
    expect(h.indexOf('Example Event')).toBeGreaterThan(-1);
    expect(h).toMatch(/<span class="sr-only">[^<]*18 and over<\/span>/);
    expect(html({ age: '21_plus' })).toMatch(/<span class="sr-only">[^<]*21 and over<\/span>/);
    expect(h.indexOf('class="t"')).toBeLessThan(h.indexOf('class="sr-only"'));
  });
  it('AC-SEO-S4-02 is an anchor to the event page, with the short venue and town', () => {
    const h = html({ slug: 'example-event-99' });
    expect(h).toMatch(/^<a class="drow" href="\/e\/example-event-99\/"/);
    expect(h).toContain('Example Ale Works');
    expect(h).not.toContain('Example Public House');
    expect(h).toContain('Truckee');
  });
  it('glyph tone-other by default; tone-music when passed', () => {
    expect(html({})).toContain('class="glyph dsk tone-other"');
    expect(renderToStaticMarkup(createElement(EventRow, { e: base, tz: TZ, tone: 'music', onOpen: () => {} }))).toContain('tone-music');
  });
});

describe('AC-B3A-09 sentinel-free render', () => {
  const bad = ['SENTINEL', 'sentinel@example.test', 'sentinel%40example.test', '530-555-0142', 'img.example.test'];
  const clean = { ...base, title: 'Chalet Dinner', venue: 'Alpine Base Area', town: 'Olympic Valley', url: 'https://www.palisadestahoe.com/events/x' };
  it('EventRow markup contains none of the per-field sentinels', () => {
    const h = html(clean);
    for (const s of bad) expect(h).not.toContain(s);
  });
});

describe('Calendar row schedule', () => {
  it('shows the meridiem for each endpoint, including times within the same half-day', () => {
    expect(rowSchedule({ ...base, endsAt: '2026-10-16T03:30:00Z' }, TZ)).toMatchObject({ start: '6 pm', end: '8:30 pm' });
    expect(html({ endsAt: '2026-10-16T03:30:00Z' })).toContain('8:30\u00a0pm');
  });
  it('uses the stored date bounds for a long timed event without predicting recurring sessions', () => {
    const e = { ...base, startsAt: '2026-11-04T22:30:00Z', endsAt: '2026-12-19T01:00:00Z' };
    expect(rowSchedule(e, TZ)).toEqual({ start: 'Nov 4', end: 'Dec 18' });
    expect(html(e)).not.toMatch(/nightly/);
  });
  it('distinguishes unknown times, all-day exclusive ends and overnight events', () => {
    expect(rowSchedule({ ...base, timeKnown: false }, TZ).start).toBe('Time not listed');
    expect(rowSchedule({ ...base, allDay: true, startDate: '2026-10-15', endDate: '2026-10-18' }, TZ)).toEqual({ start: 'All day', note: 'Oct 15 – Oct 17' });
    expect(rowSchedule({ ...base, endsAt: '2026-10-16T08:00:00Z' }, TZ)).toEqual({ start: '6 pm', end: '1 am', note: 'Ends Fri, Oct 16' });
    expect(rowSchedule({ ...base, endsAt: '2026-10-16T07:00:00Z' }, TZ)).toEqual({ start: '6 pm', end: 'midnight' });
    expect(rowSchedule({ ...base, endsAt: '2026-10-17T07:00:00Z' }, TZ)).toEqual({ start: 'Oct 15', end: 'Oct 16' });
    expect(rowSchedule({ ...base, endsAt: '2026-10-17T07:01:00Z' }, TZ)).toEqual({ start: 'Oct 15', end: 'Oct 17' });
  });
  it('keeps street addresses in the details, even when a feed has appended the street to its venue', () => {
    const mixed = html({ venue: 'Example Restaurant 10142 Rue Hilltop', town: null, address: 'Truckee, CA' });
    expect(mixed).toContain('Example Restaurant');
    expect(mixed).toContain('Truckee');
    expect(mixed).not.toMatch(/10142|Hilltop/);
    expect(html({ venue: '980 Incline Way', address: '980 Incline Way', town: null })).not.toMatch(/980|Incline Way/);
    expect(html({ venue: 'Club 54', address: 'unparseable street', town: null })).toContain('Club 54');
    expect(html({ venue: 'Club 10001', address: null, town: null })).toContain('Club 10001');
    expect(html({ venue: null, address: '980 Incline Way, NV 89451', town: null })).not.toMatch(/980|89451/);
    expect(html({ venue: null, address: 'Some Venue, Elm Street', town: null })).not.toContain('Elm Street');
    expect(html({ venue: '25 Broadway', address: '25 Broadway, Truckee, CA', town: null })).not.toContain('25 Broadway');
  });
  it('keeps the location out of the time column and prints an identical venue and town once', () => {
    expect(html({ venue: 'Truckee', town: 'Truckee' }).match(/Truckee/g)).toHaveLength(1);
    expect(html({ venue: 'Example Hall', town: 'Truckee' })).toMatch(/class="location">Example Hall.*?·\u00a0Truckee/);
  });
});

describe('AC-R1b-07 list.css', () => {
  const css = readFileSync(join(process.cwd(), 'src/components/list/list.css'), 'utf8');
  it('no ellipsis and no line clamp', () => {
    expect(css).not.toContain('text-overflow: ellipsis');
    expect(css).not.toContain('text-overflow:ellipsis');
    expect(css).not.toContain('-webkit-line-clamp');
  });
});

describe('R1b-1 #6 list.css is on tokens', () => {
  const css = readFileSync(join(process.cwd(), 'src/components/list/list.css'), 'utf8');
  it('no raw px font sizes and no px radii', () => {
    expect(css.match(/font-size:\s*\d[\d.]*px/g) ?? []).toEqual([]);
    expect(css.match(/border-radius:\s*\d[\d.]*px/g) ?? []).toEqual([]);
  });
});

describe('AC-R1c-CO6 tile corner radius', () => {
  const css = readFileSync(join(process.cwd(), 'src/components/list/list.css'), 'utf8');
  it('desktop tiles are square; phone tiles use radius-sm', () => {
    const desk = css.slice(css.indexOf('/* List index: desktop */'));
    expect(/\.tile\{[^}]*\}/.exec(desk)![0]).toContain('border-radius:0');
    expect(css).toMatch(/@media \(max-width:759px\)[\s\S]*\.tile\{[^}]*border-radius:var\(--radius-sm\)/);
  });
});

describe('AC-B3B-19 B3b sentinel render', () => {
  // The golden payload is the batch the real runner submits for the contaminated fixture and the payload pgTAP 41 stores
  // (htmlSquarespace.test.ts); every item is rendered with every one of its fields, no hand-written stand-in.
  const golden = JSON.parse(readFileSync(join_('ingest/fixtures/squarespace/golden-payload.json'), 'utf8')) as Record<string, unknown>[];
  const asEvent = (g: Record<string, unknown>, i: number): Partial<VibeEvent> => ({
    id: `golden-${i}`, slug: `golden-${i}`, title: g.title as string, startsAt: g.startsAt as string, endsAt: (g.endsAt as string) ?? null,
    allDay: g.allDay as boolean, startDate: (g.startDate as string) ?? null, endDate: (g.endDate as string) ?? null, timeKnown: g.timeKnown as boolean,
    venue: g.venueName as string, address: g.address as string, town: g.town as string, lat: (g.lat as number) ?? null, lng: (g.lng as number) ?? null,
    url: g.url as string, categories: g.categoriesHint as string[], priceKind: g.priceKind as VibeEvent['priceKind'], age: g.age as VibeEvent['age'],
    sources: ['North Lake Tahoe SnowFest'],
  });

  it('EventRow markup of every golden item omits every sentinel token', () => {
    expect(golden.length).toBe(2);
    for (const [i, g] of golden.entries()) {
      const h = html(asEvent(g, i));
      for (const bad of ['SENTINEL', 'sentinel@example.test', 'sentinel%40example.test', '530-555-0142', 'img.example.test', 'SYNTHETIC']) expect(h).not.toContain(bad);
      expect(h).toContain(g.title as string);
      expect(h).toContain(shortVenue(g.venueName as string));
    }
  });
});

describe('AC-M1-133 (r4) Members only badge', () => {
  it('renders next to the other tags when categories include members-only, and not otherwise', () => {
    const on = html({ categories: ['food-drink', 'members-only'], priceKind: 'free' });
    expect(on).toContain('<span class="tg members">Members only</span>');
    expect(on.indexOf('tg free')).toBeLessThan(on.indexOf('tg members'));
    expect(html({ categories: ['food-drink'] })).not.toContain('Members only');
  });
});

describe('AC14 (#192) the row glyph is the main list glyph', () => {
  const glyphSvg = (glyph: string | null, cats: string[] = []) => renderToStaticMarkup(createElement(EventGlyph, { categories: cats, glyph }));
  const row = (o: Partial<VibeEvent>) => {
    const e = { ...base, ...o } as VibeEvent;
    return renderToStaticMarkup(createElement(EventRow, { e, tz: TZ, tone: mainList(e) ?? 'other', onOpen: () => {} })).replace(/<!-- -->/g, '');
  };
  it('line dance {food-drink, arts, nightlife} 21+: the arts glyph, tone-art', () => {
    const h = row({ categories: ['food-drink', 'arts', 'nightlife'], age: '21_plus' });
    expect(h).toContain('class="glyph dsk tone-art"');
    expect(h).toContain(glyphSvg('arts'));
    expect(h).not.toContain(glyphSvg('food-drink'));
  });
  it('pancake breakfast {food-drink, outdoors, family, kids, learning}: the family glyph, tone-kids', () => {
    const h = row({ categories: ['food-drink', 'outdoors', 'family', 'kids', 'learning'] });
    expect(h).toContain('class="glyph dsk tone-kids"');
    expect(h).toContain(glyphSvg('family'));
    expect(h).not.toContain(glyphSvg('food-drink'));
    expect(h).not.toContain(glyphSvg('outdoors'));
  });
  it('a band at a bar {music, food-drink}: the music glyph, tone-music', () => {
    const h = row({ categories: ['food-drink', 'music'] });
    expect(h).toContain('class="glyph dsk tone-music"');
    expect(h).toContain(glyphSvg('music'));
  });
  it('{community}: the community glyph (fallback), tone-other', () => {
    const h = row({ categories: ['community'] });
    expect(h).toContain('class="glyph dsk tone-other"');
    expect(h).toContain(glyphSvg(null, ['community']));
  });
});
