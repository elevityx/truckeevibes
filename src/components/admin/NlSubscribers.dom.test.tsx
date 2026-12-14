// @vitest-environment happy-dom
// AC-NA-43, 44, 48, 50, 55, 56: subscribers privacy, debounce, remove, ordering.
import { act } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { adminNlSubscribers, adminNlRemove } = vi.hoisted(() => ({
  adminNlSubscribers: vi.fn(),
  adminNlRemove: vi.fn(),
}));

vi.mock('@/lib/data', async () => {
  const actual = await vi.importActual<typeof import('@/lib/data/errors')>('@/lib/data/errors');
  return { ...actual, adminNlSubscribers, adminNlRemove, toDataError: actual.toDataError };
});

import NlSubscribers from './NlSubscribers';
import { DataError } from '@/lib/data/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;

const PID = '11111111-1111-4111-8111-111111111111';
const emptyCounts = { all: 0, active: 0, paused: 0, pending: 0, unsubscribed: 0, suppressed: 0 };

function page(rows: object[], extra: Partial<{ next_cursor: string | null; counts: typeof emptyCounts }> = {}) {
  return {
    asOf: '2031-06-15T19:00:00Z',
    rows,
    nextCursor: extra.next_cursor ?? null,
    counts: extra.counts ?? { ...emptyCounts, all: rows.length, active: rows.length },
  };
}

function row(over: Record<string, unknown> = {}) {
  return {
    publicId: PID,
    email: 'person@example.test',
    status: 'active' as const,
    pausedUntil: null,
    signedUpAt: '2031-06-01T12:00:00Z',
    confirmedAt: null,
    weekly: true,
    monthly: true,
    lastAcceptedAt: null,
    source: 'sheet',
    blockReason: null,
    test: false,
    ...over,
  };
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.useFakeTimers();
  adminNlSubscribers.mockReset();
  adminNlRemove.mockReset();
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
});

function inputSearch(value: string) {
  const input = host.querySelector('input[type="search"]') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

async function mount() {
  await act(async () => root.render(<NlSubscribers onForbidden={vi.fn()} />));
}

describe('privacy (AC-NA-55)', () => {
  it('shows hidden note and does not load until Show list or 3-char search', async () => {
    adminNlSubscribers.mockResolvedValue(page([]));
    await mount();
    expect(host.textContent).toContain('Addresses stay hidden until you search');
    expect(host.textContent).toContain('Show list');
    expect(adminNlSubscribers).not.toHaveBeenCalled();
    inputSearch('gm');
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(adminNlSubscribers).not.toHaveBeenCalled();
    await act(async () => {
      inputSearch('gmail');
      vi.advanceTimersByTime(300);
    });
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); });
    expect(adminNlSubscribers).toHaveBeenCalledWith(expect.objectContaining({ query: 'gmail' }));
  });

  it('Show list loads with empty query; Hide clears state', async () => {
    adminNlSubscribers.mockResolvedValue(page([row()]));
    await mount();
    const show = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!;
    await act(async () => show.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(adminNlSubscribers).toHaveBeenCalledWith(expect.objectContaining({ query: '' }));
    inputSearch('abcdef');
    await act(async () => { vi.advanceTimersByTime(300); });
    const hide = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Hide list')!;
    await act(async () => hide.click());
    expect(host.textContent).toContain('Addresses stay hidden until you search');
    expect(host.querySelector('table')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(adminNlSubscribers).toHaveBeenCalledTimes(1);
  });
});

