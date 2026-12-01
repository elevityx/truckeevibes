// Facts-only guard (Spec_Coverage_Gaps_B3): shared by the honest manual readers (B3a) and the page readers (B3b).
// A retained string that looks like an email address or a phone number drops its item (`contact_in_fact`).
import type { SourceEvent } from '../types';

export const EMAIL_RE = /[A-Z0-9._%+-]+(?:@|%40)[A-Z0-9.-]+\.[A-Z]{2,}/i;
export const PHONE_RE = /(?<!\d)(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\d)/;
export function hasContact(...values: (string | undefined)[]): boolean {
  return values.some((v) => typeof v === 'string' && (EMAIL_RE.test(v) || PHONE_RE.test(v) || /^(mailto|tel):/i.test(v.trim())));
}
/** Every string the item would store: each string field and each string inside an array field (url, externalKey, seriesUid included). */
export function retainedStrings(e: SourceEvent): string[] {
  const out: string[] = [];
  for (const v of Object.values(e)) {
    if (typeof v === 'string') out.push(v, safeDecode(v));
    else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') out.push(x);
  }
  return out;
}
const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
/** The final guard, run last on every path: drops each item with a contact pattern in any retained string. */
export function dropContact(items: SourceEvent[]): { items: SourceEvent[]; dropped: number } {
  const kept = items.filter((e) => !hasContact(...retainedStrings(e)));
  return { items: kept, dropped: items.length - kept.length };
}
/** https, no port or userinfo, host in `hosts` (exact, lowercased), else undefined. */
export function ownHostUrl(raw: string | undefined, hosts: readonly string[]): string | undefined {
  try {
    const u = new URL(raw ?? '');
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && hosts.includes(u.hostname.toLowerCase()) ? u.toString() : undefined;
  } catch { return undefined; }
}
/** `YYYY-MM-DD` that names a real calendar day (no overflow: 2027-02-30 is false). */
export function validDate(d: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return false;
  const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return t.getUTCFullYear() === +m[1] && t.getUTCMonth() === +m[2] - 1 && t.getUTCDate() === +m[3];
}
/** `HH:MM` or `HH:MM:SS` inside 00:00:00–23:59:59. */
export function validClock(t: string): boolean {
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  return !!m && +m[1] <= 23 && +m[2] <= 59 && (m[3] === undefined || +m[3] <= 59);
}