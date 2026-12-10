import { ANNOUNCEMENT_DAYS, addDays, localDate, makeEvent, sha256Hex, tzOf } from '../adapters/common';
import { validClock, validDate } from '../core/facts';
import { cleanTitle, decodeEntities, plainText, toUtcFromLocal } from '../core/normalize';
import { ManualLayout } from './manual';
import type { AdapterResult, SourceEvent } from '../types';

const collapse = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

interface VenueRow { displayName: string; name: string; address?: string; lat: number; lng: number }

const mdY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
function mdToIso(mdy: string): string | undefined {
  const m = mdY.exec(mdy.trim());
  if (!m) return undefined;
  const d = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return validDate(d) ? d : undefined;
}

const DT = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})$/;
function parseDt(raw: unknown): { date: string; time: string } | undefined {
  const s = typeof raw === 'string' ? raw : '';
  const m = DT.exec(s);
  if (!m || !validDate(m[1]) || !validClock(m[2])) return undefined;
  return { date: m[1], time: m[2] };
}

function daySpan(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}

function finish(items: SourceEvent[], dropped: Record<string, number>, body: string, candidates?: number): AdapterResult & { dropped: Record<string, number> } {
  if (candidates !== undefined && candidates > 0) {
    const malformed = (dropped.card_unparsed ?? 0) + (dropped.date_unparsed ?? 0) + (dropped.no_title ?? 0);
    if (malformed / candidates > 0.5) throw new ManualLayout();
  }
  return { items, status: 'ok', httpStatus: 200, contentHash: sha256Hex(body), filteredBy: dropped, dropped };
}

export function mapAlterra(text: string, cfg: Record<string, unknown>, now: Date): AdapterResult & { dropped: Record<string, number> } {
  const vars = [...text.matchAll(/<var\b[^>]*>/gi)];
  const hits = vars.filter((m) => {
    const tag = m[0];
    const cls = /\bclass\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? '';
    const tokens = cls.split(/\s+/);
    return tokens.includes('results') && tokens.includes('hidden');
  });
  if (hits.length !== 1) throw new ManualLayout();
  const start = hits[0].index! + hits[0][0].length;
  const endTag = '</var>';
  const end = text.indexOf(endTag, start);
  if (end < 0) throw new ManualLayout();
  const inner = decodeEntities(text.slice(start, end));
  let rows: unknown;
  try { rows = JSON.parse(inner); } catch { throw new ManualLayout(); }
  if (!Array.isArray(rows)) throw new ManualLayout();
  if (rows.length === 0) return finish([], {}, text);

  const tz = tzOf(cfg);
  const today = localDate(now, tz);
  const last = addDays(today, ANNOUNCEMENT_DAYS);
  const linkCfg = typeof cfg.link === 'string' ? cfg.link : '';
  const dropTypes = new Set((Array.isArray(cfg.dropTypes) ? cfg.dropTypes : []).map(String));
  const venues = (Array.isArray(cfg.venues) ? cfg.venues : []) as VenueRow[];
  const defaultLocation = String(cfg.defaultLocation ?? '');
  const town = typeof cfg.town === 'string' ? cfg.town : undefined;

  const dropped: Record<string, number> = {};
  const drop = (c: string) => { dropped[c] = (dropped[c] ?? 0) + 1; };
  const malformed: string[] = [];
  const items: SourceEvent[] = [];
  const keys = new Set<string>();

  for (const row of rows) {
    if (!row || typeof row !== 'object') { malformed.push('card_unparsed'); continue; }
    const o = row as Record<string, unknown>;
    const name = cleanTitle(plainText(String(o.name ?? '')));
    if (!name) { malformed.push('no_title'); continue; }
    const types = Array.isArray(o.types) ? o.types.map((t) => (t && typeof t === 'object' ? String((t as { name?: unknown }).name ?? '') : '')).filter(Boolean) : [];
    if (types.length > 0 && types.every((t) => dropTypes.has(t))) { drop('product'); continue; }
    const s = parseDt(o.startDateDateTime);
    const e = parseDt(o.endDateDateTime);
    if (!s || !e) { malformed.push('date_unparsed'); continue; }
    const sd = mdToIso(String(o.startDate ?? ''));
    const ed = mdToIso(String(o.endDate ?? ''));
    if (!sd || !ed || sd !== s.date || ed !== e.date) { malformed.push('card_unparsed'); continue; }
    if (typeof o.allDay !== 'boolean') { malformed.push('card_unparsed'); continue; }
    const allDay = o.allDay;
    let startsAt: string | undefined;
    let endsAt: string | undefined;
    let startDate: string | undefined;
    let endDate: string | undefined;

    if (allDay) {
      if (s.time !== '00:00:00') { malformed.push('card_unparsed'); continue; }
      if (e.date < s.date) { malformed.push('bad_range'); continue; }
      if (daySpan(s.date, e.date) > 3) { drop('long_range'); continue; }
      const mid = toUtcFromLocal(s.date, '00:00', tz);
      if (mid === 'dst_gap') { malformed.push('date_unparsed'); continue; }
      startsAt = mid;
      startDate = s.date;
      endDate = addDays(e.date, 1);
    } else {
      const su = toUtcFromLocal(s.date, s.time.slice(0, 5), tz);
      const eu = toUtcFromLocal(e.date, e.time.slice(0, 5), tz);
      if (su === 'dst_gap' || eu === 'dst_gap') { malformed.push('date_unparsed'); continue; }
      if (Date.parse(eu) > Date.parse(su)) {
        if (daySpan(s.date, e.date) > 3) { drop('long_range'); continue; }
        startsAt = su;
        endsAt = eu;
      } else if (s.date === e.date && e.time === '00:00:00') {
        startsAt = su;
      } else { malformed.push('bad_range'); continue; }
    }

    if (!startsAt) continue;
    const startDay = allDay ? s.date : s.date;
    if (allDay ? startDay < today : Date.parse(startsAt) < now.getTime()) { drop('past'); continue; }
    if (startDay > last) { drop('out_of_window'); continue; }

    const loc = (Array.isArray(o.locations) && o.locations[0] && typeof o.locations[0] === 'object'
      ? String((o.locations[0] as { displayName?: unknown }).displayName ?? '')
      : '') || defaultLocation;
    const v = venues.find((x) => x.displayName === loc);
    if (!v) { drop('venue_unmapped'); continue; }

    let link = linkCfg;
    try {
      const u = new URL(String(o.targetUrl ?? ''), 'https://www.palisadestahoe.com');
      if (u.protocol === 'https:' && u.hostname === 'www.palisadestahoe.com' && !u.search && !u.hash) link = u.toString();
    } catch { /* keep cfg.link */ }

    const fromTarget = link !== linkCfg;
    const key = fromTarget
      ? `alterra:www.palisadestahoe.com#${new URL(link).pathname}`
      : `alterra:www.palisadestahoe.com#${s.date}|${collapse(name)}`;
    if (keys.has(key)) { drop('duplicate'); continue; }
    keys.add(key);

    items.push(makeEvent({
      externalKey: key, title: name, startsAt, endsAt, allDay, startDate, endDate, tz,
      venueName: v.name, address: v.address, town, lat: v.lat, lng: v.lng, url: link,
      family: 'alterra_events', hints: types,
    }));
  }

  for (const c of malformed) drop(c);
  const parsed = rows.length;
  if (parsed > 0 && malformed.length / parsed > 0.5) throw new ManualLayout();

  const pairs = new Map<string, number>();
  for (const i of items) {
    const k = `${collapse(i.title)}|${i.venueName ?? ''}`;
    pairs.set(k, (pairs.get(k) ?? 0) + 1);
  }
  for (const i of items) {
    const k = `${collapse(i.title)}|${i.venueName ?? ''}`;
    if ((pairs.get(k) ?? 0) >= 2) i.seriesUid = `alterra:${collapse(i.title)}|${i.venueName ?? ''}`;
  }

  return finish(items, dropped, text);
}

