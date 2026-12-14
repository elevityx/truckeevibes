// AC-NA-42, 46, 47: pure nlAdmin copy and formatting helpers.
import { describe, expect, it } from 'vitest';
import type { NlHistoryIssue, NlPick } from '@/lib/data/adminNewsletter';
import {
  alertDetail, alertLabel, cleanupState, getsLabel, historyChips, issueStatusPill, nlAt, nlClock, nlPeriod,
  nlDate, nlWhen, nlYmd, pickWhen, skipSentence, senderState, statusPill, weekBars,
} from './nlAdmin';

describe('nlWhen and nlAt', () => {
  it('formats Pacific instants', () => {
    expect(nlWhen('2031-06-16T01:00:00Z')).toBe('Sun Jun 15, 6:00 pm');
    expect(nlAt('2031-06-16T01:00:00Z')).toBe('Sun Jun 15 at 6:00 pm');
    expect(nlClock('2031-06-16T01:00:00Z')).toMatch(/6:00 pm/);
    expect(nlWhen(null)).toBe('—');
  });
});

describe('weekBars', () => {
  it('marks the last week current with asterisk and scales pct', () => {
    const bars = weekBars([
      { weekStart: '2031-03-24', n: 0 },
      { weekStart: '2031-06-09', n: 4 },
    ]);
    expect(bars[bars.length - 1].current).toBe(true);
    expect(bars[bars.length - 1].label).toContain('*');
    expect(bars[bars.length - 1].pct).toBeGreaterThan(0);
    expect(weekBars([{ weekStart: '2031-06-09', n: 0 }])[0].pct).toBe(0);
  });
});

describe('statusPill and getsLabel', () => {
  it('paused, pending, blocked and gets strings', () => {
    expect(statusPill({
      publicId: 'x', email: 'a@b', status: 'paused', pausedUntil: '2031-07-01', signedUpAt: '', confirmedAt: null,
      weekly: true, monthly: true, lastAcceptedAt: null, source: 'sheet', blockReason: null, test: false,
    }).text).toBe('Paused until Jul 1');
    expect(statusPill({
      publicId: 'x', email: 'a@b', status: 'pending', pausedUntil: null, signedUpAt: '', confirmedAt: null,
      weekly: null, monthly: null, lastAcceptedAt: null, source: 'sheet', blockReason: null, test: false,
    }).text).toBe('Waiting to confirm');
    expect(statusPill({
      publicId: 'x', email: 'a@b', status: 'suppressed', pausedUntil: null, signedUpAt: '', confirmedAt: null,
      weekly: true, monthly: true, lastAcceptedAt: null, source: 'sheet', blockReason: 'bounce', test: false,
    }).text).toBe('Blocked · bounced');
    expect(getsLabel({
      publicId: 'x', email: 'a@b', status: 'active', pausedUntil: null, signedUpAt: '', confirmedAt: null,
      weekly: true, monthly: true, lastAcceptedAt: null, source: 'sheet', blockReason: null, test: false,
    })).toBe('Weekly + monthly');
    expect(getsLabel({
      publicId: 'x', email: 'a@b', status: 'unsubscribed', pausedUntil: null, signedUpAt: '', confirmedAt: null,
      weekly: true, monthly: true, lastAcceptedAt: null, source: 'sheet', blockReason: null, test: false,
    })).toBe('—');
  });
});

