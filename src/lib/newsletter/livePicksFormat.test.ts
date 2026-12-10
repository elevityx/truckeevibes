import { describe, expect, it } from 'vitest';
import { nlPickWhenCaps, nlPicksEmailTeaser } from './livePicksFormat';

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

  it('teaser follows this vs next week by Pacific date', () => {
    const now = Date.parse('2026-12-10T20:00:00Z');
    expect(nlPicksEmailTeaser('2026-12-07', now)).toBe("From this week's email");
    expect(nlPicksEmailTeaser('2026-12-14', now)).toBe("From next week's email");
  });

  it('nlPickWhenCaps does not throw on invalid timestamps', () => {
    expect(nlPickWhenCaps({ startsAt: 'not-a-date', endsAt: null, allDay: false, timeKnown: true })).toBe('');
  });
});