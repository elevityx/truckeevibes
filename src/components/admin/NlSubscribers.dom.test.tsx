// @vitest-environment happy-dom
// AC-NA-43, 44, 48, 50, 55, 56: subscribers privacy, debounce, remove, ordering.
import { act } from 'react';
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
      .mockReturnValueOnce(slow)
      .mockResolvedValueOnce(page([row({ email: 'new@example.test' })], { counts: { ...emptyCounts, all: 1, active: 1 } }));
    await mount();
    const show = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!;
    await act(async () => show.click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    adminNlSubscribers.mockClear();
    inputSearch('gma');
    await act(async () => { vi.advanceTimersByTime(300); });
    inputSearch('gmail');
    await act(async () => { vi.advanceTimersByTime(300); });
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
  it('does not update after unmount', async () => {
    let resolve!: (v: unknown) => void;
    adminNlSubscribers.mockReturnValue(new Promise((r) => { resolve = r; }));
    await mount();
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list')!.click());
    await act(async () => root.unmount());
    resolve(page([row()]));
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent ?? '').not.toContain('person@example.test');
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

  it('a failed Remove keeps the row and a filter change reloads the new key', async () => {
    adminNlSubscribers.mockResolvedValue(page([row()], { next_cursor: 'c-1', counts: { ...emptyCounts, all: 2, active: 2 } }));
    adminNlRemove.mockRejectedValueOnce(new DataError('unknown'));
    await showPeople();
    await act(async () => (host.querySelector('button[aria-label^="Remove"]') as HTMLButtonElement).click());
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('person@example.test');
    expect(host.textContent).toContain("Couldn't remove (unknown).");
    expect(host.querySelector('.nl-more')).toBeTruthy();

    adminNlRemove.mockReturnValue(new Promise(() => {}));
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Retry') as HTMLButtonElement).click());
    const before = adminNlSubscribers.mock.calls.length;
    await act(async () => ([...host.querySelectorAll('.fb')].find((b) => b.textContent?.startsWith('Active')) as HTMLButtonElement).click());
    await act(async () => { vi.runOnlyPendingTimers(); });
    const during = adminNlSubscribers.mock.calls.slice(before);
    expect(during.length).toBeGreaterThan(0);
    expect(during.every((c) => c[0].status === 'active')).toBe(true);
  });

  it('after Remove commits, a queued Load more does not request another page', async () => {
    adminNlSubscribers
      .mockResolvedValueOnce(page([row()], { next_cursor: 'c-1', counts: { ...emptyCounts, all: 2, active: 2 } }))
      .mockResolvedValue(page([], { counts: emptyCounts }));
    let resolveRemove!: (v: unknown) => void;
    adminNlRemove.mockReturnValue(new Promise((r) => { resolveRemove = r; }));
    await showPeople();
    await act(async () => (host.querySelector('button[aria-label^="Remove"]') as HTMLButtonElement).click());
    await act(async () => ([...host.querySelectorAll('.confirm button')].find((b) => b.textContent === 'Remove') as HTMLButtonElement).click());
    expect(host.querySelector('.nl-more')).toBeTruthy();
    resolveRemove({ ok: true });
    await act(async () => { await Promise.resolve(); });
    const more = host.querySelector('.nl-more') as HTMLButtonElement | null;
    const before = adminNlSubscribers.mock.calls.length;
    if (more) await act(async () => more.click());
    const paging = adminNlSubscribers.mock.calls.slice(before).filter((c) => c[0].cursor);
    expect(paging).toHaveLength(0);
    expect(host.querySelector('table')?.textContent ?? '').not.toContain('person@example.test');
    expect(host.querySelector('.nl-scard')).toBeNull();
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