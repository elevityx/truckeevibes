// #192 Food & drink Slice 1 (Spec_Food_Drink_S1 AC3, AC5, AC6, AC12 owner example 3): the venue kind table, the venue rule, and the
// manual pipeline's withVenue path. Written before the implementation: `./venueKind` and `./normText` do not exist yet.
import { describe, expect, it } from 'vitest';
import type { VibeEvent } from '@/lib/data/types';
import { listBySlug, mainList } from '@/lib/lists';
import { makeEvent } from '../adapters/common';
import { postProcess } from '../tools/manual';
import { source } from '../testing/fakes';
import { REASON_CODES } from './reasonCodes';
import { applyFinalVenueAdult, applyVenueKind, applyVenueRule, venueKind } from './venueKind';
import { normText } from './normText';

const tz = 'America/Los_Angeles';
const item = (title: string, o: { venue?: string; hints?: string[]; ageText?: string; family?: string; lat?: number; lng?: number } = {}) =>
  makeEvent({ externalKey: `vk-${title}`, title, startsAt: '2026-12-10T20:00:00.000Z', allDay: false, tz, venueName: o.venue, hints: o.hints ?? [], ageText: o.ageText, family: o.family ?? 'curated_dates', lat: o.lat, lng: o.lng });

describe('normText', () => {
  it('lowercases, drops combining marks, straightens curly quotes; null is empty', () => {
    expect(normText('Café Après')).toBe('cafe apres');
    expect(normText('Pete ’n Peter’s')).toBe("pete 'n peter's");
    expect(normText(null)).toBe('');
    expect(normText(undefined)).toBe('');
  });
});

describe('AC5 venueKind', () => {
  it.each([
    ['Alibi Ale Works - Incline Public House', 'brewpub'], ['Alibi Ale Works - Truckee Public House', 'brewpub'], ['Alibi', 'brewpub'], ['Alibi Ale Works - Incline Village', 'brewpub'],
    ['Bar of America', 'bar'], ['Cottonwood Restaurant & Bar 10142 Rue Hilltop', 'restaurant'], ['FiftyFifty Brewing Co.', 'brewery'],
    ['Tahoe National Brewing Co.', 'brewery'], ['Tahoe Tap Haus', 'brewpub'], ['Gar Woods Grill & Pier', 'restaurant'], ['Gar Woods', 'restaurant'],
    ['Pete N Peters', 'bar'], ['Truckee Café', 'cafe'], ['River Ranch Lodge & Restaurant', 'restaurant'],
    ['RMU Truckee', 'bar'], ['Truckee Family Wines', 'winery'], ['Dopo Pizza & Pasta', 'restaurant'], ['Dopo', 'restaurant'],
    ['Uncorked Wine Bar & Shop (The Village at Palisades Tahoe)', 'winery'], ['Uncorked Truckee', 'winery'], ['Uncorked Tahoe City', 'winery'],
    ['Glasses Wine Bar', 'winery'],
  ])('%s -> %s', (name, kind) => expect(venueKind(name)).toBe(kind));
  it.each([
    'Crystal Bay Casino Red Room', 'Diamond Peak Ski Resort', 'Tahoe Donner Downhill Ski Resort', 'Alpine Base Area', 'Palisades Tahoe', 'The Village at Palisades Tahoe',
    'The Chateau at Incline Village', 'Tahoe Donner Northwoods Clubhouse', 'Start Haus', 'Incline Village Library', 'Truckee Community Recreation Center', 'Tourist Club',
    "Rumi's Kitchen", 'The Dopolino Gallery',
  ])('%s -> null', (name) => expect(venueKind(name)).toBeNull());
  it("Trucker's Lounge is not winery", () => expect(venueKind("Trucker's Lounge")).not.toBe('winery'));
  it('null, undefined and empty give null', () => {
    expect(venueKind(null)).toBeNull();
    expect(venueKind(undefined)).toBeNull();
    expect(venueKind('')).toBeNull();
  });
});

