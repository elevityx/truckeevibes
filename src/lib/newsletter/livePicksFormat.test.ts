import { describe, expect, it } from 'vitest';
import { nlPeriodRangeLabel, nlPickWhenCaps, nlPicksHeadline } from './livePicksFormat';

describe('live pick formatting (§16.22)', () => {
  it('formats timed picks in Pacific caps', () => {
    expect(
      nlPickWhenCaps({
        startsAt: '2026-12-15T02:30:00.000Z',
        endsAt: '2026-12-15T04:00:00.000Z',
        allDay: false,
        timeKnown: true,
      }),
    ).toMatch(/^MON DEC 14 · /);
  });

  it('all-day → date only', () => {
    const caps = nlPickWhenCaps({
      startsAt: '2026-12-15T08:00:00.000Z',
      endsAt: null,
      allDay: true,
      timeKnown: true,
    });
    expect(caps).not.toContain('·');
    expect(caps).toContain('DEC');
  });

  it('period range uses period_end − 1 day', () => {
    expect(nlPeriodRangeLabel('2026-12-14', '2026-12-21')).toContain('Dec 14');
    expect(nlPeriodRangeLabel('2026-12-14', '2026-12-21')).toContain('Sun Dec 20');
  });

  it('headline picks this vs next week by Pacific date', () => {
    expect(nlPicksHeadline('2026-12-07', Date.parse('2026-12-10T20:00:00Z'))).toBe("This week's picks.");
    expect(nlPicksHeadline('2026-12-14', Date.parse('2026-12-10T20:00:00Z'))).toBe("Next week's picks.");
  });
});