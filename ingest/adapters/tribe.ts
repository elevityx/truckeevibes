// The Events Calendar (Tribe) REST adapter (spec S1.9 tribe, A2 config.filter). Request kind `api` only.
import type { Adapter, AdapterCtx, AdapterResult, SourceEvent } from '../types';
import { addDays, dedupe, decodeUtf8, makeEvent, sha256Hex, tzOf } from './common';
import { calendarWindow, coverage, pageFailure, pageResult, type PageFailure } from './calendarWindow';
import { toUtcFromLocal } from '../core/normalize';

interface TribeVenue { venue?: string; address?: string; city?: string; geo_lat?: number | string; geo_lng?: number | string }
interface TribeEvent {
  id: number | string; title?: string; url?: string; description?: string; all_day?: boolean; cost?: string;
  start_date?: string; end_date?: string; utc_start_date?: string; utc_end_date?: string;
  categories?: { slug?: string }[]; venue?: TribeVenue | unknown[];
}
interface TribeFilter { windowDays?: number; towns?: string[]; maxDurationDays?: number; excludeCategorySlugs?: string[]; maxItems?: number }

/** Amendment H r1: a real calendar date (`YYYY-MM-DD`) with an optional valid clock (` HH:MM:SS`); anything else is impossible. */
export function validTribeStamp(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return false;
  return m[4] === undefined || (Number(m[4]) <= 23 && Number(m[5]) <= 59 && Number(m[6]) <= 59);
}

