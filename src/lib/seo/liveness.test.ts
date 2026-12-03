import { describe, expect, it } from 'vitest';
import { isOnAt, pageStateAt } from './liveness';

describe('AC-SEO-S2-03 liveness', () => {
  const f3 = {
    startsAt: '2026-12-03T08:00:00.000Z',
    endsAt: '2026-12-05T08:00:00.000Z',
    allDay: true,
    startDate: '2026-12-03',
    endDate: '2026-12-05',
  };

  it('F3 at 2026-12-04T18:00Z is upcoming', () => {
    expect(pageStateAt(false, f3, Date.parse('2026-12-04T18:00:00.000Z'))).toBe('upcoming');
  });

  it('all-day ending exclusive 2026-12-05: on at 08:59Z, off at 09:01Z', () => {
    const e = { ...f3, endDate: '2026-12-05' };
    expect(isOnAt(e, Date.parse('2026-12-05T08:59:00.000Z'))).toBe(true);
    expect(isOnAt(e, Date.parse('2026-12-05T09:01:00.000Z'))).toBe(false);
  });

  it('timed row with no end is on until start + 4 h', () => {
    const e = { startsAt: '2026-12-06T04:00:00.000Z', endsAt: null, allDay: false, startDate: null, endDate: null };
    const start = Date.parse(e.startsAt);
    expect(isOnAt(e, start + 3 * 3_600_000 + 3_599_000)).toBe(true);
    expect(isOnAt(e, start + 4 * 3_600_000 + 1)).toBe(false);
  });

  it('cancelled + on → cancelled; cancelled + over → cancelled-ended', () => {
    const e = { startsAt: '2026-12-07T02:00:00.000Z', endsAt: null, allDay: false, startDate: null, endDate: null };
    expect(pageStateAt(true, e, Date.parse('2026-12-04T18:00:00.000Z'))).toBe('cancelled');
    const old = { startsAt: '2026-12-01T02:00:00.000Z', endsAt: null, allDay: false, startDate: null, endDate: null };
    expect(pageStateAt(true, old, Date.parse('2026-12-04T18:00:00.000Z'))).toBe('cancelled-ended');
  });

  it('DST end day all-day 2026-11-01 → 11-02 ends at 2026-11-02T08:00Z + 1 h grace', () => {
    const e = {
      startsAt: '2026-11-01T07:00:00.000Z',
      endsAt: '2026-11-02T08:00:00.000Z',
      allDay: true,
      startDate: '2026-11-01',
      endDate: '2026-11-02',
    };
    const end = Date.parse('2026-11-02T08:00:00.000Z');
    expect(isOnAt(e, end + 3_599_000)).toBe(true);
    expect(isOnAt(e, end + 3_600_001)).toBe(false);
  });
});