describe('debounce and stale reads (AC-NA-43)', () => {
  it('debounces search and drops stale responses', async () => {
    let resolveSlow!: (v: unknown) => void;
    const slow = new Promise((r) => { resolveSlow = r; });
    adminNlSubscribers
      .mockResolvedValueOnce(page([]))
      .mockReturnValueOnce(slow)
      .mockResolvedValueOnce(page([row({ email: 'new@example.test' })], { counts: { ...emptyCounts, all: 1, active: 1 } }));
    await mount();
    const show = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!;
    await act(async () => show.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    adminNlSubscribers.mockClear();
    await act(async () => { inputSearch('gma'); vi.advanceTimersByTime(300); });
    await act(async () => { vi.runOnlyPendingTimers(); });
    await act(async () => { inputSearch('gmail'); vi.advanceTimersByTime(300); });
    await act(async () => { vi.runOnlyPendingTimers(); });
    resolveSlow(page([row({ email: 'stale@example.test' })]));
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).not.toContain('stale@example.test');
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('new@example.test');
  });
});

describe('Remove (AC-NA-44)', () => {
  it('dialog copy, focus on Cancel, success toast and reload', async () => {
    adminNlSubscribers
      .mockResolvedValueOnce(page([row()], { counts: { ...emptyCounts, all: 1, active: 1 } }))
      .mockResolvedValueOnce(page([], { counts: emptyCounts }));
    adminNlRemove.mockResolvedValue({ ok: true });
    await mount();
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    const removeBtn = host.querySelector('button[aria-label^="Remove"]') as HTMLButtonElement;
    await act(async () => removeBtn.click());
    expect(host.textContent).toContain('Remove person@example.test?');
    expect(host.textContent).toContain('They can sign up again.');
    const cancel = [...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Cancel')!;
    expect(document.activeElement).toBe(cancel);
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('Removed person@example.test.');
    expect(adminNlRemove).toHaveBeenCalledWith(PID);
    expect(adminNlSubscribers).toHaveBeenCalledTimes(2);
  });

  it('blocked row copy and forbidden calls onForbidden', async () => {
    adminNlSubscribers.mockResolvedValue(page([row({ status: 'suppressed', blockReason: 'bounce' })], {
      counts: { ...emptyCounts, all: 1, suppressed: 1 },
    }));
    const onForbidden = vi.fn();
    await act(async () => root.render(<NlSubscribers onForbidden={onForbidden} />));
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    await act(async () => (host.querySelector('button[aria-label^="Remove"]') as HTMLButtonElement).click());
    expect(host.textContent).toContain("It stays blocked, so it can't sign up again.");
    adminNlRemove.mockRejectedValue(new DataError('forbidden'));
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
    await act(async () => { await Promise.resolve(); });
    expect(onForbidden).toHaveBeenCalled();
  });
});

describe('unmount while pending (AC-NA-50)', () => {
  it('does not update after unmount while adminNlSubscribers is pending', async () => {
    let resolve!: (v: unknown) => void;
    adminNlSubscribers.mockImplementation(() => new Promise((r) => { resolve = r; }));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await mount();
      await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
      await act(async () => { vi.runOnlyPendingTimers(); });
      expect(adminNlSubscribers).toHaveBeenCalledTimes(1);
      await act(async () => root.unmount());
      resolve(page([row()]));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(host.textContent ?? '').not.toContain('person@example.test');
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });

  it('does not update after unmount while adminNlRemove is pending', async () => {
    let resolveRemove!: (v: unknown) => void;
    adminNlSubscribers.mockResolvedValue(page([row()], { counts: { ...emptyCounts, all: 1, active: 1 } }));
    adminNlRemove.mockImplementation(() => new Promise((r) => { resolveRemove = r; }));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await mount();
      await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
      await act(async () => { vi.runOnlyPendingTimers(); });
      await act(async () => (host.querySelector('button[aria-label^="Remove"]') as HTMLButtonElement).click());
      await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
      expect(adminNlRemove).toHaveBeenCalledTimes(1);
      await act(async () => root.unmount());
      resolveRemove({ ok: true });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(host.textContent ?? '').not.toContain('Removed person@example.test');
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });
});

describe('hide, remove and paging races (AC-NA-55, AC-NA-56)', () => {
  async function showPeople() {
    await mount();
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
  }

  it('Hide during a pending Remove drops the address, the toast and any further list read', async () => {
    let resolveRemove!: (v: unknown) => void;
    adminNlSubscribers.mockResolvedValue(page([row()], { counts: { ...emptyCounts, all: 1, active: 1 } }));
    adminNlRemove.mockReturnValue(new Promise((r) => { resolveRemove = r; }));
    await showPeople();
    const calls = adminNlSubscribers.mock.calls.length;
    await act(async () => (host.querySelector('button[aria-label^="Remove"]') as HTMLButtonElement).click());
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Hide list')!.click());
    resolveRemove({ ok: true });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.textContent).toContain('Addresses stay hidden until you search');
    expect(host.textContent).not.toContain('Removed person@example.test');
    expect(host.textContent).not.toContain('person@example.test');
    expect(adminNlSubscribers.mock.calls.length).toBe(calls);
  });

  it('clearing a search below 3 characters drops an in-flight read and does not paint', async () => {
    let resolveSearch!: (v: unknown) => void;
    adminNlSubscribers.mockReturnValue(new Promise((r) => { resolveSearch = r; }));
    await mount();
    await act(async () => {
      inputSearch('gmail');
      vi.advanceTimersByTime(300);
    });
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(adminNlSubscribers).toHaveBeenCalledTimes(1);
    await act(async () => {
      inputSearch('gm');
      vi.advanceTimersByTime(300);
    });
    resolveSearch(page([row()]));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.textContent).toContain('Addresses stay hidden until you search');
    expect(host.textContent).not.toContain('person@example.test');
    expect(adminNlSubscribers).toHaveBeenCalledTimes(1);
  });

  it('shortening a search below 3 chars closes the Remove dialog and clears any address toast', async () => {
    const row2 = row({ publicId: '22222222-2222-4222-8222-222222222222', email: 'other@example.test' });
    adminNlSubscribers
      .mockResolvedValueOnce(page([row(), row2], { counts: { ...emptyCounts, all: 2, active: 2 } }))
      .mockResolvedValueOnce(page([row2], { counts: { ...emptyCounts, all: 1, active: 1 } }));
    adminNlRemove.mockResolvedValue({ ok: true });
    await mount();
    await act(async () => { inputSearch('example'); vi.advanceTimersByTime(300); });
    await act(async () => { vi.runOnlyPendingTimers(); });
    // Remove first row to create an address toast, then open dialog on second row
    await act(async () => (host.querySelector('button[aria-label="Remove person@example.test"]') as HTMLButtonElement).click());
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.textContent).toContain('Removed person@example.test.');
    await act(async () => (host.querySelector('button[aria-label="Remove other@example.test"]') as HTMLButtonElement).click());
    expect(host.textContent).toContain('Remove other@example.test?');
    await act(async () => { inputSearch('ex'); vi.advanceTimersByTime(300); });
    expect(host.textContent).toContain('Addresses stay hidden until you search');
    expect(host.textContent).not.toContain('Remove other@example.test?');
    expect(host.textContent).not.toContain('Removed person@example.test.');
    expect(host.textContent).not.toContain('other@example.test');
    expect(host.textContent).not.toContain('person@example.test');
  });

  it('typing <3 chars then pressing Show list within 300ms does not wipe the opened list', async () => {
    adminNlSubscribers.mockResolvedValue(page([row()], { counts: { ...emptyCounts, all: 1, active: 1 } }));
    await mount();
    await act(async () => { inputSearch('ab'); });
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => { vi.advanceTimersByTime(350); });
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); });
    expect(host.textContent).toContain('person@example.test');
    expect(host.textContent).not.toContain('Addresses stay hidden until you search');
  });

  it('reopening the list while Remove is pending reconciles the reopened list without restoring the retired toast', async () => {
    let resolveRemove!: (v: unknown) => void;
    const row2 = row({ publicId: '22222222-2222-4222-8222-222222222222', email: 'keep@example.test' });
    adminNlSubscribers
      .mockResolvedValueOnce(page([row(), row2], { counts: { ...emptyCounts, all: 2, active: 2 } }))
      .mockResolvedValueOnce(page([row(), row2], { counts: { ...emptyCounts, all: 2, active: 2 } }))
      .mockResolvedValueOnce(page([row2], { counts: { ...emptyCounts, all: 1, active: 1 } }));
    adminNlRemove.mockReturnValue(new Promise((r) => { resolveRemove = r; }));
    await showPeople();
    await act(async () => (host.querySelector('button[aria-label="Remove person@example.test"]') as HTMLButtonElement).click());
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Hide list')!.click());
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(adminNlSubscribers).toHaveBeenCalledTimes(2);
    resolveRemove({ ok: true });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(adminNlSubscribers).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain('keep@example.test');
    expect(host.textContent).not.toContain('person@example.test');
    expect(host.textContent).not.toContain('Removed person@example.test.');
  });

  it('applying a search while another section is active loads that search on return', async () => {
    adminNlSubscribers
      .mockResolvedValueOnce(page([row({ email: 'unfiltered@example.test' })], { counts: { ...emptyCounts, all: 1, active: 1 } }))
      .mockResolvedValueOnce(page([row({ email: 'match@example.test' })], { counts: { ...emptyCounts, all: 1, active: 1 } }));
    await act(async () => root.render(<NlSubscribers onForbidden={vi.fn()} active />));
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(host.textContent).toContain('unfiltered@example.test');
    await act(async () => { inputSearch('match'); });
    await act(async () => root.render(<NlSubscribers onForbidden={vi.fn()} active={false} />));
    await act(async () => { vi.advanceTimersByTime(300); });
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(adminNlSubscribers).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<NlSubscribers onForbidden={vi.fn()} active />));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(adminNlSubscribers).toHaveBeenCalledTimes(2);
    expect(adminNlSubscribers).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'match' }));
    expect(host.textContent).toContain('match@example.test');
    expect(host.textContent).not.toContain('unfiltered@example.test');
  });

  it('selecting a status chip while hidden requests that status once Show list is pressed', async () => {
    adminNlSubscribers.mockResolvedValue(page([row({ status: 'suppressed', blockReason: 'bounce' })], {
      counts: { ...emptyCounts, all: 1, suppressed: 1 },
    }));
    await mount();
    const blocked = [...host.querySelectorAll('.fb')].find((b) => b.textContent?.startsWith('Blocked')) as HTMLButtonElement;
    await act(async () => blocked.click());
    expect(adminNlSubscribers).not.toHaveBeenCalled();
    expect(blocked.getAttribute('aria-pressed')).toBe('true');
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(adminNlSubscribers).toHaveBeenCalledWith(expect.objectContaining({ status: 'suppressed' }));
  });

  it('AC-NA-56(d) settling Remove after a filter change reloads with the new filter key', async () => {
    let resolveRemove!: (v: unknown) => void;
    adminNlSubscribers
      .mockResolvedValueOnce(page([row()], { next_cursor: 'c-1', counts: { ...emptyCounts, all: 2, active: 2 } }))
      .mockResolvedValueOnce(page([row()], { counts: { ...emptyCounts, all: 2, active: 2 } }))
      .mockResolvedValueOnce(page([], { counts: emptyCounts }));
    adminNlRemove.mockRejectedValueOnce(new DataError('unknown'));
    await showPeople();
    await act(async () => (host.querySelector('button[aria-label^="Remove"]') as HTMLButtonElement).click());
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('person@example.test');
    expect(host.textContent).toContain("Couldn't remove (unknown).");
    expect(host.querySelector('.nl-more')).toBeTruthy();

    adminNlRemove.mockReturnValueOnce(new Promise((r) => { resolveRemove = r; }));
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Retry') as HTMLButtonElement).click());
    await act(async () => ([...host.querySelectorAll('.fb')].find((b) => b.textContent?.startsWith('Active')) as HTMLButtonElement).click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    const beforeSettle = adminNlSubscribers.mock.calls.length;
    resolveRemove({ ok: true });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const afterSettle = adminNlSubscribers.mock.calls.slice(beforeSettle);
    expect(afterSettle.length).toBe(1);
    expect(afterSettle[0][0]).toEqual(expect.objectContaining({ status: 'active', cursor: null }));
  });

  it('AC-NA-56(b, c) first-page reads racing Remove never overwrite the post-Remove reload', async () => {
    let resolveBefore!: (v: unknown) => void;
    let resolveRemove!: (v: unknown) => void;
    const row2 = row({ publicId: '22222222-2222-4222-8222-222222222222', email: 'after@example.test' });
    adminNlSubscribers
      .mockResolvedValueOnce(page([row()], { counts: { ...emptyCounts, all: 1, active: 1 } }))
      .mockReturnValueOnce(new Promise((r) => { resolveBefore = r; }))
      .mockResolvedValueOnce(page([row2], { counts: { ...emptyCounts, all: 1, active: 1 } }));
    adminNlRemove.mockReturnValue(new Promise((r) => { resolveRemove = r; }));
    await showPeople();
    // Start a Refresh before Remove begins
    await act(async () => ([...host.querySelectorAll('button')].find((b) => b.textContent === 'Refresh') as HTMLButtonElement).click());
    await act(async () => (host.querySelector('button[aria-label^="Remove"]') as HTMLButtonElement).click());
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
    resolveRemove({ ok: true });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    // Now resolve the pre-Remove first-page read AFTER Remove reloaded
    resolveBefore(page([row({ email: 'stale-before@example.test' })], { counts: { ...emptyCounts, all: 9, active: 9 } }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.querySelector('table')?.textContent ?? '').toContain('after@example.test');
    expect(host.querySelector('table')?.textContent ?? '').not.toContain('stale-before@example.test');
    expect(host.querySelector('table')?.textContent ?? '').not.toContain('person@example.test');
    expect(host.querySelector('.nl-cards')?.textContent ?? '').not.toContain('person@example.test');
  });

  it('AC-NA-56(c) a first-page read resolving before Remove completes is replaced by the post-Remove reload', async () => {
    let resolveBefore!: (v: unknown) => void;
    let resolveRemove!: (v: unknown) => void;
    const row2 = row({ publicId: '22222222-2222-4222-8222-222222222222', email: 'reloaded@example.test' });
    adminNlSubscribers
      .mockResolvedValueOnce(page([row()], { counts: { ...emptyCounts, all: 1, active: 1 } }))
      .mockReturnValueOnce(new Promise((r) => { resolveBefore = r; }))
      .mockResolvedValueOnce(page([row2], { counts: { ...emptyCounts, all: 1, active: 1 } }));
    adminNlRemove.mockReturnValue(new Promise((r) => { resolveRemove = r; }));
    await showPeople();
    await act(async () => ([...host.querySelectorAll('button')].find((b) => b.textContent === 'Refresh') as HTMLButtonElement).click());
    await act(async () => (host.querySelector('button[aria-label^="Remove"]') as HTMLButtonElement).click());
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
    // Resolve the pre-Remove read BEFORE Remove finishes
    resolveBefore(page([row({ publicId: '33333333-3333-4333-8333-333333333333', email: 'during@example.test' }), row()], { counts: { ...emptyCounts, all: 2, active: 2 } }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.querySelector('table')?.textContent ?? '').toContain('during@example.test');
    // Now Remove settles and triggers the replacement reload
    resolveRemove({ ok: true });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.querySelector('table')?.textContent ?? '').toContain('reloaded@example.test');
    expect(host.querySelector('table')?.textContent ?? '').not.toContain('during@example.test');
    expect(host.querySelector('table')?.textContent ?? '').not.toContain('person@example.test');
  });

  it('AC-NA-56(e) invoking a captured old Load-more handler after Remove ({ok:true} and not_found) makes zero paging requests', async () => {
    for (const outcome of [{ ok: true as const }, { ok: false as const, code: 'not_found' as const }]) {
      adminNlSubscribers.mockReset();
      adminNlRemove.mockReset();
      await act(async () => root.unmount());
      root = createRoot(host);
      let resolveReload!: (v: unknown) => void;
      let resolveRemove!: (v: unknown) => void;
      adminNlSubscribers
        .mockResolvedValueOnce(page([row()], { next_cursor: 'c-old', counts: { ...emptyCounts, all: 2, active: 2 } }))
        .mockReturnValueOnce(new Promise((r) => { resolveReload = r; }));
      adminNlRemove.mockReturnValueOnce(new Promise((r) => { resolveRemove = r; }));
      await showPeople();
      const moreBtn = host.querySelector('.nl-more') as HTMLButtonElement;
      expect(moreBtn).toBeTruthy();
      const propsKey = Object.keys(moreBtn).find((k) => k.startsWith('__reactProps$'))!;
      const oldOnClick = (moreBtn as unknown as Record<string, { onClick: () => void }>)[propsKey].onClick;
      await act(async () => (host.querySelector('button[aria-label^="Remove"]') as HTMLButtonElement).click());
      await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
      resolveRemove(outcome);
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(host.querySelector('.nl-more')).toBeNull();
      expect(host.querySelector('table')?.textContent ?? '').not.toContain('person@example.test');
      expect(host.querySelector('.nl-scard')).toBeNull();
      const before = adminNlSubscribers.mock.calls.length;
      await act(async () => { oldOnClick(); });
      const paging = adminNlSubscribers.mock.calls.slice(before).filter((c) => c[0].cursor);
      expect(paging).toHaveLength(0);
      resolveReload(page([], { counts: emptyCounts }));
      await act(async () => { await Promise.resolve(); });
    }
  });

  it('AC-NA-56(f) rejecting post-Remove reload keeps target and paging absent, and Retry commits fresh counts and cursor', async () => {
    const row2 = row({ publicId: '22222222-2222-4222-8222-222222222222', email: 'fresh@example.test' });
    adminNlSubscribers
      .mockResolvedValueOnce(page([row(), row2], { next_cursor: 'c-old', counts: { ...emptyCounts, all: 3, active: 3 } }))
      .mockRejectedValueOnce(new DataError('network'))
      .mockResolvedValueOnce(page([row2], { next_cursor: 'c-fresh', counts: { ...emptyCounts, all: 2, active: 2 } }));
    adminNlRemove.mockResolvedValue({ ok: true });
    await showPeople();
    await act(async () => (host.querySelector('button[aria-label="Remove person@example.test"]') as HTMLButtonElement).click());
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.textContent).toContain("Couldn't load (network).");
    expect(host.querySelector('table')?.textContent ?? '').not.toContain('person@example.test');
    expect(host.querySelector('.nl-cards')?.textContent ?? '').not.toContain('person@example.test');
    expect(host.querySelector('.nl-more')).toBeNull();
    const retry = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry') as HTMLButtonElement;
    expect(retry).toBeTruthy();
    await act(async () => retry.click());
    await act(async () => { await Promise.resolve(); });
    expect(adminNlSubscribers).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: null }));
    expect(host.textContent).toContain('fresh@example.test');
    expect(host.textContent).toContain('Showing 1 of 2.');
    expect(host.querySelector('.nl-more')).toBeTruthy();
  });

  it('a retired Load-more handler cannot reuse its old cursor once a newer page enables paging', async () => {
    adminNlSubscribers
      .mockResolvedValueOnce(page([row()], { next_cursor: 'c-old', counts: { ...emptyCounts, all: 3, active: 3 } }))
      .mockResolvedValueOnce(page([row({ email: 'active@example.test' })], { next_cursor: 'c-new', counts: { ...emptyCounts, all: 2, active: 2 } }));
    await showPeople();
    const moreBtn = host.querySelector('.nl-more') as HTMLButtonElement;
    const propsKey = Object.keys(moreBtn).find((k) => k.startsWith('__reactProps$'))!;
    const oldOnClick = (moreBtn as unknown as Record<string, { onClick: () => void }>)[propsKey].onClick;
    await act(async () => ([...host.querySelectorAll('.fb')].find((b) => b.textContent?.startsWith('Active')) as HTMLButtonElement).click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(host.querySelector('.nl-more')).toBeTruthy();
    const before = adminNlSubscribers.mock.calls.length;
    await act(async () => { oldOnClick(); });
    expect(adminNlSubscribers.mock.calls.slice(before)).toHaveLength(0);
  });
});

