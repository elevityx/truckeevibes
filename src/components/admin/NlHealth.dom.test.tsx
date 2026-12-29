// @vitest-environment happy-dom
// AC-NA-47, 48: Health meters, failures, alerts, jobs.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { adminNlHealth, adminNlStats } = vi.hoisted(() => ({ adminNlHealth: vi.fn(), adminNlStats: vi.fn() }));
vi.mock('@/lib/data', async () => {
  const actual = await vi.importActual<typeof import('@/lib/data/errors')>('@/lib/data/errors');
  return { ...actual, adminNlHealth, adminNlStats };
});

import NlHealth from './NlHealth';
import { DataError } from '@/lib/data/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.useFakeTimers();
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
});

describe('NlHealth', () => {
  it('renders budget sum, failures, alerts and cleanup copy', async () => {
    adminNlHealth.mockResolvedValue({
      asOf: '2031-06-15T19:00:00Z',
      failures: [],
      applyErrors: [{ code: 'apply_failed', n: 1 }],
      alerts: [{
        key: 'budget:2031-06-16', kind: 'budget', createdAt: '2031-06-15T12:00:00Z',
        ownerEmailedAt: '2031-06-15T13:00:00Z', queuedAt: null, detail: { demand: 90, limit: 100 },
      }],
      worker: { leaseUntil: '2031-06-15T19:02:00Z', retentionDay: null, issuesRetentionDay: '2031-06-14' },
      otherMailSeen: { utcDay: 2, month: 3 },
    });
    adminNlStats.mockResolvedValue({
      budget: {
        utcDay: '2031-06-15', limitDay: 100, limitMonth: 3000, otherSendersDay: 5, otherSendersMonth: 5,
        dayUsed: { confirm: 4, report: 1, issue: 0 }, monthUsed: { confirm: 0, report: 0, issue: 0 },
      },
      providerBacklog: 2,
    });
    await act(async () => root.render(<NlHealth onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(host.textContent).toContain('Today (UTC)');
    expect(host.textContent).toMatch(/10 of 100/);
    expect(host.textContent).toContain('3,000');
    expect(host.textContent).toContain('Confirm emails · none');
    expect(host.textContent).toContain('Projected 90 of 100 emails for Jun 16');
    expect(host.textContent).toContain('emailed to you');
    expect(host.textContent).toContain('Sender clean-up hasn\'t run yet');
    expect(host.textContent).toContain('Click counts');
    expect(host.textContent).toContain('off');
  });

  it('#281 draws a four-segment meter for today and for the month', async () => {
    adminNlHealth.mockResolvedValue({
      asOf: '2031-06-15T19:00:00Z',
      failures: [],
      applyErrors: [],
      alerts: [],
      worker: { leaseUntil: null, retentionDay: '2031-06-15', issuesRetentionDay: '2031-06-15' },
      otherMailSeen: { utcDay: 2, month: 41 },
    });
    adminNlStats.mockResolvedValue({
      budget: {
        utcDay: '2031-06-15', limitDay: 100, limitMonth: 3000, otherSendersDay: 5, otherSendersMonth: 90,
        dayUsed: { confirm: 4, report: 1, issue: 0 }, monthUsed: { confirm: 36, report: 17, issue: 19 },
      },
      providerBacklog: 0,
    });
    await act(async () => root.render(<NlHealth onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    const bars = [...host.querySelectorAll('.nl-meter-bar')];
    expect(bars).toHaveLength(2);
    for (const bar of bars) expect(bar.querySelectorAll('span')).toHaveLength(4);
    expect(bars[0].querySelector('.nl-seg-issue')?.getAttribute('style')).toContain('width: 0%');
    expect(bars[0].querySelector('.nl-seg-confirm')?.getAttribute('style')).toContain('width: 4%');
    expect(bars[1].querySelector('.nl-seg-issue')?.getAttribute('style')).toContain('width: 0.6333333333333333%');
    expect(host.textContent).toContain('Today (UTC)');
    expect(host.textContent).toContain('June (UTC)');
    expect(host.textContent).toContain('Issues');
    expect(host.textContent).toContain('Confirm emails');
    expect(host.textContent).toContain('Daily report');
    expect(host.textContent).toContain('Daily reports');
    expect(host.textContent).toContain('Held back for TruckeeLights');
    expect(host.textContent).toMatch(/10 of 100/);
    expect(host.textContent).toMatch(/162 of 3,000/);
    expect(host.textContent).toContain('19');
    expect(host.textContent).toContain('36');
    expect(host.textContent).toContain('17');
    expect(host.textContent).toContain('90');
  });

  it('renders every failure group and a backlog with no apply error', async () => {
    adminNlHealth.mockResolvedValue({
      asOf: '2031-06-15T19:00:00Z',
      failures: [
        { path: 'confirm', state: 'failed', errorCode: 'http_422', n: 2, lastAt: '2031-06-12T08:41:00Z' },
        { path: 'confirm', state: 'ambiguous', errorCode: 'timeout', n: 1, lastAt: '2031-06-11T08:41:00Z' },
        { path: 'issue', state: 'failed', errorCode: 'bounce', n: 4, lastAt: '2031-06-10T08:41:00Z' },
      ],
      applyErrors: [],
      alerts: [],
      worker: { leaseUntil: null, retentionDay: '2031-06-15', issuesRetentionDay: '2031-06-15' },
      otherMailSeen: { utcDay: 0, month: 0 },
    });
    adminNlStats.mockResolvedValue({
      budget: {
        utcDay: '2031-06-15', limitDay: 100, limitMonth: 3000, otherSendersDay: 0, otherSendersMonth: 0,
        dayUsed: { confirm: 0, report: 0, issue: 0 }, monthUsed: { confirm: 0, report: 0, issue: 0 },
      },
      providerBacklog: 4,
    });
    await act(async () => root.render(<NlHealth onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(host.textContent).toContain('http_422');
    expect(host.textContent).toContain('timeout');
    expect(host.textContent).toContain('acceptance unknown');
    expect(host.textContent).toContain('bounce');
    expect(host.textContent).toContain('4 waiting to apply');
    expect(host.textContent).not.toContain('·  failed to apply');
  });

  it('stats forbidden calls onForbidden', async () => {
    adminNlHealth.mockResolvedValue({
      asOf: 'x', failures: [], applyErrors: [], alerts: [], worker: { leaseUntil: null, retentionDay: null, issuesRetentionDay: null },
      otherMailSeen: { utcDay: 0, month: 0 },
    });
    adminNlStats.mockRejectedValue(new DataError('forbidden'));
    const onForbidden = vi.fn();
    await act(async () => root.render(<NlHealth onForbidden={onForbidden} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(onForbidden).toHaveBeenCalledTimes(1);
  });
});