// AC-R1b-01, 02: the lists config (W6 SSOT) and its counts on the visual fixture. #192 (Spec_Food_Drink_S1): AC10-AC13, mainList, mainGlyph, orderedCategories.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { VibeEvent } from '@/lib/data/types';
import { CATEGORY_SORT, LIST_CATEGORY, LISTS, MAIN_ORDER, ROW_TONE_ORDER, countLists, listBySlug, mainGlyph, mainList, orderedCategories, rowList } from './lists';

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

describe('AC13 (#192) rowList is the main list; ROW_TONE_ORDER is the deprecated alias of MAIN_ORDER', () => {
  it('each list alone', () => {
    expect(rowList(ev({ categories: ['arts'] }), 'all')).toBe('art');
    expect(rowList(ev({ categories: ['music'] }), 'all')).toBe('music');
    expect(rowList(ev({ age: '21_plus' }), 'all')).toBe('21-plus');
    expect(rowList(ev({ categories: ['kids'] }), 'all')).toBe('kids');
    expect(rowList(ev({ age: 'all_ages' }), 'all')).toBe('family');
    expect(rowList(ev({ categories: ['outdoors'] }), 'all')).toBe('outdoors');
    expect(rowList(ev({ categories: ['food-drink'] }), 'all')).toBe('food-drink');
  });
  it('overlaps follow MAIN_ORDER: kids, music, art, outdoors, food-drink, family, 21-plus', () => {
    expect(rowList(ev({ categories: ['kids', 'music'] }), 'all')).toBe('kids');
    expect(rowList(ev({ categories: ['arts', 'music'] }), 'all')).toBe('music');
    expect(rowList(ev({ age: '21_plus', categories: ['music'] }), 'all')).toBe('music');
    expect(rowList(ev({ age: '21_plus', categories: ['nightlife'] }), 'all')).toBe('21-plus');
    expect(rowList(ev({ categories: ['music', 'food-drink'] }), 'all')).toBe('music');
    expect(rowList(ev({ age: 'all_ages', categories: ['outdoors'] }), 'all')).toBe('outdoors');
  });
  it('the active list is ignored: rowList(e, active) = mainList(e) for every active', () => {
    for (const e of [ev({ categories: ['kids', 'music'] }), ev({ categories: ['arts', 'music'] }), ev({ categories: ['community'] }), ev({ age: '21_plus', categories: ['music'] })]) {
      for (const active of LISTS.map((l) => l.slug)) expect(rowList(e, active), `${e.categories} on ${active}`).toBe(mainList(e));
    }
    expect(rowList(ev({ categories: ['kids', 'music'] }), 'music')).toBe('kids');
  });
  it('no main is null', () => expect(rowList(ev({ categories: ['community'] }), 'all')).toBeNull());
  it('ROW_TONE_ORDER is the same array contents as MAIN_ORDER', () => expect(ROW_TONE_ORDER).toEqual(MAIN_ORDER));
});

describe('AC11 (#192) MAIN_ORDER, CATEGORY_SORT and the shared main-list cases', () => {
  const cases = JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures/main-list-cases.json'), 'utf8')) as { name: string; categories: string[]; age: string; main: string; matches: string[] }[];
  it('MAIN_ORDER', () => expect(MAIN_ORDER).toEqual(['kids', 'music', 'art', 'outdoors', 'food-drink', 'family', '21-plus']));
  it('the case file has at least 20 rows with unique names', () => {
    expect(cases.length).toBeGreaterThanOrEqual(20);
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
  });
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_n, c) => {
    const e = ev({ categories: c.categories, age: c.age as VibeEvent['age'] });
    expect(mainList(e) ?? 'other').toBe(c.main);
    expect(LISTS.filter((l) => l.slug !== 'all' && l.match(e)).map((l) => l.slug).sort()).toEqual([...c.matches].sort());
    expect(MAIN_ORDER.filter((s) => listBySlug(s)!.match(e))).toEqual(c.matches);
  });
  it('CATEGORY_SORT equals the migration post-image order', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/20261207000150_categories_main.sql'), 'utf8');
    const upd = /update public\.categories c set sort = x\.s from \(values([\s\S]*?)\) x\(slug, s\)/.exec(sql);
    expect(upd, 'the sort update in the migration').not.toBeNull();
    const rows = [...upd![1].matchAll(/\('([a-z-]+)',\s*(\d+)\)/g)].map((m) => [m[1], Number(m[2])] as const);
    expect(rows.map(([slug]) => slug)).toEqual([...CATEGORY_SORT]);
    expect(rows.map(([, n]) => n)).toEqual(rows.map((_, i) => i + 1));
  });
  it('CATEGORY_SORT lists the 15 categories, with the six moved ones first', () => {
    expect(CATEGORY_SORT).toHaveLength(15);
    expect(CATEGORY_SORT.slice(0, 6)).toEqual(['kids', 'music', 'arts', 'outdoors', 'food-drink', 'family']);
  });
  it('LIST_CATEGORY maps the tag-backed lists', () => {
    expect(LIST_CATEGORY).toEqual({ kids: 'kids', music: 'music', art: 'arts', outdoors: 'outdoors', 'food-drink': 'food-drink', family: 'family' });
  });
});

