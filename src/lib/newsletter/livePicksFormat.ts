import { REGION_TZ } from '@/lib/filters/predicates';
import { addDays, formatTimes, localDate, monthDay, weekdayName } from '@/lib/time/pacific';
const TZ = REGION_TZ;

export type NlPickWhenFields = {
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  timeKnown: boolean;
};

/** "MON DEC 14 · 6:30 PM" in Pacific; all-day or unknown time → date only. */
export function nlPickWhenCaps(p: NlPickWhenFields): string {
  const t = Date.parse(p.startsAt);
  const ymd = localDate(t, TZ);
  const wd = weekdayName(ymd).slice(0, 3).toUpperCase();
  const md = monthDay(ymd).toUpperCase();
  const datePart = `${wd} ${md}`;
  if (p.allDay || !p.timeKnown) return datePart;
  const time = formatTimes(p.startsAt, p.endsAt, TZ).toUpperCase();
  return `${datePart} · ${time}`;
}

export function nlPickWhere(p: { venue: string | null; town: string | null }): string {
  if (p.venue && p.town) return `${p.venue}, ${p.town}`;
  return p.venue ?? p.town ?? '';
}

/** Meta range: Mon Dec 14 – Sun Dec 20 (period_end is exclusive). */
export function nlPeriodRangeLabel(periodStart: string, periodEnd: string): string {
  const endInclusive = addDays(periodEnd, -1);
  const a = `${weekdayName(periodStart).slice(0, 3)} ${monthDay(periodStart)}`;
  const b = `${weekdayName(endInclusive).slice(0, 3)} ${monthDay(endInclusive)}`;
  return `${a} – ${b} · Truckee & North Lake Tahoe`;
}

export function nlPicksHeadline(periodStart: string, nowMs: number = Date.now()): string {
  const today = localDate(nowMs, TZ);
  return periodStart <= today ? "This week's picks." : "Next week's picks.";
}