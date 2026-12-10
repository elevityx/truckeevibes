// A discovery sweep asks for the next week, month or quarter. Successful sweep dates come from
// the source grant, so a missed scheduled run or a source with a 72-hour cadence still widens.
import type { AdapterResult, GrantOut } from '../types';
import { FetchError } from '../core/politeFetch';
import { ANNOUNCEMENT_DAYS, addDays, localDate } from './common';

export interface CalendarWindow {
  from: string;
  until: string; // exclusive, in the source timezone
  sweep: 'week' | 'month' | 'quarter';
}

type SweepHistory = Pick<GrantOut['source'], 'last_month_sweep_at' | 'last_quarter_sweep_at' | 'last_calendar_sweep_failed'>;

export function calendarWindow(now: Date, tz: string, history: SweepHistory, capDays = 90): CalendarWindow {
  const from = localDate(now, tz);
  const due = (last: string | null | undefined, days: number) =>
    !last || !Number.isFinite(Date.parse(last)) || localDate(new Date(last), tz) <= addDays(from, -days);

  let sweep: CalendarWindow['sweep'] = 'week';
  if (!history.last_calendar_sweep_failed) {
    // Replenish the near month first after downtime. A repeatedly blocked third month must
    // never monopolize both the weekly discovery and next-week change checks.
    if (due(history.last_month_sweep_at, 7)) sweep = 'month';
    else if (due(history.last_quarter_sweep_at, 28)) sweep = 'quarter';
  }
  const days = { week: 7, month: 30, quarter: 90 }[sweep];
  return { from, until: addDays(from, Math.min(days, capDays)), sweep };
}

export function coverage(window: CalendarWindow, until = window.until) {
  return { coveredFrom: window.from, coveredUntil: until, calendarSweep: window.sweep };
}

export interface PageFailure { status: 'http_error' | 'parse_error'; errorCode: string; httpStatus?: number }

/** Preserve parsed pages on transport failures only. Access and source-policy errors still fail closed. */
export function pageFailure(e: unknown): PageFailure | undefined {
  // The manual transport reports an incomplete content transfer with this code. Its
  // robots, source-policy and explicit site-block stops must still propagate.
  if (e instanceof Error && 'code' in e && e.code === 'transport_incomplete') {
    return { status: 'http_error', errorCode: 'transport_incomplete' };
  }
  if (e instanceof FetchError && ['network', 'timeout', 'too_large'].includes(e.code)) {
    return { status: 'http_error', errorCode: e.code };
  }
  return undefined;
}

export function pageResult(failure: PageFailure | undefined, hasGoodPage: boolean): Pick<AdapterResult, 'status' | 'httpStatus' | 'errorCode' | 'errorDetail'> {
  if (!failure) return { status: 'ok', httpStatus: 200 };
  if (!hasGoodPage) return failure;
  return { status: 'ok', httpStatus: failure.httpStatus, errorCode: 'partial_calendar', errorDetail: failure.errorCode };
}

/** Rows lost during validation cannot count toward any event's absence, even on a nominally complete calendar. */
export function unreadableRows(result: Partial<AdapterResult>, today: string) {
  const from = result.coveredFrom ?? today;
  return { inventoryComplete: undefined, inventorySeriesComplete: undefined, inventoryRuleHashes: undefined, coveredFrom: from, coveredUntil: from, errorCode: 'partial_calendar',
    errorDetail: result.errorDetail ?? 'invalid_event' };
}

/** A fixed list read in full can retire removed announcements without any future-page requests. */
export function inventoryCoverage(today: string, incomplete?: string) {
  if (incomplete) return unreadableRows({ errorDetail: incomplete }, today);
  return { inventoryComplete: true, coveredFrom: today, coveredUntil: addDays(today, ANNOUNCEMENT_DAYS + 1) };
}


/** Store long-range recurrence evidence only with its successfully read, complete inventory. */
export function inventoryMetadata(result: Partial<AdapterResult>) {
  if (!result.inventoryComplete || result.errorCode || result.calendarSweep) return {};
  return { inventory_complete: true,
    ...(result.inventorySeriesComplete ? { inventory_series_complete: true } : {}),
    ...(result.inventoryRuleHashes ? { inventory_rule_hashes: result.inventoryRuleHashes } : {}) };
}
