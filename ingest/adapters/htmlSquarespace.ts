// Squarespace event list page reader (B3b). One GET of config.listUrl; facts only.
import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';
import { inventoryCoverage } from './calendarWindow';
import type { Adapter, AdapterCtx, AdapterResult, SourceEvent } from '../types';
import { ANNOUNCEMENT_DAYS, localDate, decodeUtf8, makeEvent, tzOf } from './common';
import { dropContact, hasContact, validClock, validDate } from '../core/facts';
import { cleanTitle, plainText, toUtcFromLocal } from '../core/normalize';

export interface SquarespaceConfig {
  listUrl: string;
  tz: string;
  defaultCategories?: string[];
  venue?: { name: string; address: string; town?: string; lat: number; lng: number };
}

const MALFORMED = new Set(['no_title', 'date_unparsed', 'bad_range', 'card_unparsed', 'time_unparsed']);
const CONTAINER = /<div class="eventlist eventlist--(?:upcoming|past)"/;
const TIME_CLASS = new Set(['event-date', 'event-time-localized-start', 'event-time-localized-end', 'event-time-localized']);
const CLOCK_TEXT = /^(?:1[0-2]|[1-9]):([0-5]\d)[ \u00a0\u202f]?([AP]M)$/i;
function hrefOk(href: string, base: string): boolean {
  const esc = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${esc}/[A-Za-z0-9][A-Za-z0-9-]{0,150}$`).test(href);
}

function addDays(ymd: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)!;
  const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}

function outWindow(today: string, d: string): boolean {
  return daysBetween(today, d) > ANNOUNCEMENT_DAYS;
}

function parseClock(text: string): string | undefined {
  const t = text.replace(/[\u00a0\u202f]/g, ' ').trim();
  const m = CLOCK_TEXT.exec(t);
  if (!m) return undefined;
  let h = Number(t.slice(0, t.indexOf(':')).trim());
  const min = m[1];
  const ap = m[2].toUpperCase();
  if (ap === 'PM' && h !== 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  const hhmm = `${String(h).padStart(2, '0')}:${min}`;
  return validClock(hhmm) ? hhmm : undefined;
}

function collapse(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

interface TimeRow { cls: string; d: string; text: string }

function collectTimes($: cheerio.CheerioAPI, el: Element): { times: TimeRow[]; bad: boolean } {
  const times: TimeRow[] = [];
  for (const t of $(el).find('time').toArray()) {
    const cls = ($(t).attr('class') ?? '').trim();
    if (!TIME_CLASS.has(cls)) return { times: [], bad: true };
    times.push({ cls, d: $(t).attr('datetime') ?? '', text: $(t).text() });
  }
  return { times, bad: false };
}

/** Every event-date on the card (at most two; D1 == D2 is allowed here and decided per shape) → else bad. */
function eventDates(times: TimeRow[]): string[] | 'bad' {
  const rows = times.filter((t) => t.cls === 'event-date');
  if (rows.length > 2) return 'bad';
  return rows.map((r) => r.d);
}

function parseVenue(articleHtml: string, cfg: SquarespaceConfig): { venueName?: string; address?: string; town?: string; lat?: number; lng?: number } {
  const li = /<li[^>]*eventlist-meta-address[^>]*>([\s\S]*?)<\/li>/i.exec(articleHtml);
  if (!li) {
    if (!cfg.venue) return {};
    return {
      venueName: cfg.venue.name,
      address: cfg.venue.address,
      town: cfg.venue.town,
      lat: cfg.venue.lat,
      lng: cfg.venue.lng,
    };
  }
  const chunk = li[1];
  const map = (
    /<a[^>]*class="[^"]*\beventlist-meta-address-maplink\b[^"]*"[^>]*href="([^"]*)"/i.exec(chunk)
    ?? /<a[^>]*href="([^"]*)"[^>]*class="[^"]*\beventlist-meta-address-maplink\b/i.exec(chunk)
  );
  let address: string | undefined;
  if (map) {
    const raw = map[1];
    const qm = /[?&]q=([^"&]+)/i.exec(raw);
    let q = '';
    if (qm) {
      const rawQ = qm[1].replace(/\+/g, ' ');
      // Amendment R4: invalid percent-encoding keeps the raw text instead of aborting the list (facts.ts stays byte-identical).
      try { q = decodeURIComponent(rawQ); } catch { q = rawQ; }
    }
    if (q) address = plainText(q).replace(/\s+United States\s*$/i, '').replace(/\s+/g, ' ').trim();
  }
  if (!address) {
    const spans = [...chunk.matchAll(/<span class="eventlist-meta-address-line[^"]*">([^<]*)<\/span>/gi)].map((x) => plainText(x[1]));
    if (spans.length) address = spans.join(', ').replace(/\s+United States\s*$/i, '').replace(/\s+/g, ' ').trim();
  }
  const before = chunk.split(/<span class="eventlist-meta-address-line"|<a\s/i)[0] ?? '';
  const venueName = plainText(before.replace(/\(map\)\s*$/i, ''));
  if (venueName) {
    return { venueName, address, town: cfg.venue?.town };
  }
  if (cfg.venue) {
    // Amendment R4: the fallback pin and name apply only when the card has no address or the same address as cfg.venue.
    if (!address || sameAddress(address, cfg.venue.address)) {
      return {
        venueName: cfg.venue.name,
        address: address ?? cfg.venue.address,
        town: cfg.venue.town,
        lat: cfg.venue.lat,
        lng: cfg.venue.lng,
      };
    }
    // Its own place: named after the card's town (as the cfg fallback is), never a street line; geocoded from the address.
    const parts = address.split(',').map((s) => s.trim()).filter(Boolean);
    const town = parts.slice(0, -1).find((s) => !/\d/.test(s) && !/^[A-Z]{2}$/.test(s));
    return { venueName: town, address, town };
  }
  return { address };
}

function sameAddress(a: string, b: string | undefined): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[\s,]+/g, ' ').replace(/\s\d{5}(?:-\d{4})?$/, '').trim();
  return b !== undefined && norm(a) === norm(b);
}

function ownLink(href: string, host: string, base: string, listUrl: string): string {
  if (!hrefOk(href, base)) return listUrl;
  return `https://${host}${href}`;
}

