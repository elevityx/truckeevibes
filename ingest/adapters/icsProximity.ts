// Proximity platform public ICS subscribe feeds (Lift Workspace #166): one conditional GET and Lift-specific cleanup.
import ICAL from 'ical.js';
import type { Adapter, AdapterCtx, AdapterResult, SourceEvent } from '../types';
import { localDate, tzOf, decodeUtf8, DEFAULT_TZ } from './common';
import { fetchIcsFeed, icsCoverage } from './feeds';
import { isValidZone } from '../core/normalize';

const MS_DAY = 86_400_000;
const TITLE_PREFIX =
  /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:\s*[-–—]\s*\d{1,2}(?:st|nd|rd|th)?)?\s*[-–—|]\s*(?=\p{L})/iu;

type DropReason = 'members_only' | 'private' | 'series_span';
type Verdict = 'keep' | DropReason;

interface VenueCfg { name: string; address: string; town: string }

const bad = () => new Error('config_proximity_invalid');

function validateConfig(ctx: AdapterCtx): { icsUrl: string; tz: string; venue: VenueCfg } {
  const c = ctx.source.config;
  if (typeof c.icsUrl !== 'string' || !c.icsUrl) throw bad();
  let u: URL;
  try { u = new URL(c.icsUrl); } catch { throw bad(); }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.port !== '') throw bad();
  const host = u.hostname.toLowerCase();
  const allowed = new Set(ctx.source.allowed_hosts.map((h) => h.toLowerCase()));
  if (!allowed.has(host)) throw bad();

  const tz = typeof c.tz === 'string' && c.tz ? c.tz : DEFAULT_TZ;
  if (!isValidZone(tz)) throw bad();

  const venue = c.venue;
  if (!venue || typeof venue !== 'object' || Array.isArray(venue)) throw bad();
  const vo = venue as Record<string, unknown>;
  const field = (v: unknown, max: number) => {
    if (typeof v !== 'string' || v.length < 1 || v.length > max || v.includes('<') || v.includes('>')) throw bad();
    return v;
  };
  return {
    icsUrl: c.icsUrl,
    tz,
    venue: { name: field(vo.name, 80), address: field(vo.address, 160), town: field(vo.town, 60) },
  };
}

const txt = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Text and class checks, run on every VEVENT (masters and RECURRENCE-ID instances; review r1 F4). */
function textVerdict(vevent: ICAL.Component): Verdict {
  const cls = txt(vevent.getFirstPropertyValue('class')).toUpperCase();
  if (cls === 'PRIVATE' || cls === 'CONFIDENTIAL') return 'private';
  const summary = txt(vevent.getFirstPropertyValue('summary'));
  const description = txt(vevent.getFirstPropertyValue('description'));
  if (/\bmembers?[\s-]*only\b/i.test(summary) || /\bmembers?[\s-]*only\b/i.test(description)) return 'members_only';
  if (/\(\s*members?\s*\)/i.test(summary) || /\(\s*members?\s*\)/i.test(description)) return 'members_only';
  if (/\bmembership\b/i.test(summary)) return 'members_only';
  return 'keep';
}

/** Series placeholder: a master whose DTEND (or DURATION) is more than 7 days after DTSTART. */
function spanVerdict(vevent: ICAL.Component): Verdict {
  if (vevent.hasProperty('dtend') || vevent.hasProperty('duration')) {
    const ev = new ICAL.Event(vevent);
    const start = ev.startDate;
    const end = ev.endDate;
    let spanMs: number;
    if (start.isDate && end.isDate) {
      spanMs = Date.UTC(end.year, end.month - 1, end.day) - Date.UTC(start.year, start.month - 1, start.day);
    } else {
      spanMs = end.toJSDate().getTime() - start.toJSDate().getTime();
    }
    if (spanMs > 7 * MS_DAY) return 'series_span';
  }
  return 'keep';
}

/** One verdict per UID. A drop is sticky: a later VEVENT with the same UID never turns it back to keep (review r1 F3). */
function uidVerdicts(body: string): Map<string, Verdict> {
  const root = new ICAL.Component(ICAL.parse(body));
  const out = new Map<string, Verdict>();
  for (const vevent of root.getAllSubcomponents('vevent')) {
    const uid = txt(vevent.getFirstPropertyValue('uid'));
    if (!uid) continue;
    if ((out.get(uid) ?? 'keep') !== 'keep') continue;
    let v = textVerdict(vevent);
    if (v === 'keep' && !vevent.hasProperty('recurrence-id')) v = spanVerdict(vevent);
    out.set(uid, v);
  }
  return out;
}

function stripTitlePrefix(title: string): string {
  const rest = title.replace(TITLE_PREFIX, '');
  return rest.length >= 3 ? rest : title;
}

function uidOf(externalKey: string): string {
  const i = externalKey.lastIndexOf('#');
  return i >= 0 ? externalKey.slice(0, i) : externalKey;
}

export const adapter: Adapter = {
  family: 'ics_proximity',
  version: 'ics_proximity.1',
  async fetch(ctx: AdapterCtx): Promise<AdapterResult> {
    const cfg = validateConfig(ctx);
    const r = await fetchIcsFeed(ctx, cfg.icsUrl, { conditional: true });
    if (!r.ok) return r.result;
    const { res, parsed, hash } = r;
    const body = decodeUtf8(res.body);
    const verdicts = uidVerdicts(body);
    const filteredBy: Partial<Record<DropReason, number>> = {};
    const bump = (reason: DropReason) => { filteredBy[reason] = (filteredBy[reason] ?? 0) + 1; };
    const items: SourceEvent[] = [];
    for (const it of parsed.items) {
      const uid = uidOf(it.externalKey);
      const v = verdicts.get(uid) ?? 'keep';
      if (v !== 'keep') { bump(v); continue; }
      const title = stripTitlePrefix(it.title);
      const next: SourceEvent = { ...it, title };
      if (!it.venueName) {
        next.venueName = cfg.venue.name;
        next.address = cfg.venue.address;
        next.town = cfg.venue.town;
      }
      items.push(next);
    }
    const filtered = Object.values(filteredBy).reduce((a, b) => a + b, 0);
    const by = Object.fromEntries(Object.entries(filteredBy).filter(([, n]) => n > 0));
    return {
      items,
      status: 'ok',
      httpStatus: res.status,
      contentHash: hash,
      ...icsCoverage(localDate(ctx.now, tzOf(ctx.source.config)), parsed),
      etag: res.headers.get('etag') ?? undefined,
      lastModified: res.headers.get('last-modified') ?? undefined,
      ...(filtered ? { filtered, filteredBy: by } : {}),
    };
  },
};