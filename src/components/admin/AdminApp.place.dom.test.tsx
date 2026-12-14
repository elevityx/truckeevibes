// @vitest-environment happy-dom
// Real Console → NewsletterTab → NlSubscribers. The stub in AdminApp.dom.test cannot see a reset.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authCb = {
  fn: null as ((event: string, token: string | null) => void) | null,
};

const hoisted = vi.hoisted(() => ({
  adminWhoamiFor: vi.fn(),
  adminAccessToken: vi.fn(),
  adminSignOut: vi.fn(),
  adminUserId: vi.fn(),
  resolveScreen: vi.fn(),
  supabaseConfigured: vi.fn(() => true),
  adminNlSubscribers: vi.fn(),
  adminNlOverview: vi.fn(),
  adminNlRemove: vi.fn(),
  recoveryStart: Promise.resolve({ kind: 'none' as const }),
}));

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: unknown }) => <a href={href}>{children as never}</a>,
}));
vi.mock('./QueueTab', () => ({ default: () => <div data-testid="queue-stub" /> }));
vi.mock('./SourcesTab', () => ({ default: () => <div data-testid="sources-stub" /> }));
vi.mock('./JobsTab', () => ({ default: () => <div data-testid="jobs-stub" /> }));
vi.mock('@/config/public-env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/public-env')>();
  return { ...actual, supabaseConfigured: hoisted.supabaseConfigured };
});
vi.mock('@/lib/data/adminRecovery', () => ({
  startAdminRecovery: () => hoisted.recoveryStart,
  cancelAdminRecovery: vi.fn(),
  finishAdminRecovery: vi.fn(),
  verifyAdminRecoveryFactor: vi.fn(),
}));
vi.mock('@/lib/data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/data')>();
  return {
    ...actual,
    adminWhoamiFor: hoisted.adminWhoamiFor,
    adminAccessToken: hoisted.adminAccessToken,
    adminSignOut: hoisted.adminSignOut,
    adminAal: vi.fn().mockResolvedValue({ current: 'aal2', next: null }),
    adminHasUserSession: vi.fn().mockResolvedValue(true),
    adminVerifiedTotp: vi.fn(),
    adminUserId: hoisted.adminUserId,
    adminNlSubscribers: hoisted.adminNlSubscribers,
    adminNlOverview: hoisted.adminNlOverview,
    adminNlRemove: hoisted.adminNlRemove,
    onAdminAuthChange: (cb: (event: string, token: string | null) => void) => {
      authCb.fn = cb;
      return vi.fn();
    },
  };
});
vi.mock('./gate', async () => {
  const actual = await vi.importActual<typeof import('./gate')>('./gate');
  return { ...actual, resolveScreen: (...args: unknown[]) => hoisted.resolveScreen(...args) };
});
vi.mock('@/components/ui/Turnstile', () => ({ default: () => null }));

import AdminApp from './AdminApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
let releaseQuiet: ((v: boolean) => void) | undefined;
let holdQuiet = false;

