// #192 Food & drink: a venue that is a bar, brewery, restaurant, winery or cafe adds `food-drink` to its events (bands keep Music as main).
import type { SourceEvent } from '../types';
import { adultSignal, applyAdultInvariant, stripKidsSafe } from './classify';
import { capReasons, type ReasonCode } from './reasonCodes';
import { normText } from './normText';

export type VenueKind = 'brewpub' | 'restaurant' | 'bar' | 'brewery' | 'winery' | 'distillery' | 'cafe';
/** Names with no kind word (startsWith on the normalized name). #192 S2 adds RMU, Truckee Family Wines, Dopo, Uncorked. Never fetch or link hosts from here. */
export const VENUE_NAMED: readonly [string, VenueKind][] = [
  ['alibi', 'brewpub'], ['gar woods', 'restaurant'], ['pete n peters', 'bar'], ["pete 'n peter's", 'bar'],
  ['rmu', 'bar'], ['truckee family wines', 'winery'], ['dopo', 'restaurant'], ['uncorked', 'winery'],
];
/** Named venues with no adult word in the name; still treated as adult in applyFinalVenueAdult (startsWith on normText). */
export const NAMED_ADULT: readonly string[] = ['alibi', 'pete n peters', "pete 'n peter's"];
export const VENUE_NOT = /\b(?:casino|resort|ski area|base area|the village at|clubhouse|center|centre|hall|theater|theatre|church|library|school|chateau)\b/;
const KIND_WORDS: [RegExp, VenueKind][] = [
  [/\b(?:brewpub|ale works|ale house|alehouse|public house|taproom|tap room|tap haus|tap house)\b/, 'brewpub'],
  [/\b(?:brewery|breweries|brewing)\b/, 'brewery'],
  [/\b(?:winery|wine bar|tasting room)\b/, 'winery'],
  [/\bdistillery\b/, 'distillery'],
  [/\b(?:cafe|coffee)\b/, 'cafe'],
  [/\b(?:bistro|restaurant|grill|grille|cantina|taqueria|pizzeria)\b/, 'restaurant'],
  [/\b(?:pub|tavern|saloon|bar)\b/, 'bar'],
];
export function venueKind(name: string | null | undefined): VenueKind | null {
  const n = normText(name);
  if (!n) return null;
  for (const [k, kind] of VENUE_NAMED) if (n.startsWith(k)) return kind;   // 1 named
  if (VENUE_NOT.test(n)) return null;                                        // 2 not a food venue
  for (const [re, kind] of KIND_WORDS) if (re.test(n)) return kind;          // 3 kind word
  return null;
}
/** Venue-rule exclusions on the normalized title (closed list). */
export const VENUE_RULE_EXCLUDE: readonly [string, RegExp][] = [
  ['film', /\b(?:film|films|movie|movies|screening|documentary|cinema)\b/],
  ['education', /\b(?:education|avalanche|lecture|talk|seminar|clinic|class|workshop|lesson|presentation)\b/],
  ['closure', /\b(?:closed|closure|private (?:event|party)|cancell?ed|hours at|holiday hours)\b/],
  ['sports_screening', /\b(?:nfl|nba|nhl|ufc|football|super bowl|49ers|raiders|watch party|game day)\b/],
  ['meeting', /\b(?:meeting|board)\b/],
  ['outdoor_civic', /\b(?:swim|plunge|polar bear|dog pull|sled dog|parade|5k|10k|blood drive)\b/],
];
const EXCLUDE_CATS = ['kids', 'learning', 'schools', 'sports'];
const AGE_OR_CONFLICT = /^(?:age:|conflict:)/;

/** (a) Adult invariant on the FINAL venue name. Runs after withVenue (manual) and BEFORE applySourceDefaults. Pure. */
export function applyFinalVenueAdult(item: SourceEvent): SourceEvent {
  const reasons = item.tagReasons ?? [];
  const vn = normText(item.venueName);
  const isAdultVenue = adultSignal(stripKidsSafe(vn)) || NAMED_ADULT.some((k) => vn.startsWith(k));
  const hasKidsOrFam = item.categoriesHint.includes('kids') || item.categoriesHint.includes('family')
    || item.age === 'all_ages' || item.age === 'family';
  if (!isAdultVenue || (reasons.includes('conflict:adult_signal') && !hasKidsOrFam)) return item;
  const s = {
    cats: new Set(item.categoriesHint),
    age: item.age ?? 'unknown',
    reasons: reasons.filter((c) => !AGE_OR_CONFLICT.test(c)),
    ageReasons: reasons.filter((c) => AGE_OR_CONFLICT.test(c)),
  } as { cats: Set<string>; age: NonNullable<SourceEvent['age']>; reasons: ReasonCode[]; ageReasons: ReasonCode[] };
  applyAdultInvariant(s, { explicit: false, adult: false, wordList: true });
  const out: SourceEvent = { ...item, categoriesHint: [...s.cats].sort(), tagReasons: capReasons([...s.reasons, ...s.ageReasons]) };
  if (item.age !== undefined || s.age !== 'unknown') out.age = s.age;
  return out;
}

/** (b) Venue rule. Runs AFTER applySourceDefaults (so a default category still fills an empty item first). Pure. */
export function applyVenueRule(item: SourceEvent): SourceEvent {
  if (!venueKind(item.venueName) || item.categoriesHint.includes('food-drink')) return item;
  const t = normText(item.title);
  if (EXCLUDE_CATS.some((c) => item.categoriesHint.includes(c)) || VENUE_RULE_EXCLUDE.some(([, re]) => re.test(t))) return item;
  return { ...item, categoriesHint: [...item.categoriesHint, 'food-drink'].sort(), tagReasons: capReasons([...(item.tagReasons ?? []), 'cat:venue_kind']) };
}

/** Both, in order, for tests and callers without source defaults. */
export const applyVenueKind = (item: SourceEvent): SourceEvent => applyVenueRule(applyFinalVenueAdult(item));