describe('historyChips', () => {
  const base: NlHistoryIssue = {
    code: 'W-2031-06-09', kind: 'weekly', status: 'sent', rehearsal: false, skipReason: null,
    periodStart: '2031-06-09', periodEnd: '2031-06-16', sendAt: '2031-06-09T01:00:00Z', sentAt: '2031-06-09T01:00:00Z',
    picksCount: 3, inHorizon: true,
    outcome: { accepted: 3, unknown: 1, failed: 1, skipped: 2, inFlight: 1 },
    delivery: { delivered: 2, bounced: 1, complained: 1, reports: 'some' },
    unsubEstimate: { n: 1, untilCode: 'M-2031-06' },
  };

  it('covers horizon, none, delivery and unsubscribe variants', () => {
    expect(historyChips({ ...base, inHorizon: false, outcome: null, delivery: null, unsubEstimate: null }).map((c) => c.text))
      .toEqual(['Not kept after 90 days']);
    expect(historyChips({ ...base, outcome: null, delivery: null, unsubEstimate: null })[0].text).toBe('No sends');
    expect(historyChips({ ...base, delivery: { delivered: 0, bounced: 0, complained: 0, reports: 'none_yet' } }).some((c) => c.text === 'No delivery reports yet')).toBe(true);
    const chips = historyChips(base).map((c) => c.text);
    expect(chips).toContain('3 accepted');
    expect(chips).toContain('1 acceptance unknown');
    expect(chips).toContain('1 still sending');
    expect(chips.some((t) => t.includes('until M-2031-06'))).toBe(true);
    expect(historyChips({ ...base, unsubEstimate: { n: 2, untilCode: null } }).some((t) => t.text.includes('so far'))).toBe(true);
    const zeros = historyChips({
      ...base,
      outcome: { accepted: 1, unknown: 0, failed: 0, skipped: 0, inFlight: 0 },
      delivery: { delivered: 1, bounced: 0, complained: 0, reports: 'some' },
    }).map((c) => c.text);
    expect(zeros).toContain('0 failed');
    expect(zeros).toContain('0 bounced');
    expect(zeros).toContain('0 complaints');
    expect(nlWhen('not-a-date')).toBe('—');
    expect(nlDate('not-a-date')).toBe('—');
    expect(senderState(null, Date.now()).fine).toBe('Not holding a send lease');
  });
});

describe('skipSentence and pickWhen', () => {
  it('maps skip reasons and pick times', () => {
    expect(skipSentence('no_audience')).toBe('Skipped: no eligible recipients.');
    expect(skipSentence('thin')).toBe('Skipped: fewer than 3 picks were ready.');
    const p: NlPick = {
      letter: 'A', title: 'T', startsAt: null, startDay: null, allDay: false, timeKnown: true,
      venueName: null, areaLabel: null, urlClass: null, chosenBy: null, contentClass: 'event', headline: false, free: false,
    };
    expect(pickWhen(p)).toBe('—');
    expect(pickWhen({ ...p, allDay: true, startDay: '2031-06-15' })).toMatch(/Jun 15/);
  });
});

describe('alertLabel and alertDetail', () => {
  it('budget projection copy and other alert', () => {
    expect(alertLabel('budget')).toBe('Email budget warning');
    expect(alertLabel('Weird Kind!')).toBe('Other alert');
    expect(alertDetail({
      key: 'budget:2031-06-16', kind: 'budget', createdAt: 'x', ownerEmailedAt: null, queuedAt: null,
      detail: { demand: 90, limit: 100 },
    })).toBe('Projected 90 of 100 emails for Jun 16');
  });
});

describe('sender and cleanup', () => {
  it('sender working vs idle and cleanup states', () => {
    const future = Date.now() + 60_000;
    expect(senderState(new Date(future).toISOString(), Date.now()).text).toBe('working');
    expect(senderState(null, Date.now()).text).toBe('idle');
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
    expect(cleanupState(today, today, today).text).toBe('ran today');
    expect(cleanupState(null, null, today).text).toBe("hasn't run yet");
    expect(cleanupState(null, '2031-01-01', '2031-06-15').text).toBe("Sender clean-up hasn't run yet");
  });
});

describe('nlPeriod and issueStatusPill', () => {
  it('weekly/monthly period strings', () => {
    expect(nlPeriod('weekly', '2031-06-21', '2031-06-28')).toBe('Weekly · Jun 21–27');
    expect(nlPeriod('weekly', '2026-12-28', '2027-01-04')).toBe('Weekly · Dec 28–Jan 3');
    expect(issueStatusPill('locked').text).toBe('Locked');
  });

  it('nlYmd formats dates', () => {
    expect(nlYmd('2031-07-01')).toBe('Jul 1');
  });
});