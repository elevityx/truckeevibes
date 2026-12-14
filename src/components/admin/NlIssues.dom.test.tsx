// @vitest-environment happy-dom
// AC-NA-46, 31: Issues layout, chips, skip bodies, picks.
import { act } from 'react';
import { DataError } from '@/lib/data/types';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { adminNlIssues, adminNlIssue } = vi.hoisted(() => ({ adminNlIssues: vi.fn(), adminNlIssue: vi.fn() }));
vi.mock('@/lib/data', async () => {
  const actual = await vi.importActual<typeof import('@/lib/data/errors')>('@/lib/data/errors');
  return { ...actual, adminNlIssues, adminNlIssue };
});

import NlIssues from './NlIssues';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.useFakeTimers();
  adminNlIssues.mockReset();
  adminNlIssue.mockReset();
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
});

describe('NlIssues', () => {
  it('upcoming backup send, history chips, skip without nobody emailed when expired', async () => {
    adminNlIssues.mockResolvedValue({
      asOf: '2031-06-15T19:00:00Z',
      upcoming: [{
        code: 'M-2031-07', kind: 'monthly', status: 'proposed', stage: 'fallback', rehearsal: false,
        periodStart: '2031-07-01', periodEnd: '2031-08-01', draftAt: '2031-06-28T11:30:00Z',
        lockAt: '2031-07-01T18:00:00Z', sendAt: '2031-07-02T19:00:00Z', fbSendAt: null, picksCount: 0,
      }],
      history: [{
        code: 'W-2031-02-24', kind: 'weekly', status: 'skipped', rehearsal: false, skipReason: 'thin',
        periodStart: '2031-02-24', periodEnd: '2031-03-03', sendAt: '2031-02-24T01:00:00Z', sentAt: null,
        picksCount: 0, inHorizon: false, outcome: null, delivery: null, unsubEstimate: null,
      }, {
        code: 'W-2031-05-19', kind: 'weekly', status: 'skipped', rehearsal: false, skipReason: 'thin',
        periodStart: '2031-05-19', periodEnd: '2031-05-26', sendAt: '2031-05-19T01:00:00Z', sentAt: null,
        picksCount: 0, inHorizon: true, outcome: null, delivery: null, unsubEstimate: null,
      }, {
        code: 'W-2031-06-02', kind: 'weekly', status: 'sent', rehearsal: false, skipReason: null,
        periodStart: '2031-06-02', periodEnd: '2031-06-09', sendAt: '2031-06-02T12:00:00Z', sentAt: '2031-06-02T12:05:00Z',
        picksCount: 2, inHorizon: true,
        outcome: { accepted: 10, unknown: 0, failed: 0, skipped: 0, inFlight: 0 },
        delivery: { reports: 'some', delivered: 10, bounced: 0, complained: 0 },
        unsubEstimate: null,
      }],
      nextCursor: null,
    });
    await act(async () => root.render(<NlIssues onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(host.textContent).toContain('Moved to the backup send.');
    expect(host.textContent).toContain('Picks not chosen yet');
    expect(host.textContent).toMatch(/Skipped: fewer than 3 picks were ready\./);
    expect(host.textContent).not.toContain('Nobody was emailed');
    const heads = host.querySelectorAll('.nl-ihead');
    await act(async () => heads[1].dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(host.textContent).toContain('Nobody was emailed');
    await act(async () => heads[2].dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(host.textContent).toContain('Click counts are off');
  });

  it('AC-NA-46 newest sent issue starts open with clicks-off note visible without a click', async () => {
    adminNlIssues.mockResolvedValue({
      asOf: '2031-06-15T19:00:00Z',
      upcoming: [],
      history: [{
        code: 'W-2031-06-16', kind: 'weekly', status: 'sent', rehearsal: false, skipReason: null,
        periodStart: '2031-06-16', periodEnd: '2031-06-23', sendAt: '2031-06-16T01:00:00Z', sentAt: '2031-06-16T01:05:00Z',
        picksCount: 2, inHorizon: true,
        outcome: { accepted: 1, unknown: 0, failed: 0, skipped: 0, inFlight: 0 },
        delivery: { reports: 'some', delivered: 1, bounced: 0, complained: 0 },
        unsubEstimate: null,
      }],
      nextCursor: 'older',
    });
    await act(async () => root.render(<NlIssues onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); });
    const head = host.querySelector('.nl-ihead')!;
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(host.textContent).toContain('Click counts are off');
  });

  it('Show picks loads detail once', async () => {
    adminNlIssues.mockResolvedValue({
      asOf: 'x',
      upcoming: [{
        code: 'W-2031-06-23', kind: 'weekly', status: 'locked', stage: 'primary', rehearsal: false,
        periodStart: '2031-06-23', periodEnd: '2031-06-30', draftAt: '2031-06-22T11:00:00Z', lockAt: '2031-06-23T10:00:00Z', sendAt: '2031-06-23T12:00:00Z', fbSendAt: '2031-06-23T14:00:00Z',
        picksCount: 2,
      }],
      history: [], nextCursor: 'c',
    });
    adminNlIssue.mockResolvedValue({
      code: 'W-2031-06-23', status: 'locked',
      picks: [{
        letter: 'A', title: 'Show', startsAt: null, startDay: null, allDay: true, timeKnown: false,
        venueName: 'Hall', areaLabel: null, urlClass: null, chosenBy: 'owner', contentClass: 'event', headline: false, free: true,
      }],
      clicks: { state: 'off' },
    });
    await act(async () => root.render(<NlIssues onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(host.textContent).toContain('Backup send');
    const btn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show picks')!;
    await act(async () => btn.click());
    await act(async () => { await Promise.resolve(); });
    expect(adminNlIssue).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Show');
    expect(host.textContent).toContain('Free');
  });

  it('loads picks for the open sent issue and reports a forbidden detail read', async () => {
    adminNlIssues.mockResolvedValue({
      asOf: '2031-06-15T19:00:00Z',
      upcoming: [],
      history: [{
        code: 'W-2031-06-02', kind: 'weekly', status: 'sent', rehearsal: false, skipReason: null,
        periodStart: '2031-06-02', periodEnd: '2031-06-09', sendAt: '2031-06-02T12:00:00Z', sentAt: '2031-06-02T12:05:00Z',
        picksCount: 1, inHorizon: true,
        outcome: { accepted: 1, unknown: 0, failed: 0, skipped: 0, inFlight: 0 },
        delivery: { reports: 'some', delivered: 1, bounced: 0, complained: 0 },
        unsubEstimate: null,
      }],
      nextCursor: null,
    });
    adminNlIssue.mockResolvedValue({
      code: 'W-2031-06-02', status: 'sent',
      picks: [{
        letter: 'A', title: 'Sent show', startsAt: null, startDay: '2031-06-03', allDay: true, timeKnown: false,
        venueName: 'Hall', areaLabel: null, urlClass: null, chosenBy: 'rule', contentClass: 'event', headline: false, free: false,
      }],
      clicks: { state: 'off' },
    });
    await act(async () => root.render(<NlIssues onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    await act(async () => { await Promise.resolve(); });
    expect(adminNlIssue).toHaveBeenCalledWith('W-2031-06-02');
    expect(host.textContent).toContain('Sent show');

    await act(async () => root.unmount());
    root = createRoot(host);
    adminNlIssue.mockReset().mockRejectedValue(new DataError('forbidden'));
    const onForbidden = vi.fn();
    await act(async () => root.render(<NlIssues onForbidden={onForbidden} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    await act(async () => { await Promise.resolve(); });
    expect(onForbidden).toHaveBeenCalled();
  });

  it('a rehearsal toggle asks for rehearsal issues on that click', async () => {
    adminNlIssues.mockResolvedValue({ asOf: 'x', upcoming: [], history: [], nextCursor: null });
    await act(async () => root.render(<NlIssues onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    adminNlIssues.mockClear();
    const box = host.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => box.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(adminNlIssues).toHaveBeenCalledWith(true, null);
    expect(adminNlIssues.mock.calls.some((c) => c[0] === false)).toBe(false);
  });

  it('surfaces load-more errors and lets Retry request the same cursor', async () => {
    adminNlIssues
      .mockResolvedValueOnce({
        asOf: '2031-06-15T19:00:00Z',
        upcoming: [],
        history: [{
          code: 'W-2031-06-16', kind: 'weekly', status: 'sent', rehearsal: false, skipReason: null,
          periodStart: '2031-06-16', periodEnd: '2031-06-23', sendAt: '2031-06-16T01:00:00Z', sentAt: '2031-06-16T01:05:00Z',
          picksCount: 0, inHorizon: true,
          outcome: { accepted: 1, unknown: 0, failed: 0, skipped: 0, inFlight: 0 },
          delivery: { reports: 'some', delivered: 1, bounced: 0, complained: 0 },
          unsubEstimate: null,
        }],
        nextCursor: '2031-06-16T01:00:00.000000Z|W-2031-06-16',
      })
      .mockRejectedValueOnce(new DataError('network'))
      .mockResolvedValueOnce({
        asOf: '2031-06-15T19:00:00Z',
        upcoming: [],
        history: [{
          code: 'W-2031-06-09', kind: 'weekly', status: 'sent', rehearsal: false, skipReason: null,
          periodStart: '2031-06-09', periodEnd: '2031-06-16', sendAt: '2031-06-09T01:00:00Z', sentAt: '2031-06-09T01:05:00Z',
          picksCount: 0, inHorizon: true,
          outcome: { accepted: 1, unknown: 0, failed: 0, skipped: 0, inFlight: 0 },
          delivery: { reports: 'some', delivered: 1, bounced: 0, complained: 0 },
          unsubEstimate: null,
        }],
        nextCursor: null,
      });
    await act(async () => root.render(<NlIssues onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    const more = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show 10 older') as HTMLButtonElement;
    await act(async () => more.click());
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain("Couldn't load (network).");
    expect(host.textContent).toContain('W-2031-06-16');
    const retry = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry') as HTMLButtonElement;
    expect(retry).toBeTruthy();
    await act(async () => retry.click());
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('W-2031-06-09');
  });

  it('clears nextCursor immediately on rehearsal toggle so stale paging cannot supersede page one', async () => {
    let resolvePage1!: (v: unknown) => void;
    adminNlIssues
      .mockResolvedValueOnce({
        asOf: '2031-06-15T19:00:00Z',
        upcoming: [],
        history: [{
          code: 'W-2031-06-16', kind: 'weekly', status: 'sent', rehearsal: false, skipReason: null,
          periodStart: '2031-06-16', periodEnd: '2031-06-23', sendAt: '2031-06-16T01:00:00Z', sentAt: '2031-06-16T01:05:00Z',
          picksCount: 0, inHorizon: true,
          outcome: { accepted: 1, unknown: 0, failed: 0, skipped: 0, inFlight: 0 },
          delivery: { reports: 'some', delivered: 1, bounced: 0, complained: 0 },
          unsubEstimate: null,
        }],
        nextCursor: 'old-cursor',
      })
      .mockReturnValueOnce(new Promise((r) => { resolvePage1 = r; }));
    await act(async () => root.render(<NlIssues onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    const moreBefore = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show 10 older');
    expect(moreBefore).toBeTruthy();
    const box = host.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => box.click());
    expect([...host.querySelectorAll('button')].find((b) => b.textContent === 'Show 10 older')).toBeUndefined();
    expect(adminNlIssues).toHaveBeenLastCalledWith(true, null);
    resolvePage1({ asOf: '2031-06-15T19:00:00Z', upcoming: [], history: [], nextCursor: null });
    await act(async () => { await Promise.resolve(); });
  });

  it('propagates forbidden when a history card is collapsed while its detail read is pending', async () => {
    let rejectDetail!: (e: unknown) => void;
    adminNlIssues.mockResolvedValue({
      asOf: '2031-06-15T19:00:00Z',
      upcoming: [],
      history: [{
        code: 'W-2031-06-02', kind: 'weekly', status: 'sent', rehearsal: false, skipReason: null,
        periodStart: '2031-06-02', periodEnd: '2031-06-09', sendAt: '2031-06-02T12:00:00Z', sentAt: '2031-06-02T12:05:00Z',
        picksCount: 1, inHorizon: true,
        outcome: { accepted: 1, unknown: 0, failed: 0, skipped: 0, inFlight: 0 },
        delivery: { reports: 'some', delivered: 1, bounced: 0, complained: 0 },
        unsubEstimate: null,
      }],
      nextCursor: null,
    });
    adminNlIssue.mockReturnValue(new Promise((_, rej) => { rejectDetail = rej; }));
    const onForbidden = vi.fn();
    await act(async () => root.render(<NlIssues onForbidden={onForbidden} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(adminNlIssue).toHaveBeenCalledTimes(1);
    const head = host.querySelector('.nl-ihead') as HTMLButtonElement;
    await act(async () => head.click());
    expect(head.getAttribute('aria-expanded')).toBe('false');
    rejectDetail(new DataError('forbidden'));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(onForbidden).toHaveBeenCalledTimes(1);
  });

  it('refetches picks from the sent snapshot after Refresh when a previously opened draft is sent', async () => {
    adminNlIssues
      .mockResolvedValueOnce({
        asOf: '2031-06-15T19:00:00Z',
        upcoming: [{
          code: 'W-2031-06-23', kind: 'weekly', status: 'proposed', stage: 'primary', rehearsal: false,
          periodStart: '2031-06-23', periodEnd: '2031-06-30', draftAt: '2031-06-22T11:00:00Z',
          lockAt: '2031-06-23T10:00:00Z', sendAt: '2031-06-23T12:00:00Z', fbSendAt: null, picksCount: 1,
        }],
        history: [],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        asOf: '2031-06-23T13:00:00Z',
        upcoming: [],
        history: [{
          code: 'W-2031-06-23', kind: 'weekly', status: 'sent', rehearsal: false, skipReason: null,
          periodStart: '2031-06-23', periodEnd: '2031-06-30', sendAt: '2031-06-23T12:00:00Z', sentAt: '2031-06-23T12:05:00Z',
          picksCount: 1, inHorizon: true,
          outcome: { accepted: 5, unknown: 0, failed: 0, skipped: 0, inFlight: 0 },
          delivery: { reports: 'some', delivered: 5, bounced: 0, complained: 0 },
          unsubEstimate: null,
        }],
        nextCursor: null,
      });
    adminNlIssue
      .mockResolvedValueOnce({
        code: 'W-2031-06-23', status: 'proposed',
        picks: [{
          letter: 'A', title: 'Draft Pick Title', startsAt: null, startDay: '2031-06-24', allDay: true, timeKnown: false,
          venueName: 'Hall', areaLabel: null, urlClass: null, chosenBy: 'sql', contentClass: 'editorial', headline: false, free: false,
        }],
        clicks: { state: 'off' },
      })
      .mockResolvedValueOnce({
        code: 'W-2031-06-23', status: 'sent',
        picks: [{
          letter: 'A', title: 'Sent Frozen Title', startsAt: null, startDay: '2031-06-24', allDay: true, timeKnown: false,
          venueName: 'Hall', areaLabel: null, urlClass: null, chosenBy: 'owner', contentClass: 'editorial', headline: false, free: false,
        }],
        clicks: { state: 'off' },
      });
    await act(async () => root.render(<NlIssues onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    const showBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show picks') as HTMLButtonElement;
    await act(async () => showBtn.click());
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('Draft Pick Title');
    const refresh = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Refresh') as HTMLButtonElement;
    await act(async () => refresh.click());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(adminNlIssue).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('Sent Frozen Title');
    expect(host.textContent).not.toContain('Draft Pick Title');
  });

  it('deduplicates in-flight togglePicks calls and ignores stale responses after Refresh or unmount', async () => {
    let resolveDraft!: (v: unknown) => void;
    adminNlIssues
      .mockResolvedValueOnce({
        asOf: '2031-06-15T19:00:00Z',
        upcoming: [{
          code: 'W-2031-06-23', kind: 'weekly', status: 'proposed', stage: 'primary', rehearsal: false,
          periodStart: '2031-06-23', periodEnd: '2031-06-30', draftAt: '2031-06-22T11:00:00Z',
          lockAt: '2031-06-23T10:00:00Z', sendAt: '2031-06-23T12:00:00Z', fbSendAt: null, picksCount: 1,
        }],
        history: [],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        asOf: '2031-06-23T13:00:00Z',
        upcoming: [],
        history: [{
          code: 'W-2031-06-23', kind: 'weekly', status: 'sent', rehearsal: false, skipReason: null,
          periodStart: '2031-06-23', periodEnd: '2031-06-30', sendAt: '2031-06-23T12:00:00Z', sentAt: '2031-06-23T12:05:00Z',
          picksCount: 1, inHorizon: true,
          outcome: { accepted: 5, unknown: 0, failed: 0, skipped: 0, inFlight: 0 },
          delivery: { reports: 'some', delivered: 5, bounced: 0, complained: 0 },
          unsubEstimate: null,
        }],
        nextCursor: null,
      });
    adminNlIssue
      .mockReturnValueOnce(new Promise((r) => { resolveDraft = r; }))
      .mockResolvedValueOnce({
        code: 'W-2031-06-23', status: 'sent',
        picks: [{
          letter: 'A', title: 'Sent Pick', startsAt: null, startDay: '2031-06-24', allDay: true, timeKnown: false,
          venueName: 'Hall', areaLabel: null, urlClass: null, chosenBy: 'owner', contentClass: 'editorial', headline: false, free: false,
        }],
        clicks: { state: 'off' },
      });
    await act(async () => root.render(<NlIssues onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    const showBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show picks') as HTMLButtonElement;
    await act(async () => { showBtn.click(); showBtn.click(); });
    expect(adminNlIssue).toHaveBeenCalledTimes(1);
    const refresh = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Refresh') as HTMLButtonElement;
    await act(async () => refresh.click());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    resolveDraft({
      code: 'W-2031-06-23', status: 'proposed',
      picks: [{
        letter: 'A', title: 'Stale Draft Pick', startsAt: null, startDay: '2031-06-24', allDay: true, timeKnown: false,
        venueName: 'Hall', areaLabel: null, urlClass: null, chosenBy: 'sql', contentClass: 'editorial', headline: false, free: false,
      }],
      clicks: { state: 'off' },
    });
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('Sent Pick');
    expect(host.textContent).not.toContain('Stale Draft Pick');
  });

  it('shows the pending sent-detail picks after the card is collapsed and reopened', async () => {
    let resolveDetail!: (v: unknown) => void;
    adminNlIssues.mockResolvedValue({
      asOf: '2031-06-15T19:00:00Z',
      upcoming: [],
      history: [{
        code: 'W-2031-06-02', kind: 'weekly', status: 'sent', rehearsal: false, skipReason: null,
        periodStart: '2031-06-02', periodEnd: '2031-06-09', sendAt: '2031-06-02T12:00:00Z', sentAt: '2031-06-02T12:05:00Z',
        picksCount: 1, inHorizon: true,
        outcome: { accepted: 1, unknown: 0, failed: 0, skipped: 0, inFlight: 0 },
        delivery: { reports: 'some', delivered: 1, bounced: 0, complained: 0 },
        unsubEstimate: null,
      }],
      nextCursor: null,
    });
    adminNlIssue.mockReturnValue(new Promise((res) => { resolveDetail = res; }));
    await act(async () => root.render(<NlIssues onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(adminNlIssue).toHaveBeenCalledTimes(1);
    const head = () => host.querySelector('.nl-ihead') as HTMLButtonElement;
    expect(head().getAttribute('aria-expanded')).toBe('true');
    await act(async () => head().click());
    expect(head().getAttribute('aria-expanded')).toBe('false');
    await act(async () => head().click());
    expect(head().getAttribute('aria-expanded')).toBe('true');
    expect(host.textContent).toContain('1 picks');
    resolveDetail({
      code: 'W-2031-06-02', status: 'sent',
      picks: [{
        letter: 'A', title: 'Held Pick', startsAt: null, startDay: '2031-06-03', allDay: true, timeKnown: false,
        venueName: 'Hall', areaLabel: null, urlClass: null, chosenBy: 'rule', contentClass: 'event', headline: false, free: false,
      }],
      clicks: { state: 'off' },
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.querySelectorAll('.nl-picks li')).toHaveLength(1);
    expect(host.textContent).toContain('Held Pick');
  });
});