describe('AC12 (#192) the owner examples: one main, the rest secondaries', () => {
  const view = (e: VibeEvent) => ({ main: mainList(e), secondary: MAIN_ORDER.filter((s) => s !== mainList(e) && listBySlug(s)!.match(e)) });
  it('kids art class: main kids; secondaries art, family', () => {
    expect(view(ev({ title: 'Art Classes: Learn to Draw | Grades 2-5', categories: ['arts', 'kids', 'learning'] }))).toEqual({ main: 'kids', secondary: ['art', 'family'] });
  });
  it('outdoor concert Winter Beach Party: main music; secondaries outdoors, family', () => {
    expect(view(ev({ title: 'Winter Beach Party', categories: ['family', 'music', 'nightlife', 'outdoors'] }))).toEqual({ main: 'music', secondary: ['outdoors', 'family'] });
  });
  it('apres-ski at a brewery: main outdoors; secondary food-drink', () => {
    expect(view(ev({ categories: ['food-drink', 'nightlife', 'outdoors'] }))).toEqual({ main: 'outdoors', secondary: ['food-drink'] });
  });
  it('library Holiday Party with Santa: main kids; secondaries art, family', () => {
    expect(view(ev({ title: 'Holiday Party with Santa', categories: ['arts', 'community', 'holiday', 'kids', 'nightlife'] }))).toEqual({ main: 'kids', secondary: ['art', 'family'] });
  });
  it('mockup rows: Rustler\'s Moon music/[food-drink]; Trivia, Tacos + Tequila Tuesdays food-drink/[]; Country Fridays food-drink/[]', () => {
    expect(view(ev({ categories: ['music', 'food-drink'] }))).toEqual({ main: 'music', secondary: ['food-drink'] });
    expect(view(ev({ categories: ['food-drink', 'nightlife'] }))).toEqual({ main: 'food-drink', secondary: [] });
    expect(view(ev({ categories: ['food-drink'] }))).toEqual({ main: 'food-drink', secondary: [] });
  });
});

describe('mainGlyph and orderedCategories (#192 steps 6-7)', () => {
  it('mainGlyph is the main list glyph; null for no main', () => {
    expect(mainGlyph(ev({ categories: ['food-drink', 'arts', 'nightlife'], age: '21_plus' }))).toBe('arts');
    expect(mainGlyph(ev({ categories: ['food-drink', 'outdoors', 'family', 'kids', 'learning'] }))).toBe('family');
    expect(mainGlyph(ev({ categories: ['music', 'food-drink'] }))).toBe('music');
    expect(mainGlyph(ev({ categories: ['nightlife'], age: '21_plus' }))).toBe('twentyone');
    expect(mainGlyph(ev({ categories: ['community'] }))).toBeNull();
  });
  it("orderedCategories puts the main's category first, then CATEGORY_SORT order, unknown slugs last", () => {
    expect(orderedCategories(ev({ categories: ['food-drink', 'outdoors', 'family', 'kids', 'learning'] }))).toEqual(['kids', 'outdoors', 'food-drink', 'family', 'learning']);
    expect(orderedCategories(ev({ categories: ['food-drink', 'arts', 'nightlife'] }))).toEqual(['arts', 'food-drink', 'nightlife']);
    expect(orderedCategories(ev({ categories: ['community', 'music', 'zzz-unknown', 'aaa-unknown'] }))).toEqual(['music', 'community', 'zzz-unknown', 'aaa-unknown']);
    expect(orderedCategories(ev({ categories: [] }))).toEqual([]);
  });
});

describe('AC10 (#192) the approved Dec 5 window: 196 rows, Food & drink 5 -> 50, every other list equal', () => {
  const fx = JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures/food-drink-s1.json'), 'utf8')) as { rows: { id: string; age: string; before: string[]; after: string[]; why: string | null }[] };
  const asEvents = (key: 'before' | 'after') => fx.rows.map((r) => ev({ id: r.id, categories: r[key], age: r.age as VibeEvent['age'] }));
  const BEFORE = { all: 196, art: 21, music: 38, '21-plus': 8, kids: 63, family: 79, outdoors: 11, 'food-drink': 5 };
  it('before counts', () => expect(countLists(asEvents('before'))).toEqual(BEFORE));
  it('after counts: Food & drink 50, the rest unchanged', () => expect(countLists(asEvents('after'))).toEqual({ ...BEFORE, 'food-drink': 50 }));
  it('the All id sets are equal and 45 rows carry a reason', () => {
    expect(asEvents('after').map((e) => e.id)).toEqual(asEvents('before').map((e) => e.id));
    expect(fx.rows.filter((r) => r.why !== null)).toHaveLength(45);
  });
});

describe('AC-R1b-02 countLists(snapshot-visual)', () => {
  const snap = JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures/snapshot-visual.json'), 'utf8')) as { events: VibeEvent[] };
  it('counts', () => {
    expect(countLists(snap.events)).toEqual({ all: 35, art: 11, music: 10, '21-plus': 2, kids: 0, family: 1, outdoors: 6, 'food-drink': 23 });
  });
});