describe('subscriber controls (AC-NA-44, AC-NA-55)', () => {
  it('shows Updated and Refresh, status chips while hidden, Escape cancel, the dialog above the list, and the phone test pill', async () => {
    adminNlSubscribers.mockResolvedValue(page([row({ test: true })], { counts: { ...emptyCounts, all: 1, active: 1 } }));
    await mount();
    const chips = host.querySelector('[aria-label="Status filter"]');
    expect(chips).toBeTruthy();
    await act(async () => ([...chips!.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Active')) as HTMLButtonElement).click());
    expect(adminNlSubscribers).not.toHaveBeenCalled();
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(host.querySelector('.nl-bar')?.textContent).toContain('Updated');
    expect([...host.querySelectorAll('.nl-scard .pill')].some((p) => p.textContent === 'test')).toBe(true);
    await act(async () => (host.querySelector('button[aria-label^="Remove"]') as HTMLButtonElement).click());
    const confirm = host.querySelector('.confirm')!;
    const table = host.querySelector('table')!;
    expect(confirm.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(host.querySelector('.confirm')).toBeNull();
  });
});

describe('#280 quiet gate clears rows and keeps the search', () => {
  it('drops addresses when the quiet gate starts and reloads the same search after it passes', async () => {
    adminNlSubscribers
      .mockResolvedValueOnce(page([row()]))
      .mockResolvedValueOnce(page([row()]))
      .mockResolvedValueOnce(page([row({ email: 'reloaded@example.test' })]));
    const onForbidden = vi.fn();
    await act(async () => root.render(<NlSubscribers onForbidden={onForbidden} quietNonce={0} quietPass={0} />));
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    await act(async () => { inputSearch('uniq'); vi.advanceTimersByTime(300); });
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); });
    expect(host.textContent).toContain('person@example.test');
    const callsBefore = adminNlSubscribers.mock.calls.length;
    await act(async () => root.render(<NlSubscribers onForbidden={onForbidden} quietNonce={1} quietPass={0} />));
    expect(host.textContent).not.toContain('person@example.test');
    expect((host.querySelector('input[type="search"]') as HTMLInputElement).value).toBe('uniq');
    expect(adminNlSubscribers.mock.calls.length).toBe(callsBefore);
    await act(async () => root.render(<NlSubscribers onForbidden={onForbidden} quietNonce={1} quietPass={1} />));
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); });
    expect(adminNlSubscribers.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ query: 'uniq' }));
    expect(host.textContent).toContain('reloaded@example.test');
    expect((host.querySelector('input[type="search"]') as HTMLInputElement).value).toBe('uniq');
  });

  it('holds subscriber rows cleared while a search debounce fires before the quiet gate passes', async () => {
    let resolveInFlight!: (v: unknown) => void;
    adminNlSubscribers
      .mockResolvedValueOnce(page([row()]))
      .mockImplementationOnce(() => new Promise((r) => { resolveInFlight = r; }))
      .mockResolvedValue(page([row({ email: 'reloaded@example.test' })]));
    const onForbidden = vi.fn();
    await act(async () => root.render(<NlSubscribers onForbidden={onForbidden} quietPending={false} />));
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); });
    expect(host.textContent).toContain('person@example.test');
    await act(async () => (host.querySelector('button[aria-label^="Remove"]') as HTMLButtonElement).click());
    expect(host.querySelector('.confirm')?.textContent).toContain('person@example.test');
    await act(async () => { inputSearch('uniq'); });
    const refresh = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Refresh') as HTMLButtonElement;
    await act(async () => refresh.click());
    expect(adminNlSubscribers).toHaveBeenCalledTimes(2);

    await act(async () => {
      flushSync(() => {
        root.render(<NlSubscribers onForbidden={onForbidden} quietNonce={1} quietPending />);
      });
      expect(host.textContent).not.toContain('person@example.test');
      expect(host.querySelector('.confirm')).toBeNull();
      expect(host.querySelector('.toast')).toBeNull();
      expect((host.querySelector('input[type="search"]') as HTMLInputElement).value).toBe('uniq');
      resolveInFlight(page([row({ email: 'sneak@example.test' })]));
      vi.advanceTimersByTime(300);
    });
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); await Promise.resolve(); });
    expect(host.textContent).not.toContain('example.test');
    expect(adminNlSubscribers).toHaveBeenCalledTimes(2);

    await act(async () => ([...host.querySelectorAll('.fb')].find((b) => b.textContent?.startsWith('Active')) as HTMLButtonElement).click());
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); await Promise.resolve(); });
    expect(host.textContent).not.toContain('example.test');
    expect(adminNlSubscribers).toHaveBeenCalledTimes(2);

    await act(async () => root.render(<NlSubscribers onForbidden={onForbidden} quietNonce={1} quietPending={false} quietPass={1} />));
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); await Promise.resolve(); });
    expect(adminNlSubscribers.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ query: 'uniq' }));
    expect(host.textContent).toContain('reloaded@example.test');
    expect(host.textContent).not.toContain('sneak@example.test');
    expect((host.querySelector('input[type="search"]') as HTMLInputElement).value).toBe('uniq');
  });
});

