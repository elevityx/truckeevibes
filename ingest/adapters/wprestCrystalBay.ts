// Crystal Bay Casino adapter (A14). Reads one WP REST route (`wp/v2/event`); the date, doors/show times, room and an age statement live in
// free text, so every grammar here is strict and fails closed: an event with anything ambiguous is dropped and counted, never guessed.
// Facts only: no description text or images are kept, the link goes to the casino's own event page, and Tixr is never fetched or emitted. Trust ships at review (A14 r3-1).
import type { Adapter, AdapterCtx, AdapterResult, SourceEvent } from '../types';
import { ANNOUNCEMENT_DAYS, addDays, localDate, decodeUtf8, dedupe, makeEvent, sha256Hex, tzOf } from './common';
import { unreadableRows } from './calendarWindow';
import * as cheerio from 'cheerio';
import { decodeEntities, plainText, toUtcFromLocal } from '../core/normalize';

const API_URL = 'https://www.crystalbaycasino.com/wp-json/wp/v2/event?per_page=100';
/** Spec_21Plus_Coverage: the casino's events list page. Read for the card’s age label and to corroborate a dated show schedule. */
export const LIST_URL = 'https://www.crystalbaycasino.com/entertainment/events/';
const LINK = /^https:\/\/www\.crystalbaycasino\.com\/[a-z0-9/-]{1,120}\/$/;
const MAX_BODY = 1_048_576;
const MAX_EVENTS = 100;
const MAX_TEXT = 20_000;
const CLASSIFIER_CAP = 4000;
const DAY_MS = 86_400_000;
const CONFIG_KEYS = new Set(['apiUrl', 'tz', 'defaultCategories']);

const VENUE = { address: '14 Tahoe Blvd, Crystal Bay, NV 89402', town: 'Crystal Bay', lat: 39.2275377, lng: -120.0046979 } as const;

export type CbcDrop =
  | 'oversize' | 'date_unparsed' | 'date_mixed' | 'date_multiple' | 'date_mismatch'
  | 'no_time' | 'time_multiple' | 'doors_only' | 'dst_gap' | 'out_of_window';

class Fail extends Error { constructor(readonly code: string, readonly detail?: string) { super(code); } }

/** Plain text that keeps block and `<br>` boundaries as line breaks (the shared `plainText` joins blocks without a separator). */
export function cbcText(html: string): string {
  const broken = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:p|div|li|h[1-6]|tr|td|section|figure)\b[^>]*>/gi, '\n');
  const text = decodeEntities(broken.replace(/<[^>]*>/g, '')).replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ');
  return text.split('\n').map((l) => l.replace(/[^\S\n]+/g, ' ').trim()).filter((l) => l !== '').join('\n');
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MDT = /\b(?:(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\.?,?\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4})\b)?/gi;