const utcIso = (s: string | undefined): string | undefined => (s && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(' ', 'T')}Z` : undefined);

function num(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

function filterOf(config: Record<string, unknown>): TribeFilter | undefined {
  const f = config.filter;
  return f && typeof f === 'object' && !Array.isArray(f) ? (f as TribeFilter) : undefined;
}

function ageTextByCategoryOf(config: Record<string, unknown>): Record<string, string> | undefined {
  const m = config.ageTextByCategory;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
    if (typeof v === 'string' && v.length > 0 && v.length <= 40) out[String(k).trim().toLowerCase()] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

// Some organizer calendars publish the venue in program information but omit it from the REST row.
function eventVenue(e: TribeEvent, config: Record<string, unknown>): TribeVenue | undefined {
  if (e.venue != null && (typeof e.venue !== 'object' || Object.keys(e.venue).length > 0)) {
    return typeof e.venue === 'object' && !Array.isArray(e.venue) ? e.venue : undefined;
  }
  const paths = config.venueEventPaths;
  if (!Array.isArray(paths) || typeof config.base !== 'string' || !e.url || !config.venue || typeof config.venue !== 'object') return undefined;
  const link = URL.parse(e.url);
  if (!link || link.protocol !== 'https:' || link.origin !== URL.parse(config.base)?.origin || link.username || link.password) return undefined;
  const program = link.pathname.replace(/\/\d{4}-\d{2}-\d{2}(?:\/[1-9]\d*)?\/?$/, '/').replace(/\/?$/, '/');
  if (!paths.includes(program)) return undefined;
  const v = config.venue as Record<string, unknown>;
  const lat = num(v.lat), lng = num(v.lng);
  if (typeof v.name !== 'string' || typeof v.address !== 'string' || typeof v.town !== 'string' ||
      lat === undefined || Math.abs(lat) > 90 || lng === undefined || Math.abs(lng) > 180) return undefined;
  return { venue: v.name, address: v.address, city: v.town, geo_lat: lat, geo_lng: lng };
}

function toEvent(e: TribeEvent, tz: string, venue: TribeVenue | undefined, ageByCat?: Record<string, string>, localTimes?: boolean): { item: SourceEvent; city: string; slugs: string[]; cats: Set<string>; startMs: number; endMs: number } | null {
  if ((typeof e.id !== 'number' && typeof e.id !== 'string') || typeof e.start_date !== 'string') return null;
  if (e.categories != null && (!Array.isArray(e.categories) || !e.categories.every(c => c && typeof c === 'object'))) return null;
  for (const st of [e.start_date, e.end_date, e.utc_start_date, e.utc_end_date]) if (st !== undefined && st !== null && !validTribeStamp(String(st))) return null;
  const slugs = (e.categories ?? []).map((c) => String(c.slug ?? '')).filter(Boolean);
  const cats = new Set((e.categories ?? []).map((c) => String(c?.slug ?? '').trim().toLowerCase()).filter(Boolean));
  const allDay = e.all_day === true;
  const localStart = e.start_date.slice(0, 10);
  let startsAt: string | undefined;
  let endsAt: string | undefined;
  if (localTimes && !allDay) {
    const st = (e.start_date.slice(11, 19) || '00:00:00').slice(0, 5);
    const sr = toUtcFromLocal(localStart, st, tz);
    if (sr === 'dst_gap') return null;
    startsAt = sr;
    if (e.end_date) {
      const endLocal = e.end_date.slice(0, 10);
      const et = (e.end_date.slice(11, 19) || '00:00:00').slice(0, 5);
      const er = toUtcFromLocal(endLocal, et, tz);
      if (er === 'dst_gap') return null;
      endsAt = er;
    }
  } else {
    startsAt = utcIso(e.utc_start_date);
    if (!startsAt) {
      const r = toUtcFromLocal(localStart, (e.start_date.slice(11, 19) || '00:00:00'), tz);
      if (r === 'dst_gap') return null;
      startsAt = r;
    }
    endsAt = utcIso(e.utc_end_date);
  }
  const description = typeof e.description === 'string' ? e.description : undefined;
  const ageSlug = ageByCat ? slugs.map((s) => s.toLowerCase()).find((s) => s in ageByCat) : undefined;
  const ageText = ageSlug ? ageByCat![ageSlug] : undefined;
  const item = makeEvent({
    externalKey: String(e.id), title: e.title ?? '', startsAt, endsAt, allDay,
    startDate: allDay ? localStart : undefined,
    endDate: allDay ? addDays((e.end_date ?? e.start_date).slice(0, 10), 1) : undefined,
    tz, venueName: venue?.venue, address: venue?.address, town: venue?.city,
    lat: num(venue?.geo_lat), lng: num(venue?.geo_lng), url: typeof e.url === 'string' ? e.url : undefined,
    priceText: typeof e.cost === 'string' ? e.cost : undefined, hints: slugs, ageText, family: 'tribe',
  }, description);
  const startMs = Date.parse(startsAt);
  const endMs = endsAt ? Date.parse(endsAt) : startMs;
  return { item, city: (venue?.city ?? '').trim().toLowerCase(), slugs, cats, startMs, endMs };
}

export const adapter: Adapter = {
  family: 'tribe',
  version: 'tribe.2',
  async fetch(ctx: AdapterCtx): Promise<AdapterResult> {
    const { source, now } = ctx;
    const config = source.config;
    const base = typeof config.base === 'string' ? config.base.replace(/\/+$/, '') : '';
    if (!base) throw new Error('config_base_required');
    const tz = tzOf(config);
    const filter = filterOf(config);
    const ageByCat = ageTextByCategoryOf(config);
    const localTimes = config.localTimes === true;
    const cap = filter?.windowDays;
    const window = calendarWindow(now, tz, source, typeof cap === 'number' && Number.isInteger(cap) && cap > 0 ? cap : undefined);
    const end = addDays(window.until, -1); // Tribe takes an inclusive end date.
    const events: TribeEvent[] = [];
    const bodies: string[] = [];
    let failure: PageFailure | undefined;
    for (let page = 1; page <= source.page_cap; page++) {
      const q = new URLSearchParams({ start_date: window.from, end_date: end, per_page: '50', page: String(page) });
      let res;
      try {
        res = await ctx.fetch(`${base}/wp-json/tribe/events/v1/events?${q.toString()}`, { kind: 'api' });
      } catch (e) {
        failure = pageFailure(e);
        if (!failure) throw e;
        break;
      }
      if (res.status !== 200) {
        failure = { status: 'http_error', errorCode: 'page_http', httpStatus: res.status };
        break;
      }
      const body = decodeUtf8(res.body);
      try {
        const json = JSON.parse(body) as { events?: unknown; next_rest_url?: unknown };
        if (!Array.isArray(json?.events) || !json.events.every(e => e && typeof e === 'object')) throw new Error('bad_shape');
        events.push(...json.events);
        bodies.push(body);
        if (!json.next_rest_url) break;
        if (page === source.page_cap) failure = { status: 'parse_error', errorCode: 'page_cap' };
      } catch {
        failure = { status: 'parse_error', errorCode: 'bad_page' };
        break;
      }
    }

    let filtered = 0;
    const kept: SourceEvent[] = [];
    const towns = filter?.towns ? new Set(filter.towns.map((t) => String(t).trim().toLowerCase())) : undefined;
    const exclude = filter?.excludeCategorySlugs ? new Set(filter.excludeCategorySlugs.map((x) => String(x).trim().toLowerCase()).filter(Boolean)) : undefined;
    for (const e of events) {
      const m = toEvent(e, tz, eventVenue(e, config), ageByCat, localTimes);
      if (!m) {
        // An unreadable row might be a previously known event. Keep the other observations
        // without using this response as evidence that any event disappeared.
        failure ??= { status: 'parse_error', errorCode: 'invalid_event', httpStatus: 200 };
        continue;
      }
      if (filter) {
        if (towns && (m.city === '' || !towns.has(m.city))) { filtered++; continue; }
        if (typeof filter.maxDurationDays === 'number' && m.endMs - m.startMs > filter.maxDurationDays * 86_400_000) { filtered++; continue; }
        if (exclude && exclude.size > 0 && [...m.cats].some((c) => exclude.has(c))) { filtered++; continue; }
      }
      kept.push(m.item);
    }
    const items = dedupe(kept);
    const out: Partial<AdapterResult> = filter ? { filtered } : {};
    if (typeof filter?.maxItems === 'number' && items.length > filter.maxItems) {
      return { items: [], status: 'parse_error', errorCode: 'filter_cap', httpStatus: 200, ...coverage(window, window.from), ...out };
    }
    return { items, ...pageResult(failure, bodies.length > 0), ...coverage(window, failure ? window.from : window.until),
      contentHash: failure ? undefined : sha256Hex(bodies.join('\n')), ...out };
  },
};