describe('#280 inactive subscribers pane', () => {
  it('does not reload subscriber addresses into an inactive pane when the quiet gate passes', async () => {
    adminNlSubscribers.mockResolvedValue(page([row()]));
    const onForbidden = vi.fn();
    await act(async () => root.render(<NlSubscribers onForbidden={onForbidden} active />));
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); });
    expect(host.textContent).toContain('person@example.test');
    const calls = adminNlSubscribers.mock.calls.length;
    await act(async () => root.render(<NlSubscribers onForbidden={onForbidden} active={false} quietNonce={1} quietPending />));
    expect(host.textContent).not.toContain('person@example.test');
    await act(async () => root.render(<NlSubscribers onForbidden={onForbidden} active={false} quietNonce={1} quietPending={false} quietPass={1} />));
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); await Promise.resolve(); });
    expect(adminNlSubscribers).toHaveBeenCalledTimes(calls);
    expect(host.textContent).not.toContain('person@example.test');
    await act(async () => root.render(<NlSubscribers onForbidden={onForbidden} active quietNonce={1} quietPending={false} quietPass={1} />));
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); await Promise.resolve(); });
    expect(adminNlSubscribers.mock.calls.length).toBeGreaterThan(calls);
    expect(host.textContent).toContain('person@example.test');
  });
});

describe('ordering (AC-NA-56)', () => {
  it('filter change clears cursor and ignores stale load-more', async () => {
    let resolvePage!: (v: unknown) => void;
    const pending = new Promise((r) => { resolvePage = r; });
    adminNlSubscribers
      .mockResolvedValueOnce(page([row()], { next_cursor: 'cursor-1', counts: { ...emptyCounts, all: 2, active: 2 } }))
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(page([row({ email: 'active@example.test' })], { counts: { ...emptyCounts, all: 1, active: 1 } }));
    await mount();
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    const loadMore = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Load 25 more'));
    await act(async () => loadMore?.click());
    const activeChip = [...host.querySelectorAll('.fb')].find((b) => b.textContent?.startsWith('Active'))!;
    await act(async () => (activeChip as HTMLButtonElement).click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    resolvePage(page([row({ email: 'stale-page@example.test' })]));
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).not.toContain('stale-page@example.test');
    expect(host.textContent).toContain('active@example.test');
  });
});