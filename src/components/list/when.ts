import type { VibeEvent } from '@/lib/data/types';
import { addDays, formatDay, formatRange, formatTimes, localDate, localTime, longDay, monthDay, startOfDay } from '@/lib/time/pacific';

/** Short time text for a row: "6:30 pm", "4–6 pm", "All day", or "Time not listed". */
export function timeText(e: VibeEvent, tz: string): string {
  if (e.allDay) return 'All day';
  if (!e.timeKnown) return 'Time not listed';
  return formatTimes(e.startsAt, e.endsAt, tz);
}

/** Display only the posted bounds. A long date span carries no information about dates or times of individual sessions. */
export function rowSchedule(e: VibeEvent, tz: string): { start: string; end?: string; note?: string } {
  const first = (e.allDay && e.startDate) || localDate(Date.parse(e.startsAt), tz);
  const last = e.allDay && e.endDate ? addDays(e.endDate, -1) : e.endsAt ? localDate(Date.parse(e.endsAt), tz) : first;
  if (e.allDay || !e.timeKnown) {
    return {
      start: e.allDay ? 'All day' : 'Time not listed',
      note: last > first ? `${monthDay(first)} – ${monthDay(last)}` : undefined,
    };
  }
  const endsAtMidnight = e.endsAt && localTime(Date.parse(e.endsAt), tz) === '00:00';
  if (last > addDays(first, 1)) {
    const inclusiveLast = endsAtMidnight ? addDays(last, -1) : last;
    return { start: monthDay(first), end: monthDay(inclusiveLast) };
  }

  const start = formatTimes(e.startsAt, null, tz);
  if (!e.endsAt) return { start };
  if (last > first && endsAtMidnight) return { start, end: 'midnight' };
  return {
    start, end: formatTimes(e.endsAt, null, tz),
    note: last > first ? `Ends ${formatDay(e.endsAt, tz)}` : undefined,
  };
}

/** Full when line for the sheet: "Fri, Oct 30 · 4–6 pm", "Sat, Nov 7 · All day", "Sat, Nov 7 – Sun, Nov 8 · All day". */
export function whenLine(e: VibeEvent, tz: string): string {
  if (e.allDay && e.startDate) {
    const first = formatDay(new Date(startOfDay(e.startDate, tz)).toISOString(), tz);
    const lastDate = e.endDate ? addDays(e.endDate, -1) : e.startDate;
    if (lastDate > e.startDate) return `${first} – ${formatDay(new Date(startOfDay(lastDate, tz)).toISOString(), tz)} · All day`;
    return `${first} · All day`;
  }
  if (!e.timeKnown) return `${formatDay(e.startsAt, tz)} · Time not listed`;
  return formatRange(e.startsAt, e.endsAt, tz);
}

export const WORTH_THE_DRIVE_AREA = 'reno_carson';
export const isFar = (e: Pick<VibeEvent, 'area'>): boolean => e.area === WORTH_THE_DRIVE_AREA;
export const is21 = (e: Pick<VibeEvent, 'age'>): boolean => e.age === '21_plus';

/** Text for a listed price, with an optional "Paid" fallback when the amount is missing. */
export function priceText(
  e: Pick<VibeEvent, 'priceKind' | 'priceMin' | 'priceMax'>,
  { showUnpricedPaid = true } = {},
): string | null {
  const money = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
  if (e.priceKind === 'free') return 'Free';
  if (e.priceKind === 'donation') return 'By donation';
  if (e.priceKind !== 'paid') return null;
  const { priceMin, priceMax } = e;
  if (priceMin != null && priceMax != null && priceMax !== priceMin) return `${money(priceMin)}–${money(priceMax)}`;
  const one = priceMin ?? priceMax;
  if (one != null) return money(one);
  return showUnpricedPaid ? 'Paid' : null;
}

/** The sheet's when line without the zone: "Sunday, Oct 18 · 6–8:30 pm" (the long-day variant of whenLine). */
export function sheetWhenLine(e: VibeEvent, tz: string): string {
  const day = (ymd: string) => longDay(new Date(startOfDay(ymd, tz) + 12 * 3_600_000).toISOString(), tz);
  if (e.allDay && e.startDate) {
    const lastDate = e.endDate ? addDays(e.endDate, -1) : e.startDate;
    return lastDate > e.startDate ? `${day(e.startDate)} – ${day(lastDate)} · All day` : `${day(e.startDate)} · All day`;
  }
  if (!e.timeKnown) return `${longDay(e.startsAt, tz)} · Time not listed`;
  if (e.endsAt && localDate(Date.parse(e.endsAt), tz) !== localDate(Date.parse(e.startsAt), tz)) return whenLine(e, tz);
  return `${longDay(e.startsAt, tz)} · ${formatTimes(e.startsAt, e.endsAt, tz)}`;
}

/** The Ages row of the sheet. */
export function agesText(age: string): string {
  switch (age) {
    case '21_plus': return '21+';
    case '18_plus': return '18+';
    case 'all_ages': return 'All ages';
    case 'family': return 'Family friendly';
    default: return 'Not listed.';
  }
}
