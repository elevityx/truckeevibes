import { REGION_TZ } from '@/lib/filters/predicates';
import { localDate, startOfDay } from '@/lib/time/pacific';

const DAY_MS = 86_400_000;

export function parseIsoDate(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt;
}

export interface WeeklySeriesInput {
  startDate: string;
  weekdays: number[];
  until: string | null;
  ongoing: boolean;
  excludedDates: string[];
}

export type WeeklySeriesResult =
  | { ok: false; code: 'bad_start' | 'no_weekdays' | 'bad_until' | 'span_too_long' | 'no_dates_left' }
  | { ok: true; ongoing: boolean; occurrenceCount: number; excludedMatched: number };

/** Count weekly occurrences in range (Pacific calendar dates; Sun=0 … Sat=6). */
export function computeWeeklySeries(input: WeeklySeriesInput): WeeklySeriesResult {
  const startDt = parseIsoDate(input.startDate);
  if (!startDt) return { ok: false, code: 'bad_start' };
  const days = [...new Set(input.weekdays)].filter((d) => d >= 0 && d <= 6);
  if (days.length === 0) return { ok: false, code: 'no_weekdays' };

  const daySet = new Set(days);
  const exSet = new Set(input.excludedDates);

  if (input.ongoing) {
    return {
      ok: true,
      ongoing: true,
      occurrenceCount: -1,
      excludedMatched: input.excludedDates.length,
    };
  }

  const untilDt = parseIsoDate(input.until ?? '');
  if (!untilDt || untilDt < startDt) return { ok: false, code: 'bad_until' };

  const spanDays = Math.floor((untilDt.getTime() - startDt.getTime()) / DAY_MS);
  if (spanDays > 180) return { ok: false, code: 'span_too_long' };

  let matched = 0;
  let excludedMatched = 0;
  const cursor = new Date(startDt.getTime());
  while (cursor <= untilDt) {
    if (daySet.has(cursor.getUTCDay())) {
      matched += 1;
      const iso = cursor.toISOString().slice(0, 10);
      if (exSet.has(iso)) excludedMatched += 1;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  const remaining = matched - excludedMatched;
  if (remaining <= 0) return { ok: false, code: 'no_dates_left' };
  if (remaining > 26) return { ok: false, code: 'span_too_long' };

  return { ok: true, ongoing: false, occurrenceCount: remaining, excludedMatched };
}

export const MAX_EXCLUDED = 30;

/** Why a date cannot be skipped in this series, or null when it is one of its dates (the same rule as svc_submission_create). */
export function exclusionProblem(s: Omit<WeeklySeriesInput, 'excludedDates'>, iso: string): string | null {
  const d = parseIsoDate(iso);
  if (!d) return 'Pick a valid date to exclude.';
  const name = `${DAY_SHORT[d.getUTCDay()]}, ${formatDateCompact(iso)}`;
  if (parseIsoDate(s.startDate) && iso < s.startDate) return `${name} is before the series starts.`;
  if (!s.ongoing && s.until && parseIsoDate(s.until) && iso > s.until) return `${name} is after the series ends.`;
  if (!s.weekdays.includes(d.getUTCDay())) return `${name} is not one of the weekdays this event repeats on.`;
  return null;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function formatDateCompact(iso: string): string {
  const dt = parseIsoDate(iso);
  if (!dt) return iso;
  return `${MONTH_SHORT[dt.getUTCMonth()]} ${dt.getUTCDate()}, ${dt.getUTCFullYear()}`;
}

export function weeklySummaryLabel(input: WeeklySeriesInput & { series: WeeklySeriesResult & { ok: true } }): string {
  const dayLabels = [1, 2, 3, 4, 5, 6, 0]
    .filter((d) => input.weekdays.includes(d))
    .map((d) => DAY_SHORT[d])
    .join(', ');
  const exPart = input.series.excludedMatched > 0 ? ` · ${input.series.excludedMatched} excluded` : '';
  if (input.series.ongoing) {
    return `Weekly on ${dayLabels} · from ${formatDateCompact(input.startDate)} · Ongoing${exPart}`;
  }
  const n = input.series.occurrenceCount;
  const word = n === 1 ? 'date' : 'dates';
  return `Weekly on ${dayLabels} · ${formatDateCompact(input.startDate)} – ${formatDateCompact(input.until!)} · ${n} ${word}${exPart}`;
}

/** Next calendar day on or after start that matches a weekday (Pacific). */
export function defaultWeekdayFromStart(startDate: string): number | null {
  const dt = parseIsoDate(startDate);
  return dt ? dt.getUTCDay() : null;
}

/** When times cross midnight without end_next_day, end must be after start on the same clock day. */
export function timesNeedNextDay(startTime: string, endTime: string): boolean {
  if (!/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) return false;
  return endTime <= startTime;
}

export { REGION_TZ, localDate, startOfDay };