/** The single complete date of the text, or why there is none. A year is never inferred. */
export function parseCbcDate(text: string): { date: string } | { drop: CbcDrop } {
  const complete = new Map<string, Set<number | null>>(); // date -> stated weekdays (null = none)
  const partial: { key: string; wd: number | null }[] = []; // year-less tokens: "mm-dd" + stated weekday
  let invalid = false;
  for (const m of text.matchAll(MDT)) {
    const mon = MONTHS.indexOf(m[2].toLowerCase().slice(0, 3));
    if (m[4] === undefined) {
      partial.push({ key: `${String(mon + 1).padStart(2, '0')}-${String(Number(m[3])).padStart(2, '0')}`, wd: m[1] ? WEEKDAYS.indexOf(m[1].toLowerCase().slice(0, 3)) : null });
      continue;
    }
    const y = Number(m[4]);
    const d = Number(m[3]);
    const dt = new Date(Date.UTC(y, mon, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mon || dt.getUTCDate() !== d) { invalid = true; continue; }
    const key = `${m[4]}-${String(mon + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const wd = m[1] ? WEEKDAYS.indexOf(m[1].toLowerCase().slice(0, 3)) : null;
    const set = complete.get(key) ?? new Set<number | null>();
    set.add(wd);
    complete.set(key, set);
  }
  if (invalid) return { drop: 'date_unparsed' };
  if (complete.size === 0) return { drop: 'date_unparsed' };
  // A year-less token is a restatement (not a second date) when its month and day equal a complete date's; otherwise date_mixed (A14 r3-5).
  for (const p of partial) {
    const hit = [...complete].find(([k]) => k.slice(5) === p.key);
    if (!hit) return { drop: 'date_mixed' };
    hit[1].add(p.wd);
  }
  if (complete.size > 1) return { drop: 'date_multiple' };
  const [[date, wds]] = [...complete];
  const actual = new Date(`${date}T00:00:00Z`).getUTCDay();
  for (const wd of wds) if (wd !== null && wd !== actual) return { drop: 'date_mismatch' };
  return { date };
}

const T = String.raw`(\d{1,2})(?::([0-5]\d))?\s*([ap]m)\b`;
const SHOW = new RegExp(String.raw`\bshow(?:\s*time)?\s*:?\s*${T}`, 'gi');
const DOORS = new RegExp(String.raw`\bdoors?(?:\s*open)?\s*:?\s*${T}`, 'gi');
const ANY_TIME = new RegExp(String.raw`(?<![\d:])${T}`, 'gi');

function times(re: RegExp, text: string): { set: Set<string>; labelled: boolean } {
  const set = new Set<string>();
  let labelled = false;
  for (const m of text.matchAll(re)) {
    labelled = true;
    const h = Number(m[1]);
    if (h < 1 || h > 12) continue; // an hour outside 1-12 is ignored
    const hh = (h % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
    set.add(`${String(hh).padStart(2, '0')}:${m[2] ?? '00'}`);
  }
  return { set, labelled };
}

/** The show time: a labelled "show" time, else (with no doors label either) the single time in the text. Doors alone never counts. */
export function parseCbcTime(text: string): { time: string } | { drop: CbcDrop } {
  const show = times(SHOW, text).set;
  if (show.size > 1) return { drop: 'time_multiple' };
  if (show.size === 1) return { time: [...show][0] };
  if (times(DOORS, text).labelled) return { drop: 'doors_only' };
  const any = times(ANY_TIME, text).set;
  if (any.size === 0) return { drop: 'no_time' };
  if (any.size > 1) return { drop: 'time_multiple' };
  return { time: [...any][0] };
}

const DATE_LINE = new RegExp(`^(?:${MDT.source})$`, 'i');
// Only a yearless date in a sentence explicitly announcing a named album's release qualifies.
const ALBUM_RELEASE = /(\balbum,\s*["“][^"”\n]{1,120}["”],?\s+arrives on )(?:january|february|march|april|may|june|july|august|september|october|november|december) \d{1,2}(?:st|nd|rd|th)?\.(?=\s|$)/gi;

function showDate(text: string, cardMonthDay?: string): ReturnType<typeof parseCbcDate> {
  const parsed = parseCbcDate(text);
  if (!cardMonthDay || !('drop' in parsed) || parsed.drop !== 'date_mixed') return parsed;
  const scheduleText = text.replace(ALBUM_RELEASE, '$1.');
  if (scheduleText === text) return parsed;
  const schedule = parseCbcDate(scheduleText);
  if (!('date' in schedule) || schedule.date.slice(5) !== cardMonthDay) return parsed;
  const lines = scheduleText.split('\n');
  const corroborated = lines.some((line, i) => {
    if (!DATE_LINE.test(line) || !times(SHOW, lines[i + 1] ?? '').set.size) return false;
    const explicit = parseCbcDate(line);
    return 'date' in explicit && explicit.date === schedule.date;
  });
  return corroborated ? schedule : parsed;
}

type CbcRoom = 'Crown Room' | 'Red Room';
const ROOM_NAME: Record<string, CbcRoom> = { crown: 'Crown Room', red: 'Red Room' };
/** The only room labels the list card's map-marker field is read for (own keys only). */
const ROOM_LABELS: ReadonlyMap<string, CbcRoom> = new Map([['crown room', 'Crown Room'], ['red room', 'Red Room']]);

/** The room from a title suffix (stripped), else the single room named in the text. A venue label only; it never implies an age. */
export function parseCbcRoom(title: string, text: string): { title: string; room?: 'Crown Room' | 'Red Room' } {
  const s = /\s+[-–—|]\s+(crown room|red room)\s*$/i.exec(title);
  if (s) return { title: title.slice(0, s.index).trim(), room: ROOM_NAME[s[1].toLowerCase().split(' ')[0]] };
  const rooms = new Set([...text.matchAll(/\b(crown|red) room\b/gi)].map((m) => m[1].toLowerCase()));
  return rooms.size === 1 ? { title, room: ROOM_NAME[[...rooms][0]] } : { title };
}

/** The only age labels the casino's card field is read for (own keys only: a Map, never an object lookup); anything else gives no age. */
const AGE_LABELS: ReadonlyMap<string, string> = new Map([['21+', '21+'], ['18+', '18+'], ['all ages', 'All ages']]);
const ORIGIN = 'https://www.crystalbaycasino.com';

/**
 * Spec_21Plus_Coverage (r3; review F3 and rechecks 1-4): event link -> the casino's own age label for that show, from the events list page,
 * read through a real HTML parser (cheerio), so comments, text and `data-*` attributes never count. Each show is one
 * `article.ae-post-item` card. A card counts only when:
 * - its `<a href>` elements, each resolved the way a browser does (`new URL` against the casino's origin), name exactly one
 *   `https://www.crystalbaycasino.com/event/<slug>/` (no query or hash), and no `<a href>` mentioning `/event/` resolves anywhere else;
 * - it holds exactly one element with the `fa-id-card` class, whose list item's `.elementor-post-info__item` text is a known label.
 * Anything else gives that card nothing; a link whose cards disagree gets nothing. A missed label leaves the age to the REST text.
 */
function parseCbcCards(html: string) {
  const seen = new Map<string, string | null>();
  const roomSeen = new Map<string, CbcRoom | null>();
  const monthDays = new Map<string, string>();
  const none = () => ({ ages: new Map<string, string>(), rooms: new Map<string, CbcRoom>(), monthDays });
  const $ = cheerio.load(html);
  // Recheck 5 (P2): resolve hrefs against the document's own base; a base off the casino's origin means no labels at all.
  let base = `${ORIGIN}/`;
  const baseHref = $('base[href]').first().attr('href');
  if (baseHref !== undefined) {
    try { base = new URL(baseHref, `${ORIGIN}/`).href; } catch { return none(); }
    if (new URL(base).origin !== ORIGIN) return none();
  }
  $('article.ae-post-item').each((_, el) => {
    const card = $(el);
    if (card.find('article').length > 0) return; // recheck 5 (P2): a card holding another card is ambiguous
    const slugs = new Set<string>();
    let foreign = false;
    card.find('a[href]').each((__, a) => {
      const raw = $(a).attr('href') ?? '';
      let u: URL | null = null;
      try { u = new URL(raw, base); } catch { u = null; }
      const ev = u ? /^\/event\/([a-z0-9-]{1,120})\/$/.exec(u.pathname) : null;
      if (u && u.origin === ORIGIN && ev && u.search === '' && u.hash === '') slugs.add(ev[1]);
      else if (/\/event\//i.test(raw) || (u && /\/event\//i.test(u.href))) foreign = true;
    });
    if (foreign || slugs.size !== 1) return;
    const link = `${ORIGIN}/event/${[...slugs][0]}/`;
    const dates: string[] = [];
    card.find('h3.elementor-heading-title > a[href]').each((__, el) => {
      const match = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})$/i.exec($(el).text().trim());
      if (!match) return;
      let headingUrl: URL;
      try { headingUrl = new URL($(el).attr('href')!, base); } catch { return; }
      if (headingUrl.href !== link) return;
      const month = MONTHS.indexOf(match[1].toLowerCase()) + 1;
      dates.push(`${String(month).padStart(2, '0')}-${match[2].padStart(2, '0')}`);
    });
    const date = dates.length === 1 ? dates[0] : '';
    // Missing or disagreeing cards cannot serve as independent date corroboration.
    monthDays.set(link, monthDays.has(link) && monthDays.get(link) !== date ? '' : date);
    const ids = card.find('.fa-id-card');
    let label: string | null = null;
    if (ids.length === 1) {
      const items = ids.first().closest('li').find('.elementor-post-info__item');
      if (items.length === 1) label = AGE_LABELS.get(items.first().text().replace(/\s+/g, ' ').trim().toLowerCase()) ?? null;
    }
    if (seen.has(link) && seen.get(link) !== label) seen.set(link, null);
    else if (!seen.has(link)) seen.set(link, label);
    // The room: the card's single map-marker item, exactly "Crown Room" or "Red Room" (2026-12-11: the REST text rarely names it).
    const pins = card.find('.fa-map-marker-alt');
    let room: CbcRoom | null = null;
    if (pins.length === 1) {
      const items = pins.first().closest('li').find('.elementor-post-info__item');
      if (items.length === 1) room = ROOM_LABELS.get(items.first().text().replace(/\s+/g, ' ').trim().toLowerCase()) ?? null;
    }
    if (roomSeen.has(link) && roomSeen.get(link) !== room) roomSeen.set(link, null);
    else if (!roomSeen.has(link)) roomSeen.set(link, room);
  });
  const out = new Map<string, string>();
  for (const [k, v] of seen) if (typeof v === 'string') out.set(k, v);
  const rooms = new Map<string, CbcRoom>();
  for (const [k, v] of roomSeen) if (v !== null) rooms.set(k, v);
  return { ages: out, rooms, monthDays };
}

/** Event link -> the room on the casino's events list card (same card rules as the age label; disagreeing cards give nothing). */
export function parseCbcCardRooms(html: string): Map<string, CbcRoom> {
  return parseCbcCards(html).rooms;
}

export function parseCbcAgeLabels(html: string): Map<string, string> {
  return parseCbcCards(html).ages;
}

interface Entry { id: number; link: string; title: string; content: string }

function entriesOf(body: Uint8Array): Entry[] {
  let json: unknown;
  try { json = JSON.parse(decodeUtf8(body)); } catch { throw new Fail('layout_changed', 'response_not_json'); }
  if (!Array.isArray(json)) throw new Fail('layout_changed', 'response_not_array');
  if (json.length > MAX_EVENTS) throw new Fail('too_many_events');
  return json.map((raw: unknown) => {
    const e = raw as { id?: unknown; link?: unknown; title?: { rendered?: unknown }; content?: { rendered?: unknown } } | null;
    if (!e || typeof e !== 'object' || typeof e.id !== 'number' || !Number.isInteger(e.id)) throw new Fail('layout_changed', 'invalid_entry_id');
    if (typeof e.link !== 'string' || !LINK.test(e.link)) throw new Fail('layout_changed', 'invalid_entry_link');
    if (typeof e.title?.rendered !== 'string' || typeof e.content?.rendered !== 'string') throw new Fail('layout_changed', 'missing_entry_fields');
    return { id: e.id, link: e.link, title: e.title.rendered, content: e.content.rendered };
  });
}

export const adapter: Adapter = {
  family: 'wprest_crystalbay',
  version: 'wprest_crystalbay.4',
  async fetch(ctx: AdapterCtx): Promise<AdapterResult> {
    const { source, now } = ctx;
    for (const k of Object.keys(source.config)) if (!CONFIG_KEYS.has(k)) throw new Error('config_key_unknown');
    if (source.config.apiUrl !== API_URL) throw new Error('config_apiUrl_unknown');
    const tz = tzOf(source.config);

    try {
      const res = await ctx.fetch(API_URL, { kind: 'api' });
      if (res.status !== 200) return { items: [], status: 'http_error', httpStatus: res.status };
      if (res.body.byteLength > MAX_BODY) throw new Fail('page_too_large');
      const entries = entriesOf(res.body);
      const pages = res.headers.get('x-wp-totalpages');
      const capped = pages === null ? entries.length === MAX_EVENTS : pages !== '1' && !(pages === '0' && !entries.length);
      // Optional corroboration and age labels from the same single list read.
      let cards = { ages: new Map<string, string>(), rooms: new Map<string, CbcRoom>(), monthDays: new Map<string, string>() };
      try {
        const list = await ctx.fetch(LIST_URL, { kind: 'html' });
        if (list.status === 200 && list.body.byteLength <= 2 * MAX_BODY) cards = parseCbcCards(decodeUtf8(list.body));
      } catch { /* absent card facts */ }

      const items: SourceEvent[] = [];
      const filteredBy: Record<string, number> = {};
      const from = localDate(now, tz);
      const until = addDays(from, 90);
      let unreadable: CbcDrop | undefined;
      const drop = (r: CbcDrop, preventsCoverage = false) => {
        filteredBy[r] = (filteredBy[r] ?? 0) + 1;
        if (preventsCoverage) unreadable ??= r;
      };
      const lo = now.getTime() - DAY_MS;
      const hi = now.getTime() + ANNOUNCEMENT_DAYS * DAY_MS;
      for (const entry of entries) {
        const text = cbcText(entry.content);
        if (text.length > MAX_TEXT) { drop('oversize', true); continue; }
        const date = showDate(text, cards.monthDays.get(entry.link));
        if ('drop' in date) { drop(date.drop, true); continue; }
        const inCoverage = date.date >= from && date.date < until;
        const time = parseCbcTime(text);
        if ('drop' in time) { drop(time.drop, inCoverage); continue; }
        const startsAt = toUtcFromLocal(date.date, time.time, tz);
        if (startsAt === 'dst_gap') { drop('dst_gap', inCoverage); continue; }
        const ms = Date.parse(startsAt);
        if (ms < lo || ms > hi) { drop('out_of_window'); continue; }

        const parsed = parseCbcRoom(plainText(entry.title), text);
        const title = parsed.title;
        // The REST title/text room first; the list card only when the text names no room at all (both rooms named stays roomless).
        const room = parsed.room ?? (/\b(?:crown|red) room\b/i.test(text) ? undefined : cards.rooms.get(entry.link));
        items.push(makeEvent({
          externalKey: `cbc:${entry.id}`, title, startsAt, allDay: false, tz,
          venueName: room ? `Crystal Bay Casino ${room}` : 'Crystal Bay Casino', ...VENUE,
          url: entry.link, ticketUrl: entry.link, family: 'wprest_crystalbay', ageText: cards.ages.get(entry.link),
        }, text.replace(/https?:\/\/\S+/g, '').slice(0, CLASSIFIER_CAP)));
      }

      const filtered = Object.values(filteredBy).reduce((a, b) => a + b, 0);
      const errorDetail = capped ? 'list_cap' : unreadable;
      return {
        items: dedupe(items), status: 'ok', httpStatus: 200, filtered, filteredBy,
        coveredFrom: from, coveredUntil: until,
        ...(errorDetail ? unreadableRows({ errorDetail }, from) : {}),
        ...(!capped ? { contentHash: sha256Hex(res.body) } : {}),
      };
    } catch (e) {
      if (e instanceof Fail) return { items: [], status: 'parse_error', errorCode: e.code, httpStatus: 200, errorDetail: e.detail };
      throw e;
    }
  },
};
