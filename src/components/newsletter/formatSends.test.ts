// AC-N1-44 first-send copy (Amendment N1d-1 #11, N1d-2 #7)
import { describe, expect, it } from 'vitest';
import { formatFirstSend } from './formatSends';

describe('formatFirstSend', () => {
  it('monthly-only with a null monthly send never promises a Sunday', () => {
    expect(formatFirstSend({ weekly: null, monthly: null }, { weekly: false, monthly: true })).toBe(
      'Your first picks arrive with the next monthly email.',
    );
    expect(formatFirstSend({ weekly: '2026-12-06T02:00:00Z', monthly: null }, { weekly: false, monthly: true })).toBe(
      'Your first picks arrive with the next monthly email.',
    );
  });

  it('monthly-only with a monthly send names that day', () => {
    expect(formatFirstSend({ weekly: null, monthly: '2026-12-17T02:00:00Z' }, { weekly: false, monthly: true })).toBe(
      'Your first monthly picks arrive Wednesday, Dec 16 at 6 pm.',
    );
  });

  it('weekly with a null weekly send keeps the Sunday fallback', () => {
    expect(formatFirstSend({ weekly: null, monthly: null }, { weekly: true, monthly: true })).toBe(
      'Your first picks arrive this Sunday evening.',
    );
  });
});
