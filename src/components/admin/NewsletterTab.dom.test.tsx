// @vitest-environment happy-dom
// AC-NA-41, AC-NA-48 (section loaders): lazy loads per section while active.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  adminNlOverview, adminNlSubscribers, adminNlIssues, adminNlHealth, adminNlStats,
} = vi.hoisted(() => ({
  adminNlOverview: vi.fn(),
  adminNlSubscribers: vi.fn(),
  adminNlIssues: vi.fn(),
  adminNlHealth: vi.fn(),
  adminNlStats: vi.fn(),
}));

vi.mock('@/lib/data', async () => {
  const actual = await vi.importActual<typeof import('@/lib/data/errors')>('@/lib/data/errors');
  return {
    ...actual,
    adminNlOverview, adminNlSubscribers, adminNlIssues, adminNlHealth, adminNlStats,
    toDataError: actual.toDataError,
  };
});

import NewsletterTab from './NewsletterTab';
import { DataError } from '@/lib/data/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;

const overviewPayload = {
  asOf: '2031-06-15T19:00:00Z',
  counts: { active: 1, paused: 0, pending: 0, unsubscribed: 0, suppressed: 0 },
  cadence: { both: 1, weeklyOnly: 0, monthlyOnly: 0, neither: 0 },
  weeklySignups: [
    '2031-03-24', '2031-03-31', '2031-04-07', '2031-04-14', '2031-04-21', '2031-04-28',
    '2031-05-05', '2031-05-12', '2031-05-19', '2031-05-26', '2031-06-02', '2031-06-09',
  ].map((weekStart, i) => ({ weekStart, n: i === 11 ? 1 : 0 })),
  switches: { enrollOpen: true, sendOn: false },
  next: null,
};

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.useFakeTimers();
  adminNlOverview.mockReset().mockResolvedValue(overviewPayload);
  adminNlSubscribers.mockReset();
  adminNlIssues.mockReset().mockResolvedValue({ asOf: 'x', upcoming: [], history: [], nextCursor: null });
  adminNlHealth.mockReset().mockResolvedValue({
    asOf: '2031-06-15T19:00:00Z', failures: [], applyErrors: [], alerts: [], worker: { leaseUntil: null, retentionDay: null, issuesRetentionDay: null },
    otherMailSeen: { utcDay: 0, month: 0 },
  });
  adminNlStats.mockReset().mockResolvedValue({
    budget: { utcDay: '2031-06-15', limitDay: 100, limitMonth: 3000, otherSendersDay: 0, otherSendersMonth: 0,
      dayUsed: { confirm: 0, report: 0, issue: 0 }, monthUsed: { confirm: 0, report: 0, issue: 0 } },
    providerBacklog: 0,
  });
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
});

async function render(active: boolean) {
  await act(async () => root.render(<NewsletterTab onForbidden={vi.fn()} active={active} />));
  await act(async () => { vi.runOnlyPendingTimers(); });
}

async function clickSection(label: string) {
  const btn = [...host.querySelectorAll('.fb')].find((b) => b.textContent?.startsWith(label));
  await act(async () => (btn as HTMLButtonElement).click());
  await act(async () => { vi.runOnlyPendingTimers(); });
}

describe('NewsletterTab loading', () => {
  it('loads overview only when active; sections load on first open', async () => {
    await render(false);
    expect(adminNlOverview).not.toHaveBeenCalled();
    await render(true);
    expect(adminNlOverview).toHaveBeenCalledTimes(1);
    await clickSection('Subscribers');
    expect(adminNlSubscribers).not.toHaveBeenCalled();
    await clickSection('Issues');
    expect(adminNlIssues).toHaveBeenCalledTimes(1);
    await clickSection('Health');
    expect(adminNlHealth).toHaveBeenCalledTimes(1);
    expect(adminNlStats).toHaveBeenCalledTimes(1);
    await clickSection('Overview');
    await clickSection('Issues');
    expect(adminNlIssues).toHaveBeenCalledTimes(1);
  });

  it('keeps Overview mounted when another section is shown', async () => {
    await render(true);
    expect(adminNlOverview).toHaveBeenCalledTimes(1);
    await clickSection('Subscribers');
    await clickSection('Overview');
    expect(adminNlOverview).toHaveBeenCalledTimes(1);
  });

  it('Refresh retriggers the section loader', async () => {
    await render(true);
    await clickSection('Issues');
    const refresh = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Refresh' && !b.closest('[hidden]'),
    )!;
    await act(async () => refresh.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(adminNlIssues).toHaveBeenCalledTimes(2);
  });

  it('forbidden on overview calls onForbidden without painting', async () => {
    const onForbidden = vi.fn();
    adminNlOverview.mockRejectedValue(new DataError('forbidden'));
    await act(async () => root.render(<NewsletterTab onForbidden={onForbidden} active />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(onForbidden).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.nl-tile')).toBeNull();
  });
});