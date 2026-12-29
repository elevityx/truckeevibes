// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';

const list = vi.fn();
const detail = vi.fn();
const mediaUrls = vi.fn();
const decide = vi.fn();

vi.mock('@/lib/data/adminSubmissions', () => ({
  adminSubmissionsList: () => list(),
  adminSubmissionDetail: (...args: unknown[]) => detail(...args),
  adminSubmissionMediaUrls: (...args: unknown[]) => mediaUrls(...args),
  adminRetrySubmissionNotify: vi.fn(),
  adminSubmissionDecide: (...args: unknown[]) => decide(...args),
  openSubmissionCount: (rows: { status: string }[]) =>
    rows.filter((r) => r.status === 'pending' || r.status === 'uploading').length,
  SUBMISSION_APPROVE_CATEGORIES: ['community', 'music'],
  FLAGGED_REASON: 'This entry cannot be published.',
}));

import SubmissionsTab from './SubmissionsTab';
import fixture from '@/lib/data/fixtures/submission-detail.json';

const ID = '11111111-1111-4111-8111-111111111111';

describe('SubmissionsTab', () => {
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    list.mockResolvedValue([
      {
        id: ID,
        kind: 'event',
        status: 'pending',
        title: 'Trail cleanup',
        organizer: 'Friends',
        createdAt: '2026-12-16T20:00:00Z',
        notifyStatus: 'sent',
        calendarDisposition: 'none',
      },
    ]);
    detail.mockResolvedValue({
      id: ID,
      kind: 'event',
      status: 'pending',
      payload: {
        title: 'Trail cleanup',
        contact_email: 'staff-only@example.test',
        calendar_url: 'https://cal.example.test/feed',
        calendar_permission: true,
      },
      media: [{ path: 'p/1.jpg', name: '1.jpg', type: 'image/jpeg', size: 1, slot: 1 }],
      notifyStatus: 'sent',
      calendarDisposition: 'none',
      warnings: { optOutMatch: false, suppressionMatch: false },
      series: null,
      contactErased: false,
    });
    mediaUrls.mockResolvedValue([{ name: '1.jpg', url: 'https://signed.test/1.jpg', path: 'p/1.jpg' }]);
    decide.mockResolvedValue('approved');
  });

  async function renderTab() {
    const root = createRoot(host);
    await act(async () => {
      root.render(createElement(SubmissionsTab, { onForbidden: () => {}, active: true, onOpenCount: () => {} }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    return root;
  }

  it('loads the list when active and shows a row title', async () => {
    const root = await renderTab();
    expect(host.textContent).toContain('Trail cleanup');
    expect(list).toHaveBeenCalled();
    root.unmount();
  });

  it('shows staff detail and unchecked image slots until staff opt in', async () => {
    const root = await renderTab();
    const head = host.querySelector('.qhead') as HTMLButtonElement;
    await act(async () => {
      head.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('Staff only');
    expect(host.textContent).toContain('staff-only@example.test');
    const box = host.querySelector('input[type=checkbox]') as HTMLInputElement;
    expect(box.checked).toBe(false);
    root.unmount();
  });

  it('approves with only selected slots', async () => {
    const root = await renderTab();
    const head = host.querySelector('.qhead') as HTMLButtonElement;
    await act(async () => {
      head.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const box = host.querySelector('fieldset input[type=checkbox]') as HTMLInputElement;
    await act(async () => {
      box.click();
    });
    const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
    const summaryText = 'A staff-written summary that is long enough to publish.';
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(textarea, summaryText);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const approve = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Approve'))!;
    await act(async () => {
      approve.click();
      await Promise.resolve();
    });
    expect(decide).toHaveBeenCalledWith(ID, 'approve', {
      summary: summaryText,
      categories: ['community'],
      approveSlots: [1],
    });
    root.unmount();
  });

  it('ignores stale detail when a second row opens before the first finishes', async () => {
    const ID2 = '22222222-2222-4222-8222-222222222222';
    list.mockResolvedValue([
      {
        id: ID,
        kind: 'event',
        status: 'pending',
        title: 'First',
        organizer: 'A',
        createdAt: '2026-12-16T20:00:00Z',
        notifyStatus: null,
        calendarDisposition: 'none',
      },
      {
        id: ID2,
        kind: 'event',
        status: 'pending',
        title: 'Second',
        organizer: 'B',
        createdAt: '2026-12-16T21:00:00Z',
        notifyStatus: null,
        calendarDisposition: 'none',
      },
    ]);
    let resolveFirst: (v: unknown) => void;
    const firstPending = new Promise((r) => {
      resolveFirst = r;
    });
    detail.mockImplementation((id: string) => {
      if (id === ID) {
        return firstPending.then(() => ({
          id: ID,
          kind: 'event',
          status: 'pending',
          payload: { title: 'First' },
          media: [],
          notifyStatus: null,
          calendarDisposition: 'none',
          warnings: { optOutMatch: false, suppressionMatch: false },
        }));
      }
      return Promise.resolve({
        id: ID2,
        kind: 'event',
        status: 'pending',
        payload: { title: 'Second' },
        media: [],
        notifyStatus: null,
        calendarDisposition: 'none',
        warnings: { optOutMatch: false, suppressionMatch: false },
      });
    });
    const root = await renderTab();
    const heads = [...host.querySelectorAll('.qhead')] as HTMLButtonElement[];
    await act(async () => {
      heads[0].click();
    });
    await act(async () => {
      heads[1].click();
      await Promise.resolve();
    });
    await act(async () => {
      resolveFirst!({
        id: ID,
        kind: 'event',
        status: 'pending',
        payload: { title: 'First' },
        media: [],
        notifyStatus: null,
        calendarDisposition: 'none',
        warnings: { optOutMatch: false, suppressionMatch: false },
      });
      await Promise.resolve();
    });
    expect(host.textContent).toContain('Second');
    expect(host.textContent).not.toContain('Staff only');
    root.unmount();
  });

  async function openFirst() {
    const root = await renderTab();
    await act(async () => {
      (host.querySelector('.qhead') as HTMLButtonElement).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    return root;
  }
  const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text));

  // F4: the response below is what admin_submission_detail really returns (pgTAP 62 pins its keys), read by the real mapper.
  it('shows the time, weekday names and skipped dates of the database response', async () => {
    const real = await vi.importActual<typeof import('@/lib/data/adminSubmissions')>('@/lib/data/adminSubmissions');
    detail.mockResolvedValue({ ...real.mapDetail(fixture), id: ID });
    const root = await openFirst();
    expect(host.textContent).toContain('Friday, January 8, 2027');
    expect(host.textContent).toMatch(/9:00\sPM to 12:30\sAM \(ends next day\) Pacific/);
    expect(host.textContent).toContain('Friday, Saturday');
    expect(host.textContent).toContain('Saturday, January 16, 2027');
    root.unmount();
  });

  it('F14 says why a flagged entry can never be approved, and locks the button', async () => {
    const base = await detail();
    detail.mockResolvedValue({ ...base, warnings: { optOutMatch: false, suppressionMatch: true } });
    const root = await openFirst();
    expect(host.textContent).toContain('This entry cannot be published.');
    expect((button('Approve') as HTMLButtonElement).disabled).toBe(true);
    expect((button('Decline submission') as HTMLButtonElement).disabled).toBe(false);
    root.unmount();
  });

  it('F3 offers to remove the upcoming dates when stopping a series', async () => {
    const base = await detail();
    detail.mockResolvedValue({ ...base, status: 'approved', series: { stopped: false, upcoming: 13 } });
    const root = await openFirst();
    expect(host.textContent).toContain('13 upcoming dates are published');
    await act(async () => {
      button('remove upcoming dates')!.click();
      await Promise.resolve();
    });
    expect(decide).toHaveBeenCalledWith(ID, 'stop_series_remove', undefined);
    root.unmount();
  });
});
