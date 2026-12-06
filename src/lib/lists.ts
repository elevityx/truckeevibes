import type { VibeEvent } from '@/lib/data/types';

export type ListSlug = 'all' | 'art' | 'music' | '21-plus' | 'kids' | 'family' | 'outdoors' | 'food-drink';

export interface ListDef {
  slug: ListSlug;
  path: string;
  label: string;
  /** The h1 of the list page; empty for the home list. */
  title: string;
  /** SEO S8 D8: the `<title>` lead (≤ 60 chars with the TruckeeVibes suffix). */
  seoTitle: string;
  /** An EventGlyph category key (null = the calendar glyph). */
  glyph: string | null;
  lede: string;
  /** A last lede sentence about the Our pick tag, printed only while picks are on (the owner veto, { picks: [] }, removes every "Our pick" text). */
  pickNote?: string;
  /** false = the list shows a "Soon" tile instead of a count. Every list is ready since Kids went live (Spec_Kids_Live K2). */
  ready: boolean;
  match(e: VibeEvent): boolean;
}

const ADULT = new Set(['18_plus', '21_plus']);
const has = (e: VibeEvent, c: string) => e.categories.includes(c);

/** W6 SSOT: the lists, in tile order. Tiles, the Lists menu, the list pages and the sitemap all read this. */
export const LISTS: readonly ListDef[] = [
  { slug: 'all', path: '/', label: 'All', title: '', seoTitle: '', glyph: null, lede: '', ready: true, match: () => true },
  {
    slug: 'art', path: '/art/', label: 'Art', title: 'Art around Truckee', seoTitle: 'Art events in Truckee & North Lake Tahoe', glyph: 'arts', ready: true,
    lede: 'Gallery nights, theater, film and classes where you make something. The facts, and a link to the organizer.',
    match: (e) => has(e, 'arts'),
  },
  {
    slug: 'music', path: '/music/', label: 'Music', title: 'Music around Truckee', seoTitle: 'Live music in Truckee & North Lake Tahoe', glyph: 'music', ready: true,
    lede: 'Live sets, open mics and bluegrass nights, with the facts and a link to the organizer.',
    pickNote: 'The ones we would go to wear the Our pick tag.',
    match: (e) => has(e, 'music'),
  },
  {
    slug: '21-plus', path: '/21-plus/', label: '21+', title: '21+ around Truckee', seoTitle: '21+ nights out in Truckee & North Lake Tahoe', glyph: 'twentyone', ready: true,
    lede: 'Shows and nights out that card at the door. Only events the organizer lists as 21 and over.',
    match: (e) => e.age === '21_plus',
  },
  {
    slug: 'kids', path: '/kids/', label: 'Kids', title: "Kids' events around Truckee", seoTitle: "Kids' events in Truckee & North Lake Tahoe", glyph: 'family', ready: true,
    lede: 'Storytimes, camps and things made for kids. Tagged only when the organizer says so.',
    match: (e) => has(e, 'kids') && !ADULT.has(e.age),
  },
  {
    slug: 'family', path: '/family/', label: 'Family friendly', title: 'Family friendly around Truckee', seoTitle: 'Family events in Truckee & North Lake Tahoe', glyph: 'family', ready: true,
    lede: 'Things the whole family can do together. Nothing here is listed as adults only.',
    match: (e) => (has(e, 'family') || has(e, 'kids') || e.age === 'all_ages' || e.age === 'family') && !ADULT.has(e.age),
  },
  {
    slug: 'outdoors', path: '/outdoors/', label: 'Outdoors', title: 'Outdoors around Truckee', seoTitle: 'Outdoor events in Truckee & North Lake Tahoe', glyph: 'outdoors', ready: true,
    lede: 'Trail days, races, paddles and ski events around the lake and the summit.',
    match: (e) => has(e, 'outdoors'),
  },
  {
    slug: 'food-drink', path: '/food-drink/', label: 'Food & drink', title: 'Food & drink around Truckee', seoTitle: 'Food & drink in Truckee & North Lake Tahoe', glyph: 'food-drink', ready: true,
    lede: 'Tastings, brunches, trivia nights and pints with a cause, at local spots.',
    match: (e) => has(e, 'food-drink'),
  },
];

export function listBySlug(s: string): ListDef | null {
  return LISTS.find((l) => l.slug === s) ?? null;
}

export type RowTone = Exclude<ListSlug, 'all'> | 'other';
/** Row icon color order on All (RQ2): audience lists first, Family friendly last as the broadest. */
export const ROW_TONE_ORDER: readonly Exclude<ListSlug, 'all'>[] = ['kids', '21-plus', 'art', 'music', 'outdoors', 'food-drink', 'family'];
/** The list whose ink colors this row's icon: the picked list when one is picked (and the row matches it); on All, the first match in ROW_TONE_ORDER; else null (Other). */
export function rowList(e: VibeEvent, active: ListSlug): Exclude<ListSlug, 'all'> | null {
  if (active !== 'all' && listBySlug(active)?.match(e)) return active;
  for (const s of ROW_TONE_ORDER) if (listBySlug(s)!.match(e)) return s;
  return null;
}

export function countLists(events: readonly VibeEvent[]): Record<ListSlug, number> {
  const out = {} as Record<ListSlug, number>;
  for (const l of LISTS) out[l.slug] = events.filter((e) => l.match(e)).length;
  return out;
}
