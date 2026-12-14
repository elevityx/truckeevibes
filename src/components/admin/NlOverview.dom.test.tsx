// @vitest-environment happy-dom
// AC-NA-42: Overview tiles, bars, switches, next issue copy.
import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { adminNlOverview } = vi.hoisted(() => ({ adminNlOverview: vi.fn() }));
vi.mock('@/lib/data', async () => {
  const actual = await vi.importActual<typeof import('@/lib/data/errors')>('@/lib/data/errors');
  return { ...actual, adminNlOverview };
});

import NlOverview from './NlOverview';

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

describe('NlOverview', () => {
  it('still loads when Strict Mode clears the first timer', async () => {
    adminNlOverview.mockResolvedValue({
      asOf: '2031-06-16T01:00:00Z',
      counts: { active: 1, paused: 0, pending: 0, unsubscribed: 0, suppressed: 0 },
      cadence: { both: 1, weeklyOnly: 0, monthlyOnly: 0, neither: 0 },
      weeklySignups: [],
      switches: { enrollOpen: false, sendOn: false },
      next: null,
    });
    await act(async () => root.render(<StrictMode><NlOverview onForbidden={vi.fn()} /></StrictMode>));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(adminNlOverview).toHaveBeenCalledTimes(1);
  });

  it('renders five tiles, footnote, switches and next issue line', async () => {
    const weeks = Array.from({ length: 12 }, (_, i) => ({ weekStart: `2031-0${3 + Math.floor(i / 4)}-${String(1 + (i % 4) * 7).padStart(2, '0')}`, n: i === 11 ? 2 : 0 }));
    weeks[11] = { weekStart: '2031-06-09', n: 2 };
    adminNlOverview.mockResolvedValue({
      asOf: '2031-06-16T01:00:00Z',
      counts: { active: 4, paused: 1, pending: 1, unsubscribed: 0, suppressed: 0 },
      cadence: { both: 3, weeklyOnly: 1, monthlyOnly: 0, neither: 1 },
      weeklySignups: weeks,
      switches: { enrollOpen: true, sendOn: true },
      next: { code: 'W-2031-06-16', kind: 'weekly', sendAt: '2031-06-16T01:00:00Z' },
    });
    await act(async () => root.render(<NlOverview onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(host.textContent).toContain('Active');
    expect(host.textContent).toContain('getting emails');
    expect(host.textContent).toContain('not confirmed yet');
    expect(host.textContent).toContain('Neither');
    expect(host.textContent).toContain('Sign-up open');
    expect(host.textContent).toContain('Sending on');
    expect(host.textContent).toContain('Next issue: W-2031-06-16');
    expect(host.textContent).toContain('Sun Jun 15 at 6:00 pm');
    expect(host.textContent).toContain('Includes people who later unsubscribed or deleted their address.');
    expect(host.textContent).toContain('The current week is still filling.');
    expect(host.textContent).toContain('Rehearsal addresses and rehearsal issues');
    expect(host.textContent).toContain('* this week so far');
  });

  it('zero signups and no next issue', async () => {
    adminNlOverview.mockResolvedValue({
      asOf: 'x', counts: { active: 0, paused: 0, pending: 0, unsubscribed: 0, suppressed: 0 },
      cadence: { both: 0, weeklyOnly: 0, monthlyOnly: 0, neither: 0 },
      weeklySignups: [
        '2031-03-24', '2031-03-31', '2031-04-07', '2031-04-14', '2031-04-21', '2031-04-28',
        '2031-05-05', '2031-05-12', '2031-05-19', '2031-05-26', '2031-06-02', '2031-06-09',
      ].map((weekStart) => ({ weekStart, n: 0 })),
      switches: { enrollOpen: false, sendOn: false }, next: null,
    });
    await act(async () => root.render(<NlOverview onForbidden={vi.fn()} />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(host.textContent).toContain('No confirmed sign-ups in the last 12 weeks');
    expect(host.textContent).toContain('Nobody is getting emails yet');
    expect(host.textContent).toContain('No issue scheduled yet');
  });
});