describe('AC3 the venue rule and its exclusions', () => {
  const ALIBI = 'Alibi Ale Works - Truckee Public House';
  it('a band at a bar gains food-drink with cat:venue_kind and keeps music', () => {
    const o = applyVenueKind(item('Wild Ginger', { venue: 'Bar of America', hints: ['music'] }));
    expect(o.categoriesHint).toEqual(['food-drink', 'music']);
    expect(o.tagReasons).toContain('cat:venue_kind');
  });
  it.each(['NFL at Alibi', 'Alibi Pubs Closed', 'Christmas Eve Hours at Alibi', 'Movie Night', 'Avalanche Talk', 'Backcountry Film Festival', 'Board Meeting'])('%s at Alibi gains nothing', (t) => {
    expect(applyVenueKind(item(t, { venue: ALIBI })).categoriesHint).not.toContain('food-drink');
  });
  it('a kids, learning, schools or sports item at a venue gains nothing', () => {
    for (const c of ['kids', 'learning', 'schools', 'sports']) expect(applyVenueRule({ ...item('Open Evening', { venue: ALIBI }), categoriesHint: [c] }).categoriesHint, c).not.toContain('food-drink');
  });
  it('Gar Woods swim, Pete N Peters dog pull: out; Kilowatt Hours at Bar of America: in', () => {
    expect(applyVenueKind(item('Gar Woods Annual Polar Bear Swim', { venue: 'Gar Woods Grill & Pier' })).categoriesHint).not.toContain('food-drink');
    expect(applyVenueKind(item('Tahoe City Dog Pull', { venue: 'Pete N Peters' })).categoriesHint).not.toContain('food-drink');
    expect(applyVenueKind(item('Kilowatt Hours', { venue: 'Bar of America' })).tagReasons).toContain('cat:venue_kind');
  });
  it('an item already tagged food-drink is returned with no extra venue reason', () => {
    const o = applyVenueRule(item('Trivia Night', { venue: ALIBI }));
    expect(o.categoriesHint).toContain('food-drink');
    expect(o.tagReasons).not.toContain('cat:venue_kind');
  });
  it('applyVenueKind = applyFinalVenueAdult then applyVenueRule, and is pure', () => {
    const i = item('Open Mic', { venue: ALIBI, hints: ['music'] });
    const copy = structuredClone(i);
    expect(applyVenueKind(i)).toEqual(applyVenueRule(applyFinalVenueAdult(i)));
    expect(i).toEqual(copy);
  });
  it("'cat:venue_kind' is the 24th and last reason code", () => {
    expect(REASON_CODES).toHaveLength(24);
    expect(REASON_CODES[23]).toBe('cat:venue_kind');
  });
  it('tagReasons keep their order, new code appended', () => {
    const o = applyVenueKind(item('Wild Ginger', { venue: 'Bar of America', hints: ['music'] }));
    expect(o.tagReasons!.at(-1)).toBe('cat:venue_kind');
  });
});

describe('applyFinalVenueAdult (a)', () => {
  it('an adult venue name set after classify demotes kids/family and all_ages', () => {
    const i = { ...item('Sunday Gathering', { hints: ['kids', 'family'], ageText: 'All ages' }), venueName: 'Alibi Ale Works - Incline Public House' };
    expect(i.categoriesHint).toEqual(expect.arrayContaining(['kids', 'family']));
    const o = applyFinalVenueAdult(i);
    expect(o.categoriesHint).not.toContain('kids');
    expect(o.categoriesHint).not.toContain('family');
    expect(o.age).toBe('unknown');
    expect(o.tagReasons).toEqual(expect.arrayContaining(['age:ambiguous', 'conflict:adult_signal']));
  });
  it('leaves age unset when the input had none and nothing was demoted', () => {
    const i = item('Sunday Gathering', { venue: 'Truckee Tahoe Airport' });
    i.venueName = 'Alibi Ale Works - Incline Public House';
    delete (i as { age?: unknown }).age;
    const o = applyFinalVenueAdult(i);
    expect(o.tagReasons).toContain('conflict:adult_signal');
    expect('age' in o).toBe(false);
  });
  it('a venue with no adult word is unchanged', () => {
    const i = item('Sunday Gathering', { venue: 'Truckee Tahoe Airport', hints: ['kids', 'family'] });
    expect(applyFinalVenueAdult(i)).toEqual(i);
  });
});

