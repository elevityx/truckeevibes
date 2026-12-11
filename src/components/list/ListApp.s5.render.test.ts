// SEO S5 Amendment 3 (Review_SEO_S5_Grok): the server render of list and area pages. Effects do not run in renderToString, so this is
// the first paint the built HTML carries (the snapshot rows; the live read is pending by construction).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/config/public-env', () => ({ supabaseConfigured: () => true, publicEnv: { siteUrl: 'https://truckeevibes.com' } }));
vi.mock('@/lib/data/public', () => ({ listEventsWithMeta: () => new Promise(() => {}) }));
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, ...rest }: { href: string; children: unknown; prefetch?: boolean }) =>
    createElement('a', { href, ...rest }, children as never),
}));

import FilterControls from '@/components/filters/FilterControls';
import Footer from '@/components/layout/Footer';
import { parseSnapshot } from '@/components/list/snapshot';
import type { Area } from '@/lib/data/types';
import { firstPaint } from '@/lib/data/firstPaint';
import { EMPTY_FILTERS } from '@/lib/filters/state';
import type { ListSlug } from '@/lib/lists';
import ListApp from './ListApp';

const snap = parseSnapshot(JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures/snapshot-visual.json'), 'utf8')));
const clean = (h: string) => h.replace(/<!-- -->/g, '');
const listPage = (slug: Exclude<ListSlug, 'all'>) =>
  clean(renderToString(createElement(ListApp, { list: slug, mode: 'list', ...firstPaint(snap, slug), picks: [] })));
const areaPage = (area: Area, label: string, intro = 'Intro.') =>
  clean(renderToString(createElement(ListApp, { list: 'all', mode: 'area', area, head: { title: `Events in ${label}`, lede: intro }, ...firstPaint(snap, 'all', { area }), picks: [] })));
const homePage = () => clean(renderToString(createElement(ListApp, { list: 'all', ...firstPaint(snap, 'all'), picks: [] })));

/** The visible breadcrumb: its <nav> attributes and the text of each item, with each item's link (or null). */
function crumb(html: string) {
  const m = /<nav([^>]*aria-label="Breadcrumb"[^>]*)><ol class="crumb[^"]*">(.*?)<\/ol><\/nav>/.exec(html);
  if (!m) return null;
  const items = [...m[2].matchAll(/<li>(.*?)<\/li>/g)].map((x) => ({ text: x[1].replace(/<[^>]+>/g, ''), href: /href="([^"]*)"/.exec(x[1])?.[1] ?? null }));
  return { attrs: m[1], items };
}
const tilesOf = (html: string) => [.../<nav[^>]*aria-label="Lists"[^>]*>(.*?)<\/nav>/.exec(html)![1].matchAll(/<a\b[^>]*class="tile[^"]*"[^>]*>/g)].map((x) => x[0]);

describe('A3-1 visible breadcrumb on list and area pages', () => {
  it('/music/: Home › Music above the hero, Home links to /', () => {
    const h = listPage('music');
    const c = crumb(h);
    expect(c).not.toBeNull();
    expect(c!.items).toEqual([
      { text: 'Home', href: '/' },
      { text: 'Music', href: null },
    ]);
    expect(c!.attrs).not.toContain('aria-hidden');
    expect(h.indexOf('aria-label="Breadcrumb"')).toBeLessThan(h.indexOf('class="hero-sec"'));
  });
  it('/area/truckee/: Home › Truckee (no "Areas" middle item)', () => {
    const c = crumb(areaPage('truckee', 'Truckee'));
    expect(c!.items).toEqual([
      { text: 'Home', href: '/' },
      { text: 'Truckee', href: null },
    ]);
  });
  it('home (/) renders no crumb at all', () => {
    expect(homePage()).not.toContain('aria-label="Breadcrumb"');
  });
});

describe('A3-5 area pages never fill empty days', () => {
  it('/area/truckee/ has no "Nothing listed yet" day filler; /music/ (a list) does not either', () => {
    expect(areaPage('truckee', 'Truckee')).not.toContain('Nothing listed yet. Organizers:');
    expect(listPage('music')).not.toContain('Nothing listed yet. Organizers:');
  });
});

describe('A3-6 an empty list or area says it has nothing coming up', () => {
  // The state after the live read: the region's rows are in, and none is on this list or in this area. (The first paint of an empty
  // list embeds no rows, so it shows the loading state until the live read lands.)
  const withRegionRows = (p: Record<string, unknown>) => clean(renderToString(createElement(ListApp, { ...firstPaint(snap, 'all'), picks: [], ...p } as never)));
  it('/kids/ (0 rows): the list empty state with the add-your-calendar link, never "Try clearing a filter"', () => {
    const h = withRegionRows({ list: 'kids', mode: 'list' });
    expect(h).toContain('Nothing on the Kids list yet');
    expect(h).toContain('href="/sources/#add"');
    expect(h).not.toContain('Try clearing a filter');
    expect(h).not.toContain('Nothing matches yet');
  });
  it('/area/donner-lake/ (0 rows): the area empty state', () => {
    const h = withRegionRows({ list: 'all', mode: 'area', area: 'donner_lake', head: { title: 'Events in Donner Lake', lede: 'Intro.' } });
    expect(h).toContain('Nothing listed in Donner Lake yet');
    expect(h).toContain('href="/sources/#add"');
    expect(h).not.toContain('Try clearing a filter');
  });
});

describe('A3-7 area pages mark no tile as the current page', () => {
  it('no aria-current on any tile in area mode; list mode still marks its own tile', () => {
    expect(tilesOf(areaPage('truckee', 'Truckee')).filter((t) => t.includes('aria-current'))).toEqual([]);
    const music = tilesOf(listPage('music'));
    expect(music.filter((t) => t.includes('aria-current="page"'))).toHaveLength(1);
    expect(music[2]).toContain('aria-current="page"');
  });
});

describe('A3-8 the phone filter sheet omits Area on area pages', () => {
  const render = (areas?: boolean) => renderToString(createElement(FilterControls, { state: EMPTY_FILTERS, counts: null, onChange: () => {}, ...(areas === undefined ? {} : { areas }) }));
  it('areas={false}: Kind opens first and the Area control is omitted', () => {
    expect(render(false)).not.toContain('>Area</strong>');
    expect(render(false)).toContain('>Kind</strong>');
    expect(render()).toContain('>Area</strong>');
  });
});

describe('A3-10 the route hero stack class is is-fixed (never Tailwind\'s fixed)', () => {
  it('list and area pages: hero-stack is-fixed; no bare "fixed" class', () => {
    for (const h of [listPage('music'), areaPage('truckee', 'Truckee')]) {
      expect(h).toContain('class="hero-stack is-fixed"');
      expect(h).not.toMatch(/class="(?:[^"]*\s)?fixed(?:\s[^"]*)?"/);
    }
  });
});

describe('A3-2 footer: headed Lists and Areas columns', () => {
  const h = clean(renderToString(createElement(Footer)));
  const nav = /<nav[^>]*aria-label="Lists and areas"[^>]*>(.*?)<\/nav>/.exec(h)?.[1] ?? '';
  const col = (heading: string) => {
    const m = new RegExp(`<h2 class="foot-h">${heading}</h2><ul>(.*?)</ul>`).exec(nav);
    return m ? [...m[1].matchAll(/<li><a href="([^"]*)">([^<]*)<\/a><\/li>/g)].map((x) => [x[1], x[2].replace('&amp;', '&')]) : null;
  };
  it('Lists: the 7 lists in LISTS order', () => {
    expect(col('Lists')).toEqual([
      ['/art/', 'Art'], ['/music/', 'Music'], ['/21-plus/', '21+'], ['/kids/', 'Kids'], ['/family/', 'Family friendly'], ['/outdoors/', 'Outdoors'], ['/food-drink/', 'Food & drink'],
    ]);
  });
  it('Areas: the 7 areas', () => {
    expect(col('Areas')).toEqual([
      ['/area/truckee/', 'Truckee'], ['/area/donner-lake/', 'Donner Lake'], ['/area/tahoe-city-west-shore/', 'Tahoe City & West Shore'],
      ['/area/olympic-valley-northstar/', 'Olympic Valley & Northstar'], ['/area/kings-beach-north-shore/', 'Kings Beach & North Shore'],
      ['/area/incline-crystal-bay/', 'Incline & Crystal Bay'], ['/area/reno-carson/', 'Reno & Carson'],
    ]);
  });
  it('the site links row is the five site links plus Instagram (AC-R1b-CO2)', () => {
    const row = /<nav class="row" aria-label="Footer">(.*?)<\/nav>/.exec(h)?.[1] ?? '';
    expect([...row.matchAll(/href="([^"]*)"/g)].map((x) => x[1])).toEqual(['/sources/', '/about/', '/privacy/', '/sources/#add', '/bot/', 'https://www.instagram.com/truckeevibes/']);
  });
});
