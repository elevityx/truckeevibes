import { describe, expect, it } from 'vitest';
import { computeWeeklySeries, timesNeedNextDay, weeklySummaryLabel } from './schedule';

describe('computeWeeklySeries', () => {
  it('counts Saturdays with one exclusion', () => {
    const s = computeWeeklySeries({
      startDate: '2027-01-03',
      weekdays: [6],
      until: '2027-01-31',
      ongoing: false,
      excludedDates: ['2027-01-17'],
    });
    expect(s.ok).toBe(true);
    if (s.ok) expect(s.occurrenceCount).toBe(4);
  });

  it('rejects spans over 180 days', () => {
    const s = computeWeeklySeries({
      startDate: '2027-01-01',
      weekdays: [0],
      until: '2027-08-01',
      ongoing: false,
      excludedDates: [],
    });
    expect(s.ok).toBe(false);
    if (!s.ok) expect(s.code).toBe('span_too_long');
  });

  it('allows ongoing without until', () => {
    const s = computeWeeklySeries({
      startDate: '2027-01-01',
      weekdays: [5],
      until: null,
      ongoing: true,
      excludedDates: [],
    });
    expect(s.ok).toBe(true);
    if (s.ok) expect(s.ongoing).toBe(true);
  });
});

describe('timesNeedNextDay', () => {
  it('detects clock wrap without next-day flag', () => {
    expect(timesNeedNextDay('22:00', '01:00')).toBe(true);
    expect(timesNeedNextDay('18:00', '20:00')).toBe(false);
  });
});

describe('weeklySummaryLabel', () => {
  it('formats ongoing copy', () => {
    const series = computeWeeklySeries({
      startDate: '2027-01-10',
      weekdays: [1, 3],
      until: null,
      ongoing: true,
      excludedDates: [],
    });
    expect(series.ok).toBe(true);
    if (series.ok) {
      const t = weeklySummaryLabel({
        startDate: '2027-01-10',
        weekdays: [1, 3],
        until: null,
        ongoing: true,
        excludedDates: [],
        series,
      });
      expect(t).toContain('Ongoing');
      expect(t).toContain('Mon');
    }
  });
});