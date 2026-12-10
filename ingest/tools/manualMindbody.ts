// Mindbody class-schedule widget mapper (Coverage Gaps B4, Spec_Coverage_Gaps_B4 §1.2).
import { createHash } from 'node:crypto';
import * as cheerio from 'cheerio';
import type { AnyNode } from 'domhandler';
import { addDays, dedupe, localDate, makeEvent, sha256Hex, tzOf } from '../adapters/common';
import { validClock, validDate } from '../core/facts';
import { plainText, toUtcFromLocal } from '../core/normalize';
import { ManualLayout } from './manual';
import type { AdapterResult, SourceEvent } from '../types';

export class ConfigMindbodyInvalid extends Error {
  readonly code = 'config_mindbody_invalid' as const;
  constructor(message = 'config_mindbody_invalid') {
    super(message);
  }
}

const WIDGET_ID = /^[a-z0-9]{6,20}$/;
const MBO_ID = /^\d{1,12}$/;
const LOCAL_DT = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/;
const NOT_PUBLIC = /\bmembers?\s*only\b|\bvolunteers?\b|\bclean[\s-]*up\b|\bmentor hours\b/i;
const KIDS_NAME = /\bkids?\b|\byouth\b|\bchildren\b/i;
const MALFORMED_CODES = ['card_unparsed', 'date_unparsed', 'bad_range', 'no_title'] as const;

const TYPE_HINTS: Record<string, string[]> = {
  textiles: ['arts'],
  'textiles shop': ['arts', 'learning'],
  jewelry: ['arts'],
  metal: ['arts'],
  'metal shop': ['arts', 'learning'],
  'wood shop': ['arts', 'learning'],
  learning: ['learning'],
  'public tour': ['community'],
};

function weeksOf(cfg: Record<string, unknown>): number {
  const w = cfg.weeks;
  if (typeof w !== 'number' || !Number.isInteger(w) || w < 1 || w > 6) throw new ConfigMindbodyInvalid();
  return w;
}

export function mindbodyUrls(cfg: Record<string, unknown>, now: Date): string[] {
  const widgetId = typeof cfg.widgetId === 'string' ? cfg.widgetId : '';
  if (!WIDGET_ID.test(widgetId)) throw new ConfigMindbodyInvalid();
  const weeks = weeksOf(cfg);
  const tz = tzOf(cfg);
  const start = localDate(now, tz);
  const out: string[] = [];
  for (let w = 0; w < weeks; w++) {
    const d = addDays(start, 7 * w);
    out.push(`https://widgets.mindbodyonline.com/widgets/schedules/${widgetId}/load_markup?options%5Bstart_date%5D=${d}`);
  }
  return out;
}

/** Mindbody title cleaning: keep the first hyphen segment; strip price/session metadata from later segments; drop if $ remains. */
export function cleanTitle(s: string): string {
  const parts = s.split(/\s+-\s*|\s*-\s+/);
  const kept = [parts[0] ?? ''];
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i]!;
    if (/\$\s?\d/.test(seg)) continue;
    if (/^\d+\s+(days?|sessions?)$/i.test(seg)) continue;
    if (/^all materials included$/i.test(seg)) continue;
    if (/free to members?/i.test(seg)) continue;
    kept.push(seg);
  }
  const t = kept.join(' - ').replace(/\s+/g, ' ').trim();
  if (/\$/.test(t)) return '';
  if (t.length <= 80) return t;
  let cut = t.slice(0, 79);
  cut = cut.replace(/\s+\S*$/, '').trim();
  return cut === '' ? `${t.slice(0, 79)}…` : `${cut}…`;
}

