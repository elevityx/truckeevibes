import { describe, expect, it } from 'vitest';
import { calendarWindow } from './calendarWindow';

const tz = 'America/Los_Angeles';
const date = new Date('2027-01-01T06:00:00Z'); // Dec 31 locally
const fresh = '2026-12-30T12:00:00Z';
const stale = '2026-11-30T12:00:00Z';

describe('calendar refresh depth in source-local dates', () => {
  it('seeds a 30-day view with older grants or a never-read source', () => {
    for (const grant of [{}, { last_month_sweep_at: null, last_quarter_sweep_at: null }]) {
      expect(calendarWindow(date, tz, grant)).toEqual({ from: '2026-12-31', until: '2027-01-30', sweep: 'month' });
    }
  });
  it('uses the next seven days on a routine read across New Year', () => {
    expect(calendarWindow(date, tz, { last_month_sweep_at: fresh, last_quarter_sweep_at: fresh }))
      .toEqual({ from: '2026-12-31', until: '2027-01-07', sweep: 'week' });
  });
  it('runs an overdue broader sweep at the next opportunity, even after downtime', () => {
    expect(calendarWindow(date, tz, { last_month_sweep_at: '2026-12-21T12:00:00Z', last_quarter_sweep_at: '2026-12-08T12:00:00Z' }).sweep).toBe('month');
    expect(calendarWindow(date, tz, { last_month_sweep_at: stale, last_quarter_sweep_at: stale }).sweep).toBe('month');
    expect(calendarWindow(date, tz, { last_month_sweep_at: fresh, last_quarter_sweep_at: stale }))
      .toEqual({ from: '2026-12-31', until: '2027-03-31', sweep: 'quarter' });
  });
  it('gives the coming week a separate read after a broad failure', () => {
    expect(calendarWindow(date, tz, { last_month_sweep_at: stale, last_quarter_sweep_at: stale, last_calendar_sweep_failed: true }).sweep).toBe('week');
  });
  it('respects a smaller publisher window', () => {
    expect(calendarWindow(date, tz, { last_month_sweep_at: fresh, last_quarter_sweep_at: stale }, 14).until).toBe('2027-01-14');
  });
});
