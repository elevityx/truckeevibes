// Finalsite (TTUSD) month-page adapter (A12). Reads the server-rendered calendar pages, never the robots-disallowed `/fs/` ICS export.
// Only whole, successfully parsed months are authoritative. The school privacy filter applies before any item leaves the adapter.
import type { Adapter, AdapterCtx, AdapterResult } from '../types';
import { addDays, decodeUtf8, localDate, sha256Hex, tzOf } from './common';
import { calendarWindow, coverage, pageFailure, pageResult, type PageFailure } from './calendarWindow';
import { decodeEntities, toUtcFromLocal } from '../core/normalize';
import { filterSchoolItems, SCHOOLS, type RawOccurrence, type SchoolKey } from '../core/ttusd';

const OCCUR = /^(\d+)_(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)_(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)$/;
const ATTR = /\s([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const DAY_MS = 86_400_000;
function nextMonth(first: string): string {
  return addDays(first, 32).slice(0, 7) + '-01';
}

/**
 * Every `<a ...>` start tag, in one linear pass. A tag ends at the first `>` outside quotes; a tag that never ends (or has an
 * unterminated quote) is malformed and throws `Layout` after at most one scan to the end of the page.
 */
function anchorTags(html: string): string[] {
  const out: string[] = [];
  const lower = html.toLowerCase();
  let i = 0;
  for (;;) {
    const at = lower.indexOf('<a', i);
    if (at < 0) return out;
    const c = lower.charCodeAt(at + 2);
    if (!(c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 62 || c === 47)) { i = at + 2; continue; } // `<abbr`, `<article`...
    let j = at + 2;
    let q = 0;
    for (; j < html.length; j++) {
      const ch = html.charCodeAt(j);
      if (q) { if (ch === q) q = 0; } else if (ch === 34 || ch === 39) q = ch; else if (ch === 62) break;
    }
    if (j >= html.length) throw new Layout();
    out.push(html.slice(at, j + 1));
    i = j + 1;
  }
}

class Layout extends Error { constructor() { super('layout_changed'); } }

function attrsOf(tag: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const x of tag.matchAll(ATTR)) m.set(x[1].toLowerCase(), x[2] ?? x[3] ?? '');
  return m;
}

/** A strict ISO instant (`YYYY-MM-DDTHH:MM:SSZ`) as epoch ms, or undefined when it is not a real date. */
function instant(s: string): number | undefined {
  const ms = Date.parse(s);
  return Number.isFinite(ms) && new Date(ms).toISOString().replace('.000Z', 'Z') === s ? ms : undefined;
}

/** All event anchors of one page. Throws `Layout` on anything unexpected. */
function parsePage(html: string, tz: string, url: string, month: string): RawOccurrence[] {
  if (!html.includes('fsCalendarDaybox')) throw new Layout();
  // Some sites serve their current grid for every URL. Adjacent months can also
  // appear in the grid, so require the requested month to have the most day boxes.
  const months = new Map<string, number>();
  for (const tag of html.matchAll(/<(?:div|span)\b[^<>]{0,512}\bfsCalendarDate\b[^<>]{0,512}>/gi)) {
    const attrs = attrsOf(tag[0]);
    if (!(attrs.get('class') ?? '').split(/\s+/).includes('fsCalendarDate')) continue;
    const gridMonth = attrs.get('data-date')?.slice(0, 7)
      ?? (attrs.has('data-year') && attrs.has('data-month')
        ? `${attrs.get('data-year')}-${String(Number(attrs.get('data-month')) + 1).padStart(2, '0')}` : '');
    if (gridMonth) months.set(gridMonth, (months.get(gridMonth) ?? 0) + 1);
  }
  const requested = months.get(month.slice(0, 7)) ?? 0;
  if (!requested || [...months].some(([key, count]) => key !== month.slice(0, 7) && count >= requested)) throw new Layout();
  const out: RawOccurrence[] = [];
  let anchors = 0;
  for (const tag of anchorTags(html)) {
    const a = attrsOf(tag);
    if (!(a.get('class') ?? '').split(/\s+/).includes('fsCalendarEventLink')) continue;
    anchors++;
    const title = decodeEntities(a.get('title') ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    const m = OCCUR.exec(a.get('data-occur-id') ?? '');
    if (!title || !m) throw new Layout();
    const s = instant(m[2]);
    const e = instant(m[3]);
    // Finalsite renders an event with no end time as end == start (TLE, 2026-10); that is a timed item without `endsAt`.
    if (s === undefined || e === undefined || e < s) throw new Layout();
    const midnight = m[2].endsWith('T00:00:00Z') && m[3].endsWith('T00:00:00Z');
    if (midnight && e === s) throw new Layout(); // neither the all-day nor the no-end-time encoding: fail closed
    const allDay = midnight && (e - s) % DAY_MS === 0;
    const o: RawOccurrence = { externalKey: `${m[1]}#${m[2]}`, title, allDay, startsAt: m[2], url };
    if (allDay) {
      o.startDate = m[2].slice(0, 10);
      o.endDate = m[3].slice(0, 10);
      const local = toUtcFromLocal(o.startDate, '00:00', tz);
      if (local === 'dst_gap') throw new Layout();
      o.startsAt = local;
    } else if (e > s) {
      o.endsAt = m[3];
    }
    out.push(o);
  }
  if ((html.match(/data-occur-id\s*=/gi) ?? []).length !== anchors) throw new Layout();
  return out;
}

export const adapter: Adapter = {
  family: 'html_finalsite',
  version: 'html_finalsite.2',
  async fetch(ctx: AdapterCtx): Promise<AdapterResult> {
    const { source, now } = ctx;
    const config = source.config;
    const calendarUrl = typeof config.calendarUrl === 'string' ? config.calendarUrl : '';
    if (!calendarUrl) throw new Error('config_calendarUrl_required');
    const school = config.school;
    if (typeof school !== 'string' || !Object.prototype.hasOwnProperty.call(SCHOOLS, school)) throw new Error('config_school_unknown');
    if (config.allowlist !== 'ttusd') throw new Error('config_allowlist_unknown'); // mandatory: fail closed
    const tz = tzOf(config);

    const window = calendarWindow(now, tz, source);
    let month = window.from.slice(0, 7) + '-01';
    let until = window.from;
    let failure: PageFailure | undefined;
    const bodies: string[] = [];
    const byId = new Map<string, RawOccurrence>();
    for (let n = 0; n < 3 && month < window.until; n++) {
      try {
        const res = await ctx.fetch(`${calendarUrl}?cal_date=${month}`, { kind: 'html' });
        if (res.status !== 200) {
          failure = { status: 'http_error', errorCode: 'month_http', httpStatus: res.status };
          break;
        }
        const html = decodeUtf8(res.body);
        const occurrences = parsePage(html, tz, calendarUrl, month);
        for (const o of occurrences) if (!byId.has(o.externalKey)) byId.set(o.externalKey, o);
        bodies.push(html);
        month = nextMonth(month);
        until = month < window.until ? month : window.until;
      } catch (e) {
        failure = e instanceof Layout ? { status: 'parse_error', errorCode: 'layout_changed' } : pageFailure(e);
        if (!failure) throw e;
        break;
      }
    }

    // A month grid can show adjacent dates. Its positive observations are useful, but only the
    // completely read portion of the requested window may count toward a missing event.
    const earliest = addDays(window.from, -1);
    const latest = addDays(window.from, 90);
    const inWindow = [...byId.values()].filter(o => {
      const day = o.startDate ?? localDate(new Date(o.startsAt), tz);
      return day >= earliest && day < latest;
    });
    const { items, filtered } = filterSchoolItems(inWindow, school as SchoolKey, tz, now);
    return { items, filtered, ...coverage(window, until), ...pageResult(failure, bodies.length > 0),
      contentHash: failure ? undefined : sha256Hex(bodies.join('\n')) };
  },
};