function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(payload)}.sig`;
}

const AMR = [{ method: 'totp', timestamp: 1 }, { method: 'password', timestamp: 0 }];
const TOKEN_A = jwt({ session_id: 'sid-a', sub: 'sub-a', aal: 'aal2', is_anonymous: false, amr: AMR });
const TOKEN_OTHER_SID = jwt({ session_id: 'sid-other', sub: 'sub-a', aal: 'aal2', is_anonymous: false, amr: AMR });
const consoleResolved = { screen: 'console' as const, factorId: '', userId: 'u1' };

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

function subscriberPage(email: string) {
  return {
    asOf: '2031-06-15T19:00:00Z',
    rows: [{
      publicId: '11111111-1111-4111-8111-111111111111',
      email,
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
    }],
    nextCursor: null,
    counts: { all: 1, active: 1, paused: 0, pending: 0, unsubscribed: 0, suppressed: 0 },
  };
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.useFakeTimers();
  authCb.fn = null;
  releaseQuiet = undefined;
  holdQuiet = false;
  hoisted.adminAccessToken.mockReset().mockResolvedValue(TOKEN_A);
  hoisted.adminWhoamiFor.mockReset().mockImplementation(() => {
    if (!holdQuiet) return Promise.resolve(true);
    return new Promise<boolean>((r) => { releaseQuiet = r; });
  });
  hoisted.adminSignOut.mockReset().mockResolvedValue(undefined);
  hoisted.adminUserId.mockReset().mockResolvedValue('u1');
  hoisted.resolveScreen.mockReset().mockImplementation(async (deps: { whoami(): Promise<boolean> }) => {
    await deps.whoami();
    return consoleResolved;
  });
  hoisted.supabaseConfigured.mockReturnValue(true);
  hoisted.recoveryStart = Promise.resolve({ kind: 'none' });
  hoisted.adminNlOverview.mockReset().mockResolvedValue(overviewPayload);
  hoisted.adminNlRemove.mockReset();
  hoisted.adminNlSubscribers.mockReset().mockResolvedValue(subscriberPage('person@example.test'));
  history.replaceState(null, '', '/admin/');
});

afterEach(async () => {
  vi.useRealTimers();
  try { await act(async () => root.unmount()); } catch { /* already unmounted */ }
  host.remove();
});

function inputSearch(value: string) {
  const input = host.querySelector('input[type="search"]') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

async function mountConsole() {
  await act(async () => root.render(<AdminApp />));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  await act(async () => { vi.advanceTimersByTime(0); await Promise.resolve(); });
}

async function openSubscribers() {
  await act(async () => { (host.querySelector('#tab-newsletter') as HTMLButtonElement).click(); });
  await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); });
  const subs = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Subscribers') as HTMLButtonElement;
  await act(async () => subs.click());
  const show = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show list') as HTMLButtonElement;
  await act(async () => show.click());
  await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); });
}

function place() {
  const tab = host.querySelector('#tab-newsletter')?.getAttribute('aria-selected');
  const section = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Subscribers')?.getAttribute('aria-pressed');
  const search = (host.querySelector('input[type="search"]') as HTMLInputElement | null)?.value;
  return { tab, section, search };
}

describe('real quiet-gate chain', () => {
  it('keeps the Newsletter tab, Subscribers section, and search through a same-user quiet gate', async () => {
    await mountConsole();
    await openSubscribers();
    expect(host.textContent).toContain('person@example.test');
    await act(async () => { inputSearch('uniq'); });
    holdQuiet = true;
    hoisted.adminAccessToken.mockResolvedValue(TOKEN_OTHER_SID);
    const callsAtGate = hoisted.adminNlSubscribers.mock.calls.length;
    await act(async () => { authCb.fn?.('SIGNED_IN', TOKEN_OTHER_SID); });
    expect(place()).toEqual({ tab: 'true', section: 'true', search: 'uniq' });
    expect(host.textContent).not.toContain('person@example.test');
    await act(async () => { vi.advanceTimersByTime(300); await Promise.resolve(); });
    expect(hoisted.adminNlSubscribers).toHaveBeenCalledTimes(callsAtGate);
    expect(host.textContent).not.toContain('person@example.test');
    expect(place()).toEqual({ tab: 'true', section: 'true', search: 'uniq' });
    releaseQuiet?.(true);
    await act(async () => { vi.advanceTimersByTime(0); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(0); await Promise.resolve(); await Promise.resolve(); });
    expect(place()).toEqual({ tab: 'true', section: 'true', search: 'uniq' });
    expect(hoisted.adminNlSubscribers.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ query: 'uniq' }));
    expect(host.textContent).toContain('person@example.test');
  });

  it('does not reload addresses into a hidden Subscribers pane when the quiet gate passes', async () => {
    await mountConsole();
    await openSubscribers();
    expect(host.textContent).toContain('person@example.test');
    await act(async () => { inputSearch('uniq'); vi.advanceTimersByTime(300); });
    await act(async () => { vi.runOnlyPendingTimers(); await Promise.resolve(); });
    await act(async () => { (host.querySelector('#tab-queue') as HTMLButtonElement).click(); });
    expect(host.querySelector('#pane-newsletter')?.hasAttribute('hidden')).toBe(true);
    const calls = hoisted.adminNlSubscribers.mock.calls.length;
    holdQuiet = true;
    hoisted.adminAccessToken.mockResolvedValue(TOKEN_OTHER_SID);
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_OTHER_SID); });
    await act(async () => { vi.advanceTimersByTime(0); await Promise.resolve(); });
    expect(host.textContent).not.toContain('person@example.test');
    expect((host.querySelector('input[type="search"]') as HTMLInputElement).value).toBe('uniq');
    expect(releaseQuiet).toBeTypeOf('function');
    releaseQuiet!(true);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(0); await Promise.resolve(); await Promise.resolve(); });
    expect(hoisted.adminNlSubscribers).toHaveBeenCalledTimes(calls);
    expect(host.textContent).not.toContain('person@example.test');
    await act(async () => { (host.querySelector('#tab-newsletter') as HTMLButtonElement).click(); });
    await act(async () => { vi.advanceTimersByTime(0); await Promise.resolve(); await Promise.resolve(); });
    expect(place()).toEqual({ tab: 'true', section: 'true', search: 'uniq' });
    expect(host.textContent).toContain('person@example.test');
  });
});