type Drop = string;

export function parseSquarespaceList(html: string, cfg: SquarespaceConfig, now: Date): AdapterResult & { filteredBy: Record<string, number> } {
  if (!CONTAINER.test(html)) return { items: [], status: 'parse_error', errorCode: 'layout_changed', filteredBy: {} };
  const listUrl = cfg.listUrl;
  const { hostname: host, pathname } = new URL(listUrl);
  const base = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const tz = tzOf(cfg as unknown as Record<string, unknown>);
  const today = localDate(now, tz);
  const filteredBy: Record<string, number> = {};
  const drop = (code: Drop) => { filteredBy[code] = (filteredBy[code] ?? 0) + 1; };

  const $ = cheerio.load(html);
  const articles = $('article.eventlist-event').toArray();
  let candidateCards = 0;
  let malformedN = 0;
  const preItems: SourceEvent[] = [];
  const keys = new Set<string>();

  for (const el of articles) {
    const $a = $(el);
    const article = $.html(el);
    const classes = $a.attr('class') ?? '';
    if (/\beventlist-event--past\b/.test(classes)) {
      drop('past');
      continue;
    }
    candidateCards++;
    const href = $a.find('a.eventlist-title-link').attr('href') ?? '';
    const title = cleanTitle(plainText($a.find('a.eventlist-title-link').text()));
    if (!title) { drop('no_title'); malformedN++; continue; }

    const { times, bad: badClass } = collectTimes($, el);
    if (badClass) { drop('card_unparsed'); malformedN++; continue; }

    let badDate = false;
    for (const t of times) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(t.d) || !validDate(t.d)) badDate = true;
    }
    if (badDate) { drop('date_unparsed'); malformedN++; continue; }
    const dateList = eventDates(times);
    if (dateList === 'bad') { drop('card_unparsed'); malformedN++; continue; }
    const dates = dateList;
    const starts = times.filter((t) => t.cls === 'event-time-localized-start');
    const ends = times.filter((t) => t.cls === 'event-time-localized-end');
    const localized = times.filter((t) => t.cls === 'event-time-localized');

    if (starts.length > 1 || ends.length > 1 || localized.length > 2) {
      drop('card_unparsed'); malformedN++; continue;
    }
    if (localized.length === 1 || (localized.length > 0 && (starts.length > 0 || ends.length > 0))) {
      drop('card_unparsed'); malformedN++; continue;
    }

    let d1: string | undefined;
    let allDay = false;
    let startsAt: string | undefined;
    let endsAt: string | undefined;
    let startDate: string | undefined;
    let endDate: string | undefined;
    let parsed = true;

    const bump = (code: Drop) => { drop(code); if (MALFORMED.has(code)) malformedN++; parsed = false; };

    if (dates.length === 1 && starts.length === 0 && ends.length === 0 && localized.length === 0) {
      // shape A
      d1 = dates[0];
      allDay = true;
      startDate = d1;
      endDate = addDays(d1, 1);
      const m = toUtcFromLocal(d1, '00:00', tz);
      if (m === 'dst_gap') { bump('card_unparsed'); continue; }
      startsAt = m;
    } else if (dates.length === 1 && (starts.length > 0 || ends.length > 0) && localized.length === 0) {
      // shape B
      d1 = dates[0];
      if (starts.length === 1 && starts[0].d !== d1) { bump('card_unparsed'); continue; }
      if (ends.length === 1 && ends[0].d !== d1) { bump('card_unparsed'); continue; }
      const st = starts.length === 1 ? parseClock(starts[0].text) : undefined;
      const en = ends.length === 1 ? parseClock(ends[0].text) : undefined;
      if (starts.length === 1 && !st) { bump('time_unparsed'); continue; }
      if (ends.length === 1 && !en) { bump('time_unparsed'); continue; }
      if (!st && starts.length === 1) { bump('time_unparsed'); continue; }
      if (starts.length === 0) { bump('card_unparsed'); continue; }
      const sUtc = toUtcFromLocal(d1, st!, tz);
      if (sUtc === 'dst_gap') { bump('card_unparsed'); continue; }
      startsAt = sUtc;
      allDay = false;
      if (ends.length === 1 && en) {
        const eUtc = toUtcFromLocal(d1, en, tz);
        if (eUtc === 'dst_gap') { bump('card_unparsed'); continue; }
        const sMs = Date.parse(startsAt);
        const eMs = Date.parse(eUtc);
        if (eMs < sMs) { bump('bad_range'); continue; }
        if (eMs > sMs) endsAt = eUtc;
      }
    } else if (dates.length === 2 && localized.length === 2 && starts.length === 0 && ends.length === 0) {
      // shape C: two event-date rows (D1 == D2 allowed) and two event-time-localized elements, in order
      const [da, db] = dates;
      const t1 = parseClock(localized[0]!.text);
      const t2 = parseClock(localized[1]!.text);
      if (!t1 || !t2) { bump('time_unparsed'); continue; }
      if (localized[0]!.d !== da || localized[1]!.d !== db) { bump('card_unparsed'); continue; }
      if (db < da) { bump('bad_range'); continue; }
      const span = daysBetween(da, db);
      if (span > 3) { drop('long_range'); continue; }
      const sUtc = toUtcFromLocal(da, t1, tz);
      if (sUtc === 'dst_gap') { bump('card_unparsed'); continue; }
      startsAt = sUtc;
      allDay = false;
      d1 = da;
      const eUtc = toUtcFromLocal(db, t2, tz);
      if (eUtc === 'dst_gap') { bump('card_unparsed'); continue; }
      if (Date.parse(eUtc) <= Date.parse(startsAt)) { bump('bad_range'); continue; }
      endsAt = eUtc;
    } else if (dates.length === 2 && localized.length === 0 && starts.length === 0 && ends.length === 0) {
      // shape D (two event-date rows, no time elements); a repeated same-day row is not a range
      const [da, db] = dates;
      if (da === db) { bump('card_unparsed'); continue; }
      if (db < da) { bump('bad_range'); continue; }
      const span = daysBetween(da, db);
      if (span > 3) { drop('long_range'); continue; }
      d1 = da;
      allDay = true;
      startDate = da;
      endDate = addDays(db, 1);
      const m = toUtcFromLocal(da, '00:00', tz);
      if (m === 'dst_gap') { bump('card_unparsed'); continue; }
      startsAt = m;
    } else {
      bump('card_unparsed');
      continue;
    }

    if (!parsed || !d1 || !startsAt) continue;

    if (!allDay && Date.parse(endsAt ?? startsAt) < now.getTime()) { drop('past'); continue; }
    if (allDay && endDate && endDate <= today) { drop('past'); continue; }
    if (allDay && !endDate && d1 < today) { drop('past'); continue; }
    if (outWindow(today, d1)) { drop('out_of_window'); continue; }

  if (hasContact(href, title)) { drop('contact_in_fact'); continue; }

    const url = ownLink(href, host, base, listUrl);
    const key = href && url !== listUrl ? `sqs:${host}#${href}` : `sqs:${host}#${d1}|${collapse(title)}`;
    if (keys.has(key)) { drop('duplicate'); continue; }
    keys.add(key);

    const venue = parseVenue(article, cfg);
    if (!venue.venueName && !cfg.venue) { drop('no_venue'); continue; }

    preItems.push(makeEvent({
      externalKey: key,
      title,
      startsAt,
      endsAt,
      allDay,
      startDate,
      endDate,
      tz,
      venueName: venue.venueName,
      address: venue.address,
      town: venue.town,
      lat: venue.lat,
      lng: venue.lng,
      url,
      family: 'html_squarespace',
    }));
  }

  if (candidateCards > 0 && malformedN * 2 > candidateCards) {
    return { items: [], status: 'parse_error', errorCode: 'layout_changed', filteredBy };
  }

  const { items, dropped } = dropContact(preItems);
  if (dropped) filteredBy.contact_in_fact = (filteredBy.contact_in_fact ?? 0) + dropped;

  const next = $('a.eventlist-pagination-link--next[href], [rel~="next"][href], .eventlist-pagination a[href]').length > 0;
  // Squarespace drops the upcoming container when there is nothing upcoming, leaving only its two section comments back to back
  // (artsfortheschools.org 2026-12-28: calendar genuinely empty). That is a complete, empty inventory, not an unknown layout.
  const emptyUpcoming = /<!--\s*Upcoming Events\s*-->\s*<!--\s*Past Events\s*-->/i.test(html);
  const unknownLayout = !$('.eventlist--upcoming').length && !emptyUpcoming;
  const incomplete = next ? 'list_paginated' : unknownLayout ? 'upcoming_list_missing'
    : malformedN || filteredBy.contact_in_fact || filteredBy.no_venue ? 'invalid_event' : undefined;
  return { items, status: 'ok', filteredBy, httpStatus: 200, ...inventoryCoverage(today, incomplete) };
}

export const adapter: Adapter = {
  family: 'html_squarespace',
  version: 'html_squarespace.1',
  async fetch(ctx: AdapterCtx): Promise<AdapterResult> {
    const raw = ctx.source.config;
    const listUrl = typeof raw.listUrl === 'string' ? raw.listUrl : '';
    if (!listUrl) throw new Error('config_listUrl_required');
    const cfg: SquarespaceConfig = {
      listUrl,
      tz: tzOf(raw),
      defaultCategories: Array.isArray(raw.defaultCategories) ? raw.defaultCategories as string[] : undefined,
      venue: raw.venue as SquarespaceConfig['venue'] | undefined,
    };
    const res = await ctx.fetch(listUrl, { kind: 'html' });
    if (res.status !== 200) return { items: [], status: 'http_error', httpStatus: res.status };
    const html = decodeUtf8(res.body);
    const out = parseSquarespaceList(html, cfg, ctx.now);
    const filtered = Object.values(out.filteredBy ?? {}).reduce((a, b) => a + b, 0);
    return { ...out, filtered, contentHash: undefined };
  },
};