// @vitest-environment happy-dom
// AC-NA-49: auth re-gate while console shown; recovery screen ignored.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authCb = { fn: null as ((event: string, token: string | null) => void) | null, unsub: vi.fn() };

const hoisted = vi.hoisted(() => ({
  adminWhoamiFor: vi.fn(),
  adminAccessToken: vi.fn(),
  adminTokenClaims: vi.fn(),
  adminWhoami: vi.fn(),
  adminSignOut: vi.fn(),
  resolveScreen: vi.fn(),
  supabaseConfigured: vi.fn(() => true),
  recoveryStart: Promise.resolve({ kind: 'none' as const }),
}));

vi.mock('@/config/public-env', () => ({ supabaseConfigured: hoisted.supabaseConfigured }));
vi.mock('@/lib/data/adminRecovery', () => ({
  startAdminRecovery: () => hoisted.recoveryStart,
  cancelAdminRecovery: vi.fn(),
}));
vi.mock('@/lib/data', async () => {
  const err = await vi.importActual<typeof import('@/lib/data/errors')>('@/lib/data/errors');
  return {
    ...err,
    adminWhoami: hoisted.adminWhoami,
    adminWhoamiFor: hoisted.adminWhoamiFor,
    adminAccessToken: hoisted.adminAccessToken,
    adminTokenClaims: hoisted.adminTokenClaims,
    adminSignOut: hoisted.adminSignOut,
    adminAal: vi.fn().mockResolvedValue({ current: 'aal2', next: null }),
    adminHasUserSession: vi.fn().mockResolvedValue(true),
    adminVerifiedTotp: vi.fn(),
    adminUserId: vi.fn(),
    adminSignIn: vi.fn(),
    adminRequestPasswordReset: vi.fn(),
    adminSignUp: vi.fn(),
  };
});
vi.mock('./gate', async () => {
  const actual = await vi.importActual<typeof import('./gate')>('./gate');
  return { ...actual, resolveScreen: (...args: unknown[]) => hoisted.resolveScreen(...args) };
});
vi.mock('@/lib/data/admin', async () => {
  const actual = await vi.importActual<typeof import('@/lib/data/admin')>('@/lib/data/admin');
  return {
    ...actual,
    onAdminAuthChange: (cb: (event: string, token: string | null) => void) => {
      authCb.fn = cb;
      return authCb.unsub;
    },
    adminWhoamiFor: hoisted.adminWhoamiFor,
    adminAccessToken: hoisted.adminAccessToken,
    adminTokenClaims: hoisted.adminTokenClaims,
  };
});
vi.mock('./Console', () => ({
  default: ({ onForbidden }: { onForbidden(): void }) => (
    <table><tbody><tr><td><input data-testid="console-input" defaultValue="keep" /></td></tr></tbody></table>
  ),
}));

import AdminApp from './AdminApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;

const QUAL_CLAIMS = { sid: 'sid-a', sub: 'sub-a' };
const TOKEN_A = 'token-a';

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.useFakeTimers();
  authCb.fn = null;
  authCb.unsub.mockClear();
  hoisted.adminAccessToken.mockReset().mockResolvedValue(TOKEN_A);
  hoisted.adminTokenClaims.mockReset().mockImplementation((t: string | null) => (t === TOKEN_A ? QUAL_CLAIMS : null));
  hoisted.adminWhoamiFor.mockReset().mockResolvedValue(true);
  hoisted.adminWhoami.mockResolvedValue(true);
  hoisted.adminSignOut.mockResolvedValue(undefined);
  hoisted.resolveScreen.mockReset().mockResolvedValue({ screen: 'console', factorId: '', userId: null });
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
}

describe('AdminApp auth re-gate', () => {
  it('SIGNED_OUT clears console in the same act while gate pending', async () => {
    let resolveWho!: (v: boolean) => void;
    hoisted.adminWhoamiFor.mockReturnValue(new Promise((r) => { resolveWho = r; }));
    const p = mountAndSettle();
    expect(host.querySelector('[data-testid="console-input"]')).toBeTruthy();
    await act(async () => { authCb.fn?.('SIGNED_OUT', null); });
    expect(host.textContent).toContain('Loading…');
    expect(host.querySelector('[data-testid="console-input"]')).toBeNull();
    resolveWho(true);
    await p;
  });

  it('qualifying TOKEN_REFRESHED keeps console mounted', async () => {
    await mountAndSettle();
    expect(host.querySelector('[data-testid="console-input"]')).toBeTruthy();
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_A); vi.runOnlyPendingTimers(); });
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector('[data-testid="console-input"]')).toBeTruthy();
    expect(hoisted.adminWhoamiFor).toHaveBeenCalled();
  });

  it('TOKEN_REFRESHED with different sid clears console', async () => {
    await mountAndSettle();
    hoisted.adminTokenClaims.mockReturnValue({ sid: 'other', sub: 'sub-a' });
    await act(async () => { authCb.fn?.('TOKEN_REFRESHED', TOKEN_A); });
    expect(host.textContent).toContain('Loading…');
    expect(host.querySelector('[data-testid="console-input"]')).toBeNull();
  });

  it('INITIAL_SESSION is ignored', async () => {
    await mountAndSettle();
    const calls = hoisted.adminWhoamiFor.mock.calls.length;
    await act(async () => { authCb.fn?.('INITIAL_SESSION', TOKEN_A); });
    expect(hoisted.adminWhoamiFor.mock.calls.length).toBe(calls);
  });

  it('recovery screen ignores USER_UPDATED', async () => {
    hoisted.recoveryStart = Promise.resolve({
      kind: 'ready', email: 'u@example.test', factorId: null, accessToken: null, refreshToken: null,
    });
    await act(async () => root.render(<AdminApp />));
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('New password');
    await act(async () => { authCb.fn?.('USER_UPDATED', TOKEN_A); });
    expect(host.textContent).toContain('New password');
  });

  it('unconfigured build does not subscribe', async () => {
    hoisted.supabaseConfigured.mockReturnValue(false);
    await mountAndSettle();
    expect(authCb.fn).toBeNull();
    expect(host.textContent).toContain('not connected');
  });
});