export function mapParksCa(text: string, cfg: Record<string, unknown>, now: Date): AdapterResult & { dropped: Record<string, number> } {
  const head = /<h4[^>]*>\s*Upcoming Events\s*<\/h4>/gi;
  const matches = [...text.matchAll(head)];
  if (matches.length !== 1) throw new ManualLayout();
  const start = matches[0].index! + matches[0][0].length;
  const nextH4 = text.indexOf('<h4', start);
  const seg = nextH4 >= 0 ? text.slice(start, nextH4) : text.slice(start);
  const ul = /<ul class="list-unstyled">([\s\S]*?)<\/ul>/i.exec(seg);
  if (!ul) return finish([], {}, text);

  const tz = tzOf(cfg);
  const today = localDate(now, tz);
  const last = addDays(today, ANNOUNCEMENT_DAYS);
  const link = typeof cfg.link === 'string' ? cfg.link : '';
  const venue = cfg.venue && typeof cfg.venue === 'object' ? cfg.venue as { name?: string; address?: string; lat?: number; lng?: number } : {};
  const town = typeof cfg.town === 'string' ? cfg.town : undefined;
  let pageId = '503';
  try { pageId = new URL(link).searchParams.get('page_id') ?? pageId; } catch { /* */ }

  const dropped: Record<string, number> = {};
  const drop = (c: string) => { dropped[c] = (dropped[c] ?? 0) + 1; };
  const items: SourceEvent[] = [];
  const keys = new Set<string>();
  const lis = [...ul[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)];
  const candidates = lis.length;

  for (const li of lis) {
    const block = li[1];
    const times = [...block.matchAll(/<time\b[^>]*>/gi)];
    if (times.length !== 1) { drop(times.length === 0 ? 'card_unparsed' : 'card_unparsed'); continue; }
    const m = /<time datetime="(\d{4}-\d{2}-\d{2})">[^<]{1,20}<\/time>:\s*<a href="[^"]*">([^<]{1,200})<\/a>/i.exec(block);
    if (!m) { drop('card_unparsed'); continue; }
    if (!validDate(m[1])) { drop('date_unparsed'); continue; }
    const title = cleanTitle(plainText(m[2]));
    if (!title) { drop('no_title'); continue; }
    if (m[1] < today) { drop('past'); continue; }
    if (m[1] > last) { drop('out_of_window'); continue; }
    const key = `parks_ca:${pageId}#${m[1]}|${collapse(title)}`;
    if (keys.has(key)) { drop('duplicate'); continue; }
    keys.add(key);
    const mid = toUtcFromLocal(m[1], '00:00', tz);
    if (mid === 'dst_gap') { drop('date_unparsed'); continue; }
    items.push(makeEvent({
      externalKey: key, title, startsAt: mid, allDay: true, startDate: m[1], endDate: addDays(m[1], 1), tz,
      venueName: venue.name, address: venue.address, town, lat: venue.lat, lng: venue.lng, url: link, family: 'parks_ca_cards',
    }));
  }
  return finish(items, dropped, text, candidates);
}