// AC-R1b-05: the desktop rail on the visual fixture.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseSnapshot } from '@/components/list/snapshot';
import { firstPaint } from '@/lib/data/firstPaint';
import { EMPTY_FILTERS } from '@/lib/filters/state';
import Rail from './Rail';

const snap = parseSnapshot(JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures/snapshot-visual.json'), 'utf8')));
const { counts } = firstPaint(snap, 'all');
const render = (filters = EMPTY_FILTERS, areas = true, known = true) =>
  renderToStaticMarkup(createElement(Rail, { counts: known ? counts : null, filters, areas, onChange: () => {}, onClear: () => {} }));
const items = (html: string) => [...html.matchAll(/<li>(.*?)<\/li>/g)].map((match) =>
  match[1].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim());

describe('AC-R1b-05 Rail', () => {
  it('opens Area and sorts available towns from most to fewest events', () => {
    const html = render();
    expect(items(html)).toEqual(['Truckee 22', 'Incline & Crystal Bay 13']);
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(2);
    expect(html).toContain('All kinds');
    expect(html).toContain('Any event');
  });
  it('retains removals for selected areas with zero matches', () => {
    const html = render({ ...EMPTY_FILTERS, areas: ['truckee', 'donner_lake'] });
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toContain('Truckee, Donner Lake');
    expect(html).toContain('Remove Donner Lake');
    expect(items(html)).not.toContain('Donner Lake 0');
  });
  it('opens Kind first on scoped area pages and hides zero choices', () => {
    const html = render(EMPTY_FILTERS, false);
    expect(html).not.toContain('All areas');
    expect(items(html).slice(0, 4)).toEqual(['Food & drink 23', 'Nightlife 22', 'Arts 11', 'Music 10']);
    expect(items(html)).not.toContain('Family 0');
  });
  it('retains all area choices with incomplete counts', () => {
    const html = render(EMPTY_FILTERS, true, false);
    expect(items(html)).toHaveLength(7);
    expect(items(html)[0]).toBe('Truckee');
    expect(items(html)).toContain('Donner Lake');
  });
  it('keeps the land acknowledgement in the rail', () => {
    const html = render();
    expect(html).toContain('Truckee sits on the ancestral homeland of the Washoe (Wašiw) people.');
    expect(html).not.toContain('Calendars we read');
  });
});
