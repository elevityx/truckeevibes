// Webflow collection list reader with data-rc fields (B3b).
import { load } from 'cheerio';
import { inventoryCoverage } from './calendarWindow';
import type { Adapter, AdapterCtx, AdapterResult, SourceEvent } from '../types';
import { ANNOUNCEMENT_DAYS, localDate, decodeUtf8, makeEvent, tzOf } from './common';
import { dropContact, hasContact, validDate } from '../core/facts';
import { cleanTitle, plainText, toUtcFromLocal } from '../core/normalize';
import { ownHostUrl } from '../core/facts';

export interface WebflowConfig {
  listUrl: string;
  attr: string;
  tz: string;
  venue: { name: string; address: string; town: string; lat: number; lng: number };
}

const CONTAINER = /class="[^"]*\bw-dyn-items\b|class="[^"]*\bw-dyn-empty\b/;
const MONTHS = '(January|February|March|April|May|June|July|August|September|October|November|December)';
const FULL_DATE = new RegExp(`^${MONTHS} (\\d{1,2}), (\\d{4})$`);
const NO_YEAR = new RegExp(`^${MONTHS} (\\d{1,2})$`);
const PAGE_HREF = /^\/[A-Za-z0-9-]+(?:\/[A-Za-z0-9-]+)*$/;
// no_year is malformed too: a page with no years is layout_changed, never ok/0 (Amendment R2 item 2).
const MALFORMED = new Set(['no_title', 'date_unparsed', 'card_unparsed', 'no_year']);

function addDays(ymd: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)!;
  const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}

function monthDayYear(text: string): string | 'date_unparsed' | 'no_year' {
  const t = text.trim();
  const full = FULL_DATE.exec(t);
  if (full) {
    const month = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'].indexOf(full[1].toLowerCase()) + 1;
    const ymd = `${full[3]}-${String(month).padStart(2, '0')}-${String(+full[2]).padStart(2, '0')}`;
    return validDate(ymd) ? ymd : 'date_unparsed';
  }
  if (NO_YEAR.test(t)) return 'no_year';
  return 'date_unparsed';
}

function field(block: string, attr: string, rc: string): string[] {
  const re = new RegExp(`<div ${attr}="${rc}">([^<]*)</div>`, 'gi');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(block))) out.push(m[1]);
  return out;
}

function links(block: string, attr: string, rc: string): string[] {
  // Amendment R4: the anchor's attributes may come in either order.
  const anchors = block.match(/<a\s[^>]*>/gi) ?? [];
  const hasRc = new RegExp(`\\s${attr}="${rc}"`, 'i');
  const out: string[] = [];
  for (const a of anchors) {
    if (!hasRc.test(a)) continue;
    const h = /\shref="([^"]*)"/i.exec(a);
    if (h) out.push(h[1]);
  }
  return out;
}

