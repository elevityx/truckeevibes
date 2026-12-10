// ChamberMaster: HTML list for discovery, then one direct per-event iCalendar (spec S1.9 icsChambermaster, A2 cadence 72h,
// A9-1 windowed discovery from the 60-day list, A9-2 details-page address).
import * as cheerio from 'cheerio';
import { FetchError } from '../core/politeFetch';
import type { Adapter, AdapterCtx, AdapterResult, SourceEvent } from '../types';
import { addDays, decodeUtf8, dedupe, localDate, sha256Hex, tzOf } from './common';
import { calendarWindow, coverage, pageFailure, pageResult, type PageFailure } from './calendarWindow';
import { parseIcs } from './ics';

const DETAIL = /^\/events\/details\/([A-Za-z0-9][A-Za-z0-9-]*-\d+)\/?$/;

const SOFT_DETAIL_ERRORS = new Set(['timeout', 'network', 'too_large']);

const squash = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const titleCase = (s: string) => s.split(' ').map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w)).join(' ');

/** schema.org PostalAddress from a ChamberMaster details page, or {} when absent or unusable. */
export function parseChamberDetailAddress(html: string): { address?: string; town?: string } {
  const $ = cheerio.load(html);
  const adr = $('[itemprop="location"]').first().find('[itemprop="address"]').first();
  const get = (k: string) => {
    const el = adr.find(`[itemprop="${k}"]`).first();
    return squash(el.attr('content') ?? el.text());
  };
  const street = get('streetAddress');
  if (adr.length === 0 || !street) return {};
  const loc = titleCase(get('addressLocality'));
  const town = /^[\p{L} .'-]{2,60}$/u.test(loc) ? loc : undefined;
  const rawRegion = get('addressRegion');
  const lower = rawRegion.toLowerCase();
  const region = lower === 'california' ? 'CA' : lower === 'nevada' ? 'NV' : rawRegion.length > 0 && rawRegion.length <= 20 ? rawRegion : '';
  const address = [street, town, [region, get('postalCode')].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  if (address.length > 160 || /[<>]/.test(address)) return {};
  return town ? { address, town } : { address };
}

export const adapter: Adapter = {
  family: 'ics_chambermaster',
  version: 'ics_chambermaster.4',
  async fetch(ctx: AdapterCtx): Promise<AdapterResult> {
    const listUrl = ctx.source.config.listUrl;
    if (typeof listUrl !== 'string' || !listUrl) throw new Error('config_listUrl_required');
    const cfgDays = ctx.source.config.windowDays;
    const tz = tzOf(ctx.source.config);
    const window = calendarWindow(ctx.now, tz, ctx.source, typeof cfgDays === 'number' && Number.isInteger(cfgDays) ? Math.max(1, cfgDays) : 45);
    // The Chamber list has its own publisher-defined horizon and page cap. A missing ID on this list
    // cannot establish a cancellation for a stored event.
    const scope = coverage(window, window.from);
    let list;
    try { list = await ctx.fetch(listUrl, { kind: 'html' }); }
    catch (e) {
      const failure = pageFailure(e);
      if (!failure) throw e;
      return { items: [], ...scope, ...pageResult(failure, false) };
    }
    if (list.status !== 200) return { items: [], ...scope, status: 'http_error', httpStatus: list.status };
    const base = new URL(listUrl);
    const origin = base.origin;
    const hosts = new Set(ctx.source.allowed_hosts.map((h) => h.toLowerCase()));

    // A9-1 step 2: a detail link on the list host or any allowed host; never search pages or ?rendermode= variants
    const idOf = (href: string | undefined): string | undefined => {
      let u: URL;
      try { u = new URL(href ?? '', listUrl); } catch { return undefined; }
      const h = u.hostname.toLowerCase();
      if (u.protocol !== 'https:' || (h !== base.hostname.toLowerCase() && !hosts.has(h)) || /rendermode/i.test(u.search)) return undefined;
      return DETAIL.exec(u.pathname)?.[1];
    };

    const $ = cheerio.load(decodeUtf8(list.body));
    const dated = new Map<string, string>();
    $('[itemtype]').each((_, el) => {
      if (!/schema\.org\/Event$/i.test($(el).attr('itemtype') ?? '')) return;
      let id: string | undefined;
      $(el).find('a[href]').each((__, a) => { id ??= idOf($(a).attr('href')); });
      const d = /^(\d{4}-\d{2}-\d{2})/.exec($(el).find('[itemprop="startDate"]').first().attr('content') ?? '')?.[1];
      if (id && d) { const prev = dated.get(id); dated.set(id, prev === undefined || d < prev ? d : prev); }
    });
    const ids: string[] = [];
    $('a[href]').each((_, el) => {
      const id = idOf($(el).attr('href'));
      if (id && !ids.includes(id)) ids.push(id);
    });

    // A9-1 step 4: window, earliest first, undated last (fail open)
    const lo = addDays(window.from, -1);
    const hi = addDays(window.until, -1);
    let filtered = 0;
    const kept: Array<{ id: string; d?: string; at: number }> = [];
    ids.forEach((id, at) => {
      const d = dated.get(id);
      if (d !== undefined && (d < lo || d > hi)) { filtered++; return; }
      kept.push({ id, d, at });
    });
    kept.sort((a, b) => (a.d === undefined ? (b.d === undefined ? 0 : 1) : b.d === undefined ? -1 : a.d < b.d ? -1 : a.d > b.d ? 1 : 0) || a.at - b.at);

    // A9-1 step 5: 1 list request; per event 1 ICS + at most 1 details page
    const budget = Math.max(0, Math.floor((ctx.source.page_cap - 1) / 2));
    let failure: PageFailure | undefined;
    const items: SourceEvent[] = [];
    const hashes: string[] = [];
    for (const { id } of kept.slice(0, budget)) {
      const details = `${origin}/events/details/${id}`;
      let res;
      try { res = await ctx.fetch(`${origin}/events/ical/${id}.ics`, { kind: 'feed' }); }
      catch (e) {
        failure = pageFailure(e);
        if (!failure) throw e;
        break;
      }
      if (res.status !== 200) {
        failure = { status: 'http_error', errorCode: 'detail_http', httpStatus: res.status };
        break;
      }
      let parsed;
      try { parsed = parseIcs(decodeUtf8(res.body), { now: ctx.now, family: ctx.source.family, tz, eventUrl: details, allowedHosts: ctx.source.allowed_hosts }); }
      catch { failure = { status: 'parse_error', errorCode: 'detail_parse' }; break; }
      hashes.push(sha256Hex(res.body));
      const mine: SourceEvent[] = [];
      for (const i of parsed.items) {
        if ((i.startDate ?? localDate(new Date(i.startsAt), tz)) >= window.until) { filtered++; continue; }
        mine.push({ ...i, url: details });
      }
      if (mine.some((i) => i.venueName && !i.address)) {
        try {
          const page = await ctx.fetch(details, { kind: 'html' });
          if ([401, 403, 429].includes(page.status)) {
            failure = { status: 'http_error', errorCode: 'detail_http', httpStatus: page.status };
          } else if (page.status === 200) {
            const a = parseChamberDetailAddress(decodeUtf8(page.body));
            if (a.address) {
              for (const i of mine) {
                if (i.venueName && !i.address) { i.address = a.address; if (a.town) i.town = a.town; }
              }
            }
          }
        } catch (e) {
          if (!(e instanceof FetchError && SOFT_DETAIL_ERRORS.has(e.code))) throw e;
        }
      }
      items.push(...mine);
      if (failure) break;
    }
    if (!failure && kept.length > budget) failure = { status: 'parse_error', errorCode: 'page_cap' };
    return { items: dedupe(items), ...scope, ...pageResult(failure, hashes.length > 0 || failure?.errorCode === 'page_cap'),
      contentHash: failure ? undefined : sha256Hex(hashes.join('\n')), filtered };
  },
};
