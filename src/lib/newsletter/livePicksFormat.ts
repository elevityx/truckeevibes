import { REGION_TZ } from '@/lib/filters/predicates';
import { formatTimes, localDate, monthDay, weekdayName } from '@/lib/time/pacific';
const TZ = REGION_TZ;

export type NlPickWhenFields = {
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  timeKnown: boolean;
};

function isThisWeekIssue(periodStart: string, nowMs: number): boolean {
  const today = localDate(nowMs, TZ);
  return periodStart <= today;
}

/** "MON DEC 14 · 6:30 PM" in Pacific; all-day or unknown time → date only. */
export function nlPickWhenCaps(p: NlPickWhenFields): string {
  try {
    const t = Date.parse(p.startsAt);
    if (!Number.isFinite(t)) return '';
    const ymd = localDate(t, TZ);
    const wd = weekdayName(ymd).slice(0, 3).toUpperCase();
    const md = monthDay(ymd).toUpperCase();
    const datePart = `${wd} ${md}`;
    if (p.allDay || !p.timeKnown) return datePart;
    const time = formatTimes(p.startsAt, p.endsAt, TZ).toUpperCase();
    return `${datePart} · ${time}`;
  } catch {
    return '';
  }
}

export function nlPickWhere(p: { venue: string | null; town: string | null }): string {
  if (p.venue && p.town) return `${p.venue}, ${p.town}`;
  return p.venue ?? p.town ?? '';
}

export function nlPicksEmailTeaser(periodStart: string, nowMs: number = Date.now()): string {
  return isThisWeekIssue(periodStart, nowMs) ? "From this week's email" : "From next week's email";
}