function collapse(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function parseWebflowList(html: string, cfg: WebflowConfig, now: Date): AdapterResult & { filteredBy: Record<string, number> } {
  if (!CONTAINER.test(html)) return { items: [], status: 'parse_error', errorCode: 'layout_changed', filteredBy: {} };
  const listUrl = cfg.listUrl;
  const host = new URL(listUrl).hostname.toLowerCase();
  const hosts = [host];
  const tz = tzOf(cfg as unknown as Record<string, unknown>);
  const today = localDate(now, tz);
  const attr = cfg.attr || 'data-rc';
  const filteredBy: Record<string, number> = {};
  const drop = (code: string) => { filteredBy[code] = (filteredBy[code] ?? 0) + 1 };

  const parts = html.split(new RegExp(`<div ${attr}="item">`, 'i'));
  const preItems: SourceEvent[] = [];
  const keys = new Set<string>();
  let totalCards = 0;
  let malformedN = 0;
  const bump = (code: string) => {
    drop(code);
    if (MALFORMED.has(code)) malformedN++;
  };

  for (let i = 1; i < parts.length; i++) {
    totalCards++;
    const block = parts[i]!.split(new RegExp(`<div ${attr}="item">`, 'i'))[0] ?? parts[i]!;
    const names = field(block, attr, 'name');
    const dates = field(block, attr, 'date');
    const cats = field(block, attr, 'cat');
    const pages = links(block, attr, 'page');

    if (names.length !== 1 || dates.length !== 1 || cats.length > 1 || pages.length > 1) {
      bump('card_unparsed');
      continue;
    }

    const title = cleanTitle(plainText(names[0]!));
    if (!title) { bump('no_title'); continue; }

    const parsed = monthDayYear(dates[0]!);
    if (parsed === 'no_year') { bump('no_year'); continue; }
    if (parsed === 'date_unparsed') { bump('date_unparsed'); continue; }
    const ymd = parsed;

    if (ymd < today) { drop('past'); continue; }
    if (daysBetween(today, ymd) > ANNOUNCEMENT_DAYS) { drop('out_of_window'); continue; }

    const href = pages[0];
    if (hasContact(href, title)) { drop('contact_in_fact'); continue; }
    let url = listUrl;
    if (href && href !== '#' && PAGE_HREF.test(href)) url = `https://${host}${href}`;
    else if (href && href !== '#') url = listUrl;
    const own = ownHostUrl(url, hosts) ?? listUrl;
    url = own;

    const key = `webflow:${host}#${ymd}|${collapse(title)}`;
    if (keys.has(key)) { drop('duplicate'); continue; }
    keys.add(key);

    const startDate = ymd;
    const endDate = addDays(ymd, 1);
    const startsAt = toUtcFromLocal(ymd, '00:00', tz);
    if (startsAt === 'dst_gap') { bump('card_unparsed'); continue; }

    const hints = cats.length === 1 ? [plainText(cats[0]!).toLowerCase()] : undefined;

    preItems.push(makeEvent({
      externalKey: key,
      title,
      startsAt,
      allDay: true,
      startDate,
      endDate,
      tz,
      venueName: cfg.venue.name,
      address: cfg.venue.address,
      town: cfg.venue.town,
      lat: cfg.venue.lat,
      lng: cfg.venue.lng,
      url,
      hints,
      family: 'html_webflow',
    }));
  }

  if (totalCards > 0 && malformedN * 2 > totalCards) {
    return { items: [], status: 'parse_error', errorCode: 'layout_changed', filteredBy };
  }

  const { items, dropped } = dropContact(preItems);
  if (dropped) filteredBy.contact_in_fact = (filteredBy.contact_in_fact ?? 0) + dropped;

  const $ = load(html);
  const next = $('a.w-pagination-next[href], [rel~="next"][href]').length > 0;
  const candidates = $('.w-dyn-items > .w-dyn-item').filter((_, el) => {
    const row = $(el);
    const fields = row.children();
    if (fields.length !== 1) return true;
    // ASC also uses Webflow lists for each race's category chips and a separate directory of racing programs.
    if (fields.attr(attr) === 'cat-multi' && row.parents().is((__, parent) => $(parent).attr(attr) === 'item')) return false;
    return !(row.is('.at-event_collection > .at-event_grid > .at-event_holder') && fields.is('a.at-event-card[href]'));
  });
  const unknownLayout = candidates.length !== totalCards || (!totalCards && !$('.w-dyn-empty').length);
  const incomplete = next ? 'list_paginated' : unknownLayout ? 'layout_changed'
    : malformedN || filteredBy.contact_in_fact ? 'invalid_event' : undefined;
  return { items, status: 'ok', filteredBy, httpStatus: 200, ...inventoryCoverage(today, incomplete) };
}

export const adapter: Adapter = {
  family: 'html_webflow',
  version: 'html_webflow.2',
  async fetch(ctx: AdapterCtx): Promise<AdapterResult> {
    const raw = ctx.source.config;
    const listUrl = typeof raw.listUrl === 'string' ? raw.listUrl : '';
    if (!listUrl) throw new Error('config_listUrl_required');
    const venue = raw.venue as WebflowConfig['venue'];
    const cfg: WebflowConfig = {
      listUrl,
      attr: typeof raw.attr === 'string' ? raw.attr : 'data-rc',
      tz: tzOf(raw),
      venue,
    };
    const res = await ctx.fetch(listUrl, { kind: 'html' });
    if (res.status !== 200) return { items: [], status: 'http_error', httpStatus: res.status };
    const html = decodeUtf8(res.body);
    const out = parseWebflowList(html, cfg, ctx.now);
    const filtered = Object.values(out.filteredBy ?? {}).reduce((a, b) => a + b, 0);
    return { ...out, filtered, contentHash: undefined };
  },
};