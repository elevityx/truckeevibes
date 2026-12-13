// @vitest-environment happy-dom
// AC-NA-49: auth re-gate matrix; Amendment 1 recovery screen ignored.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authCb = { fn: null as ((event: string, token: string | null) => void) | null, unsub: vi.fn() };

const hoisted = vi.hoisted(() => ({
  adminWhoamiFor: vi.fn(),
  adminAccessToken: vi.fn(),
  adminWhoami: vi.fn(),
  adminSignOut: vi.fn(),
  resolveScreen: vi.fn(),
  supabaseConfigured: vi.fn(() => true),
  recoveryStart: Promise.resolve({ kind: 'none' as const }) as Promise<RecoveryStart>,
}));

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
    adminWhoami: hoisted.adminWhoami,
    adminWhoamiFor: hoisted.adminWhoamiFor,
    adminAccessToken: hoisted.adminAccessToken,
    adminSignOut: hoisted.adminSignOut,
    adminAal: vi.fn().mockResolvedValue({ current: 'aal2', next: null }),
    adminHasUserSession: vi.fn().mockResolvedValue(true),
    adminVerifiedTotp: vi.fn(),
    adminUserId: vi.fn(),
    onAdminAuthChange: (cb: (event: string, token: string | null) => void) => {
      authCb.fn = cb;
      return authCb.unsub;
    },
    finishAdminRecovery: vi.fn(),
    adminChangePassword: vi.fn(),
  };
});
vi.mock('./gate', async () => {
  const actual = await vi.importActual<typeof import('./gate')>('./gate');
  return {
    ...actual,
    resolveScreen: (...args: unknown[]) => hoisted.resolveScreen(...args),
  };
});
vi.mock('@/components/ui/Turnstile', () => ({ default: () => null }));
vi.mock('./Console', () => ({
  default: ({ onForbidden, onSignOut }: { onForbidden(): void; onSignOut(): void }) => (
    <div data-testid="console-stub">
      <input data-testid="console-input" defaultValue="keep" />
      <button type="button" data-testid="forbidden" onClick={() => onForbidden()}>forbidden</button>
      <button type="button" data-testid="sign-out" onClick={() => onSignOut()}>sign out</button>
    </div>
  ),
}));

import type { RecoveryStart } from '@/lib/data/adminRecovery';
import AdminApp from './AdminApp';
import { CONFIRMED_NOTICE } from './gate';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;

