// AC-R1b-01, 02: the lists config (W6 SSOT) and its counts on the visual fixture.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { VibeEvent } from '@/lib/data/types';
import { LISTS, ROW_TONE_ORDER, countLists, listBySlug, rowList } from './lists';

const ev = (o: Partial<VibeEvent>): VibeEvent => ({ id: 'x', slug: 'x', title: 't', categories: [], age: 'unknown', ...o }) as VibeEvent;
const inList = (slug: string, o: Partial<VibeEvent>) => listBySlug(slug)!.match(ev(o));

describe('AC-R1b-01 LISTS', () => {
  it('has the 8 slugs, paths, labels and titles in order', () => {
    expect(LISTS.map((l) => [l.slug, l.path, l.label, l.title])).toEqual([
      ['all', '/', 'All', ''],
      ['art', '/art/', 'Art', 'Art around Truckee'],
      ['music', '/music/', 'Music', 'Music around Truckee'],
      ['21-plus', '/21-plus/', '21+', '21+ around Truckee'],
      ['kids', '/kids/', 'Kids', "Kids' events around Truckee"],
      ['family', '/family/', 'Family friendly', 'Family friendly around Truckee'],
      ['outdoors', '/outdoors/', 'Outdoors', 'Outdoors around Truckee'],
      ['food-drink', '/food-drink/', 'Food & drink', 'Food & drink around Truckee'],
    ]);
  });
  it('every list has a lede; every list is ready (AC-K-40, Kids live)', () => {
    for (const l of LISTS.slice(1)) expect(l.lede.length, l.slug).toBeGreaterThan(20);
    expect(LISTS.filter((l) => !l.ready).map((l) => l.slug)).toEqual([]);
    expect(listBySlug('kids')!.ready).toBe(true);
  });
  it('glyph keys follow the table', () => {
    expect(LISTS.map((l) => l.glyph)).toEqual([null, 'arts', 'music', 'twentyone', 'family', 'family', 'outdoors', 'food-drink']);
  });
  it('the rules', () => {
    expect(inList('kids', { categories: ['kids'], age: '21_plus' })).toBe(false);
    expect(inList('family', { categories: ['kids'], age: '21_plus' })).toBe(false);
    expect(inList('family', { categories: ['family'], age: '18_plus' })).toBe(false);
    expect(inList('family', { categories: [], age: 'all_ages' })).toBe(true);
    expect(inList('family', { categories: [], age: 'family' })).toBe(true);
    expect(inList('family', { categories: ['kids'], age: 'unknown' })).toBe(true);
    expect(inList('kids', { categories: ['kids'], age: 'unknown' })).toBe(true);
    expect(inList('21-plus', { age: '21_plus' })).toBe(true);
    expect(inList('21-plus', { age: '18_plus' })).toBe(false);
    expect(inList('art', { categories: ['arts', 'music'] })).toBe(true);
    expect(inList('music', { categories: ['arts'] })).toBe(false);
    expect(inList('all', { categories: [] })).toBe(true);
  });
  it('listBySlug returns null for an unknown slug', () => expect(listBySlug('nope')).toBeNull());
});

describe('rowList (RQ2)', () => {
  it('each list alone', () => {
    expect(rowList(ev({ categories: ['arts'] }), 'all')).toBe('art');
    expect(rowList(ev({ categories: ['music'] }), 'all')).toBe('music');
    expect(rowList(ev({ age: '21_plus' }), 'all')).toBe('21-plus');
    expect(rowList(ev({ categories: ['kids'] }), 'all')).toBe('kids');
    expect(rowList(ev({ age: 'all_ages' }), 'all')).toBe('family');
    expect(rowList(ev({ categories: ['outdoors'] }), 'all')).toBe('outdoors');
    expect(rowList(ev({ categories: ['food-drink'] }), 'all')).toBe('food-drink');
  });
  it('overlaps follow ROW_TONE_ORDER', () => {
    expect(rowList(ev({ categories: ['kids', 'music'] }), 'all')).toBe('kids');
    expect(rowList(ev({ age: '21_plus', categories: ['music'] }), 'all')).toBe('21-plus');
    expect(rowList(ev({ categories: ['arts', 'music'] }), 'all')).toBe('art');
    expect(rowList(ev({ categories: ['music', 'food-drink'] }), 'all')).toBe('music');
    expect(rowList(ev({ age: 'all_ages', categories: ['outdoors'] }), 'all')).toBe('outdoors');
  });
  it('active override and fallback', () => {
    expect(rowList(ev({ categories: ['kids', 'music'] }), 'music')).toBe('music');
    expect(rowList(ev({ categories: ['arts'] }), 'music')).toBe('art');
    expect(rowList(ev({ categories: ['community'] }), 'all')).toBeNull();
  });
  it('ROW_TONE_ORDER has 7 distinct non-all slugs', () => {
    expect(ROW_TONE_ORDER).toHaveLength(7);
    expect(new Set(ROW_TONE_ORDER).size).toBe(7);
    expect(ROW_TONE_ORDER).toEqual(['kids', '21-plus', 'art', 'music', 'outdoors', 'food-drink', 'family']);
  });
});

describe('AC-R1b-02 countLists(snapshot-visual)', () => {
  const snap = JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures/snapshot-visual.json'), 'utf8')) as { events: VibeEvent[] };
  it('counts', () => {
    expect(countLists(snap.events)).toEqual({ all: 35, art: 11, music: 10, '21-plus': 2, kids: 0, family: 1, outdoors: 6, 'food-drink': 23 });
  });
});