describe('AC6 withVenue path (postProcess, diamond-peak Tribe config from 20261031000100_manual_sources.sql:64)', () => {
  const DP = { base: 'https://www.diamondpeak.com', tz, town: 'Incline Village',
    venue: { name: 'Diamond Peak Ski Resort', address: '1210 Ski Way, Incline Village, NV 89451', lat: 39.251679, lng: -119.925873 },
    venues: [
      { match: 'diamond peak', name: 'Diamond Peak Ski Resort', address: '1210 Ski Way, Incline Village, NV 89451', lat: 39.251679, lng: -119.925873 },
      { match: 'alibi', name: 'Alibi Ale Works - Incline Public House', address: '931 Tahoe Blvd, Incline Village, NV 89451', lat: 39.249088, lng: -119.9489837 },
    ] };
  const src = source({ slug: 'diamond-peak', family: 'tribe', config: DP, allowed_hosts: ['www.diamondpeak.com'], allowed_methods: ['api'], page_cap: 2 });
  const run = (hints: string[]) => {
    const p = postProcess([item('Sunday Gathering', { venue: 'Alibi', hints, ageText: 'All ages', family: 'tribe' })], src);
    if ('error' in p) throw new Error(p.error);
    return p.items[0];
  };
  it('Alibi resolves to the Alibi name, gains food-drink + cat:venue_kind, age unknown, adult reasons, not on the Family list', () => {
    const o = run([]);
    expect(o.venueName).toBe('Alibi Ale Works - Incline Public House');
    expect(o.categoriesHint).toContain('food-drink');
    expect(o.tagReasons).toContain('cat:venue_kind');
    expect(o.age).toBe('unknown');
    expect(o.tagReasons).toEqual(expect.arrayContaining(['age:ambiguous', 'conflict:adult_signal']));
    const published = { categories: o.categoriesHint, age: o.age } as unknown as VibeEvent;
    expect(listBySlug('family')!.match(published)).toBe(false);
  });
  it('the same item with [kids, family] loses both tags', () => {
    const o = run(['kids', 'family']);
    expect(o.categoriesHint).not.toContain('kids');
    expect(o.categoriesHint).not.toContain('family');
    expect(o.categoriesHint).toContain('food-drink');
  });
  it('geocoded Alibi (lat/lng keeps the name) with [kids, family] strips kids/family and gains food-drink', () => {
    const p = postProcess([item('Sunday Gathering', { venue: 'Alibi', hints: ['kids', 'family'], ageText: 'All ages', family: 'tribe', lat: 39.25, lng: -119.95 })], src);
    if ('error' in p) throw new Error(p.error);
    const o = p.items[0];
    expect(o.venueName).toBe('Alibi');
    expect(o.categoriesHint).not.toContain('kids');
    expect(o.categoriesHint).not.toContain('family');
    expect(o.age).toBe('unknown');
    expect(o.tagReasons).toContain('conflict:adult_signal');
    expect(o.categoriesHint).toContain('food-drink');
    expect(o.tagReasons).toContain('cat:venue_kind');
  });
  it('Pete N Peters with All ages and [family] drops family and age', () => {
    const o = applyVenueKind(item('Open Evening', { venue: 'Pete N Peters', hints: ['family'], ageText: 'All ages' }));
    expect(o.categoriesHint).not.toContain('family');
    expect(o.age).toBe('unknown');
    expect(o.tagReasons).toContain('conflict:adult_signal');
  });
});

describe('AC12 owner example 3: apres-ski at a brewery', () => {
  it('Après Ski Party at FiftyFifty Brewing Co. -> food-drink (title_kw) + outdoors; main outdoors, secondary food-drink', () => {
    const o = applyVenueKind(item('Après Ski Party', { venue: 'FiftyFifty Brewing Co.' }));
    expect(o.categoriesHint).toEqual(expect.arrayContaining(['food-drink', 'outdoors']));
    expect(o.tagReasons).toContain('cat:title_kw');
    const e = { categories: o.categoriesHint, age: o.age ?? 'unknown' } as unknown as VibeEvent;
    expect(mainList(e)).toBe('outdoors');
    expect(listBySlug('food-drink')!.match(e)).toBe(true);
  });
});