function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(payload)}.sig`;
}

const AMR = [{ method: 'totp', timestamp: 1 }, { method: 'password', timestamp: 0 }];
const TOKEN_A = jwt({ session_id: 'sid-a', sub: 'sub-a', aal: 'aal2', is_anonymous: false, amr: AMR });
const TOKEN_OTHER_SID = jwt({ session_id: 'sid-other', sub: 'sub-a', aal: 'aal2', is_anonymous: false, amr: AMR });
const TOKEN_AAL1 = jwt({ session_id: 'sid-a', sub: 'sub-a', aal: 'aal1', is_anonymous: false, amr: [{ method: 'password', timestamp: 0 }] });
const TOKEN_NO_TOTP = jwt({ session_id: 'sid-a', sub: 'sub-a', aal: 'aal2', is_anonymous: false, amr: [{ method: 'password', timestamp: 0 }] });
const TOKEN_ANON = jwt({ session_id: 'sid-a', sub: 'sub-a', aal: 'aal2', is_anonymous: true, amr: AMR });

const consoleResolved = { screen: 'console' as const, factorId: '', userId: 'u1' };
const notAdminResolved = { screen: 'not_admin' as const, factorId: '', userId: 'u1' };

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.useFakeTimers();
  authCb.fn = null;
  authCb.unsub.mockClear();
  hoisted.adminAccessToken.mockReset().mockResolvedValue(TOKEN_A);
  hoisted.adminWhoamiFor.mockReset().mockResolvedValue(true);
  hoisted.adminWhoami.mockResolvedValue(true);
  hoisted.adminSignOut.mockReset().mockImplementation(() => new Promise((r) => setTimeout(r, 1000)));
  hoisted.resolveScreen.mockReset().mockImplementation(async (deps: { whoami(): Promise<boolean> }) => {
    await deps.whoami();
    return consoleResolved;
  });
  hoisted.supabaseConfigured.mockReturnValue(true);
  hoisted.recoveryStart = Promise.resolve({ kind: 'none' });
  history.replaceState(null, '', '/admin/');
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
});

async function mountAndSettle() {
  await act(async () => root.render(<AdminApp />));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  await act(async () => { vi.advanceTimersByTime(0); await Promise.resolve(); });
}

/** Flush deferred gate runs without firing the 5 s quiet-check timer. */
async function flushDeferredGate() {
  await act(async () => { vi.advanceTimersByTime(0); await Promise.resolve(); });
}

function expectConsoleGoneSameAct() {
  expect(host.textContent).toContain('Loading…');
  expect(host.querySelector('[data-testid="console-stub"]')).toBeNull();
}

describe('AC-NA-49 auth re-gate', () => {
  it('(a) SIGNED_OUT clears console in the same act while the new gate whoami is still pending', async () => {
    let resolveGate: ((v: typeof consoleResolved) => void) | undefined;
    hoisted.resolveScreen.mockImplementation(() => new Promise((r) => { resolveGate = r; }));
    await act(async () => root.render(<AdminApp />));
    await act(async () => { await Promise.resolve(); });
    resolveGate!(consoleResolved);
    await act(async () => { await Promise.resolve(); vi.advanceTimersByTime(0); await Promise.resolve(); });
    expect(host.querySelector('[data-testid="console-stub"]')).toBeTruthy();
    hoisted.resolveScreen.mockImplementation(() => new Promise(() => {}));
    await act(async () => { authCb.fn?.('SIGNED_OUT', null); });
    expectConsoleGoneSameAct();
    await act(async () => { await Promise.resolve(); });
  });

  it('(b) SIGNED_IN clears console in the same act', async () => {
    await mountAndSettle();
    await act(async () => { authCb.fn?.('SIGNED_IN', TOKEN_A); });
    expectConsoleGoneSameAct();
  });

  it('(c) qualifying TOKEN_REFRESHED keeps console and typed state; background not_admin clears', async () => {
    let releaseQuiet: (() => void) | undefined;
    hoisted.resolveScreen.mockImplementation(async (deps: { whoami(): Promise<boolean> }) => {
      await deps.whoami();
      if (hoisted.resolveScreen.mock.calls.length > 1) {
        await new Promise<void>((r) => { releaseQuiet = r; });
        return notAdminResolved;
      }
      return consoleResolved;
    });
    await mountAndSettle();
    const input = host.querySelector('[data-testid="console-input"]') as HTMLInputElement;
    await act(async () => { input.value = 'queue-draft'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_A); });
    await flushDeferredGate();
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector('[data-testid="console-stub"]')).toBeTruthy();
    expect((host.querySelector('[data-testid="console-input"]') as HTMLInputElement).value).toBe('queue-draft');
    expect(hoisted.adminWhoamiFor.mock.calls.length).toBeGreaterThan(1);
    releaseQuiet!();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.textContent).toContain("isn't an admin yet");
    expect(host.querySelector('[data-testid="console-stub"]')).toBeNull();
  });

  it('(c2) TOKEN_REFRESHED with different sid clears in the same act', async () => {
    await mountAndSettle();
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_OTHER_SID); });
    expectConsoleGoneSameAct();
  });

  it('(c2) TOKEN_REFRESHED with undecodable token clears in the same act', async () => {
    await mountAndSettle();
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', 'not-a-jwt'); });
    expectConsoleGoneSameAct();
  });

  it('(c2) TOKEN_REFRESHED with aal1 same ids clears in the same act', async () => {
    await mountAndSettle();
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_AAL1); });
    expectConsoleGoneSameAct();
  });

  it('(c2) TOKEN_REFRESHED missing totp or anonymous clears in the same act', async () => {
    await mountAndSettle();
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_NO_TOTP); });
    expectConsoleGoneSameAct();
    hoisted.resolveScreen.mockResolvedValue(consoleResolved);
    await mountAndSettle();
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_ANON); });
    expectConsoleGoneSameAct();
  });

  it('(d) USER_UPDATED clears console in the same act', async () => {
    await mountAndSettle();
    await act(async () => { authCb.fn?.('USER_UPDATED', TOKEN_A); });
    expectConsoleGoneSameAct();
  });

  it('(d) MFA_CHALLENGE_VERIFIED clears console in the same act', async () => {
    await mountAndSettle();
    await act(async () => { authCb.fn?.('MFA_CHALLENGE_VERIFIED', TOKEN_A); });
    expectConsoleGoneSameAct();
  });

  it('(e) auth event while the first gate is pending drops that answer and re-gates', async () => {
    let firstGate: ((v: typeof consoleResolved) => void) | undefined;
    hoisted.resolveScreen.mockImplementation(() => new Promise((r) => { firstGate = r; }));
    await act(async () => root.render(<AdminApp />));
    await act(async () => { await Promise.resolve(); });
    await act(async () => { authCb.fn?.('SIGNED_IN', TOKEN_A); });
    expectConsoleGoneSameAct();
    firstGate!(consoleResolved);
    hoisted.resolveScreen.mockImplementation(async (deps: { whoami(): Promise<boolean> }) => {
      await deps.whoami();
      return consoleResolved;
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); vi.advanceTimersByTime(0); });
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector('[data-testid="console-stub"]')).toBeTruthy();
  });

  it('(f) an older gate answer cannot replace a newer screen', async () => {
    await mountAndSettle();
    const pending: Array<(v: typeof consoleResolved | typeof notAdminResolved) => void> = [];
    hoisted.resolveScreen.mockImplementation(() => new Promise((r) => { pending.push(r); }));
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_A); });
    await flushDeferredGate();
    await act(async () => { authCb.fn?.('SIGNED_OUT', null); });
    await flushDeferredGate();
    expect(pending.length).toBeGreaterThanOrEqual(2);
    pending[1]!(consoleResolved);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.querySelector('[data-testid="console-stub"]')).toBeTruthy();
    pending[0]!(notAdminResolved);
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector('[data-testid="console-stub"]')).toBeTruthy();
    expect(host.textContent).not.toContain("isn't an admin yet");
  });

  it('(g) sign out unmounts the console before adminSignOut resolves', async () => {
    await mountAndSettle();
    await act(async () => { (host.querySelector('[data-testid="sign-out"]') as HTMLButtonElement).click(); });
    expectConsoleGoneSameAct();
    expect(hoisted.adminSignOut).toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(2000); await Promise.resolve(); });
  });

  it('(h) Console onForbidden clears in the same tick and re-gates on the next', async () => {
    await mountAndSettle();
    await act(async () => { (host.querySelector('[data-testid="forbidden"]') as HTMLButtonElement).click(); });
    expectConsoleGoneSameAct();
    hoisted.resolveScreen.mockResolvedValue(consoleResolved);
    await act(async () => { vi.advanceTimersByTime(0); await Promise.resolve(); });
    expect(host.querySelector('[data-testid="console-stub"]')).toBeTruthy();
  });

  it('(i) INITIAL_SESSION is ignored on console', async () => {
    await mountAndSettle();
    const n = hoisted.adminWhoamiFor.mock.calls.length;
    await act(async () => { authCb.fn?.('INITIAL_SESSION', TOKEN_A); });
    expect(hoisted.adminWhoamiFor.mock.calls.length).toBe(n);
    expect(host.querySelector('[data-testid="console-stub"]')).toBeTruthy();
  });

  it('(j) events on the login screen with no pending gate are ignored', async () => {
    hoisted.resolveScreen.mockImplementation(async () => ({ screen: 'login', factorId: '', userId: null }));
    await mountAndSettle();
    expect(host.textContent).not.toContain('Loading…');
    const n = hoisted.adminWhoamiFor.mock.calls.length;
    await act(async () => { authCb.fn?.('SIGNED_OUT', null); });
    expect(hoisted.adminWhoamiFor.mock.calls.length).toBe(n);
  });

  it('(k) unconfigured build does not subscribe and shows not connected', async () => {
    hoisted.supabaseConfigured.mockReturnValue(false);
    await mountAndSettle();
    expect(authCb.fn).toBeNull();
    expect(host.textContent).toContain('not connected');
  });

  it('(l) downgraded refresh clears console while a quiet gate whoami is still pending', async () => {
    await mountAndSettle();
    let resolveQ: ((v: typeof consoleResolved) => void) | undefined;
    hoisted.resolveScreen.mockImplementation(() => new Promise((r) => { resolveQ = r; }));
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_A); });
    await flushDeferredGate();
    expect(host.querySelector('[data-testid="console-stub"]')).toBeTruthy();
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_NO_TOTP); });
    expectConsoleGoneSameAct();
    resolveQ?.(consoleResolved);
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector('[data-testid="console-stub"]')).toBeNull();
  });

  it('(m) whoami is bound to the event bearer: storage swap before apply drops stale console', async () => {
    const TOKEN_B = jwt({ session_id: 'sid-b', sub: 'sub-b', aal: 'aal2', is_anonymous: false, amr: AMR });
    await mountAndSettle();
    let resolveW: ((v: typeof consoleResolved) => void) | undefined;
    hoisted.resolveScreen.mockImplementationOnce(() => new Promise((r) => { resolveW = r; }));
    hoisted.adminAccessToken.mockResolvedValueOnce(TOKEN_A).mockResolvedValue(TOKEN_B);
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_A); });
    await flushDeferredGate();
    resolveW?.(consoleResolved);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.querySelector('[data-testid="console-stub"]')).toBeNull();
    expect(host.textContent).toContain('Loading…');
  });

  it('(n) quiet check expires at five seconds and late whoami cannot restore console', async () => {
    await mountAndSettle();
    let resolveW: ((v: typeof consoleResolved) => void) | undefined;
    hoisted.resolveScreen.mockImplementation(() => new Promise((r) => { resolveW = r; }));
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_A); });
    await flushDeferredGate();
    expect(host.querySelector('[data-testid="console-stub"]')).toBeTruthy();
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_A); });
    await flushDeferredGate();
    await act(async () => { vi.advanceTimersByTime(5001); await Promise.resolve(); await Promise.resolve(); });
    expectConsoleGoneSameAct();
    resolveW?.(consoleResolved);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.querySelector('[data-testid="console-stub"]')).toBeNull();
  });

  it('(o) ?confirmed=1: one sign-out, clean URL, login notice, SIGNED_OUT during sign-out ignored for whoami', async () => {
    history.replaceState(null, '', '/admin/?confirmed=1');
    let resolveOut: () => void;
    const signOutPromise = new Promise<void>((r) => { resolveOut = r; });
    hoisted.adminSignOut.mockImplementation(() => {
      queueMicrotask(() => authCb.fn?.('SIGNED_OUT', null));
      return signOutPromise;
    });
    await act(async () => root.render(<AdminApp />));
    await act(async () => { await Promise.resolve(); });
    expect(window.location.pathname).toBe('/admin/');
    expect(window.location.search).toBe('');
    const whoamiDuring = hoisted.adminWhoamiFor.mock.calls.length;
    resolveOut!();
    await act(async () => { vi.runAllTimers(); await Promise.resolve(); await Promise.resolve(); });
    expect(hoisted.adminSignOut).toHaveBeenCalledTimes(1);
    expect(hoisted.adminWhoamiFor.mock.calls.length).toBe(whoamiDuring);
    expect(host.textContent).toContain(CONFIRMED_NOTICE);
  });
});

describe('AC-NA-49 Amendment 1 recovery screen', () => {
  it('USER_UPDATED on recovery screen changes nothing', async () => {
    hoisted.recoveryStart = Promise.resolve({
      kind: 'ready', email: 'u@example.test', factorId: null, accessToken: null, refreshToken: null,
    });
    await act(async () => root.render(<AdminApp />));
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('New password');
    await act(async () => { authCb.fn?.('USER_UPDATED', TOKEN_A); });
    expect(host.textContent).toContain('New password');
  });

  it('PASSWORD_RECOVERY on recovery_error screen changes nothing', async () => {
    hoisted.recoveryStart = Promise.resolve({ kind: 'invalid', message: 'bad link' });
    await act(async () => root.render(<AdminApp />));
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('Reset link unavailable');
    await act(async () => { authCb.fn?.('PASSWORD_RECOVERY', TOKEN_A); });
    expect(host.textContent).toContain('Reset link unavailable');
  });
});