function typeLabel(el: cheerio.Cheerio<AnyNode>): string {
  const raw = plainText(el.find('.bw-session__type').first().text());
  return raw.replace(/-+\s*$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function rawName(el: cheerio.Cheerio<AnyNode>): string {
  const clone = el.find('.bw-session__name').first().clone();
  clone.find('.bw-session__type, .bw-session__canceled').remove(); // a hidden "Cancelled" label must never reach the title (Bugbot on #106)
  return plainText(clone.text()).replace(/\s+/g, ' ').trim();
}

function seriesUid(widgetId: string, cleaned: string): string {
  const h = createHash('sha256').update(cleaned.toLowerCase()).digest('hex').slice(0, 10);
  return `mindbody:${widgetId}#n${h}`;
}

function parseLocalDt(raw: string, tz: string): string | 'dst_gap' | null {
  const m = LOCAL_DT.exec(raw);
  if (!m || !validDate(m[1]!) || !validClock(`${m[2]}:00`)) return null;
  const r = toUtcFromLocal(m[1]!, m[2]!, tz);
  return r === 'dst_gap' ? 'dst_gap' : r;
}

interface VenueCfg { name?: string; address?: string; lat?: number; lng?: number }
const venueOf = (cfg: Record<string, unknown>): VenueCfg => {
  const v = cfg.venue;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as VenueCfg) : {};
};
const hintsOf = (c: Record<string, unknown>) => (Array.isArray(c.hints) ? c.hints.filter((h): h is string => typeof h === 'string').slice(0, 5) : []);

export function mapMindbody(
  bodies: { url: string; text: string }[],
  cfg: Record<string, unknown>,
  now: Date,
  expectedWeek?: string,
): AdapterResult & { dropped: Record<string, number> } {
  const widgetId = typeof cfg.widgetId === 'string' ? cfg.widgetId : '';
  if (!WIDGET_ID.test(widgetId)) throw new ConfigMindbodyInvalid();
  const weeks = weeksOf(cfg);
  const tz = tzOf(cfg);
  const link = typeof cfg.link === 'string' && /^https:\/\//.test(cfg.link) ? cfg.link : '';
  if (!link) throw new Error('config_link');
  const venue = venueOf(cfg);
  const town = typeof cfg.town === 'string' ? cfg.town : undefined;
  const baseHints = hintsOf(cfg);
  const today = localDate(now, tz);
  const lastDay = addDays(today, 7 * weeks);
  const dropped: Record<string, number> = {};
  const drop = (c: string) => { dropped[c] = (dropped[c] ?? 0) + 1; };
  const items: SourceEvent[] = [];
  const seen = new Set<string>();
  let candidates = 0;

  for (const { text } of bodies) {
    let json: { class_sessions?: unknown };
    try {
      const j = JSON.parse(text) as unknown;
      if (!j || typeof j !== 'object') throw new ManualLayout();
      json = j as { class_sessions?: unknown };
    } catch (e) {
      if (e instanceof ManualLayout) throw e;
      throw new ManualLayout();
    }
    if (typeof json.class_sessions !== 'string') throw new ManualLayout();
    const $ = cheerio.load(json.class_sessions);
    if ($('.bw-widget__day').length === 0) throw new ManualLayout();
    if (expectedWeek) {
      const until = addDays(expectedWeek, 7);
      const dates = $('.bw-widget__day .bw-widget__date').toArray().map(node =>
        /(?:^|\s)date-(\d{4}-\d{2}-\d{2})(?:\s|$)/.exec($(node).attr('class') ?? '')?.[1]);
      if (!dates.some(day => day && day >= expectedWeek && day < until)) throw new ManualLayout();
    }

    $('.bw-session').each((_, node) => {
      const el = $(node);
      if (el.hasClass('bw-session--empty')) return;
      candidates++;
      const mbo = String(el.attr('data-bw-widget-mbo-class-id') ?? '');
      if (!MBO_ID.test(mbo)) { drop('card_unparsed'); return; }

      const startRaw = el.find('time.hc_starttime').attr('datetime') ?? '';
      const endRaw = el.find('time.hc_endtime').attr('datetime') ?? '';
      if (!startRaw || !endRaw) { drop('date_unparsed'); return; }
      const startsAt = parseLocalDt(startRaw, tz);
      if (startsAt === null || startsAt === 'dst_gap') { drop('date_unparsed'); return; }
      const endsAt = parseLocalDt(endRaw, tz);
      if (endsAt === null || endsAt === 'dst_gap') { drop('date_unparsed'); return; }
      if (endsAt <= startsAt || Date.parse(endsAt) - Date.parse(startsAt) > 12 * 3_600_000) { drop('bad_range'); return; }

      const raw = rawName(el);
      if (NOT_PUBLIC.test(raw)) { drop('not_public'); return; }

      const cleaned = cleanTitle(raw);
      if (/\$/.test(cleaned) || cleaned.length < 3) {
        if (/\$/.test(cleaned) || /\$/.test(raw)) drop('price_in_title');
        else drop(cleaned === '' ? 'no_title' : 'no_title');
        return;
      }

      const localStart = startRaw.slice(0, 10);
      if (localStart < today) { drop('started'); return; }
      if (localStart > lastDay) { drop('out_of_window'); return; }
      if (Date.parse(startsAt) <= now.getTime()) { drop('started'); return; }

      const key = `mindbody:${widgetId}#${mbo}`;
      if (seen.has(key)) { drop('duplicate'); return; }
      seen.add(key);

      const cancelled = /\bbw-session--canceled\b/.test(el.attr('class') ?? '')
        || el.hasClass('bw-session--canceled');
      const tl = typeLabel(el);
      const typeHints = TYPE_HINTS[tl] ?? (tl === 'announcment' || tl === 'announcement' ? [] : []);
      const hintSet = new Set<string>([...baseHints, ...typeHints]);
      if (KIDS_NAME.test(raw)) hintSet.add('audience:kids');

      items.push(makeEvent({
        externalKey: key,
        title: cleaned,
        startsAt,
        endsAt,
        allDay: false,
        tz,
        venueName: venue.name,
        address: venue.address,
        town,
        lat: venue.lat,
        lng: venue.lng,
        url: link,
        hints: [...hintSet],
        family: 'mindbody_widget',
        cancelled,
        seriesUid: seriesUid(widgetId, cleaned),
      }));
    });
  }

  if (candidates > 0) {
    const malformed = MALFORMED_CODES.reduce((n, c) => n + (dropped[c] ?? 0), 0);
    if (malformed / candidates > 0.5) throw new ManualLayout();
  }

  const bodyConcat = bodies.map((b) => b.text).join('\n');
  return { items: dedupe(items), status: 'ok', httpStatus: 200, contentHash: sha256Hex(bodyConcat), filteredBy: dropped, dropped };
}