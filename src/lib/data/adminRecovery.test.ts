import { beforeEach, describe, expect, it, vi } from 'vitest';

const { auth, ordinaryAuth, createClient, getSupabase } = vi.hoisted(() => {
const auth = {
  setSession: vi.fn(),
  mfa: { listFactors: vi.fn(), challengeAndVerify: vi.fn() },
  updateUser: vi.fn(),
  signOut: vi.fn(),
};
const ordinaryAuth = { getSession: vi.fn(), signOut: vi.fn() };
const createClient = vi.fn(() => ({ auth }));
const getSupabase = vi.fn(() => ({ auth: ordinaryAuth }));
return { auth, ordinaryAuth, createClient, getSupabase };
});
vi.mock('@supabase/supabase-js', () => ({ createClient }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase }));
vi.mock('@/config/public-env', () => ({ publicEnv: { supabaseUrl: 'https://example.supabase.co', supabaseKey: 'public-key' } }));

import { cancelAdminRecovery, finishAdminRecovery, startAdminRecovery, verifyAdminRecoveryFactor } from './adminRecovery';

const url = (search: string, hash: string) => ({ pathname: '/admin/', search, hash });
const replace = vi.fn();
const valid = '#access_token=access&refresh_token=refresh&type=recovery';

beforeEach(async () => {
  await cancelAdminRecovery();
  vi.clearAllMocks();
  auth.setSession.mockResolvedValue({ data: { user: { id: 'recovered-user', email: 'intended@example.test', is_anonymous: false } }, error: null });
  auth.mfa.listFactors.mockResolvedValue({ data: { totp: [] }, error: null });
  auth.mfa.challengeAndVerify.mockResolvedValue({ error: null });
  auth.updateUser.mockResolvedValue({ error: null });
  auth.signOut.mockResolvedValue({ error: null });
  ordinaryAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
  ordinaryAuth.signOut.mockResolvedValue({ error: null });
});

describe('isolated back-office recovery', () => {
  it('accepts only marked recovery callbacks, strips credentials before calling auth and never broadcasts or persists', async () => {
    auth.setSession.mockImplementation(() => {
      expect(replace).toHaveBeenCalledWith('/admin/?recovery=1');
      return { data: { user: { id: 'recovered-user', email: 'intended@example.test' } }, error: null };
    });
    expect(await startAdminRecovery(url('?recovery=1', valid), replace)).toEqual({ kind: 'ready', email: 'intended@example.test', factorId: null });
    expect(createClient).toHaveBeenCalledWith('https://example.supabase.co', 'public-key', { auth: {
      storageKey: 'tv-admin-recovery-only', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false,
    } });
    expect(auth.setSession).toHaveBeenCalledWith({ access_token: 'access', refresh_token: 'refresh' });
  });

  it('does not sign in from an unmarked fragment, and removes leaked callback fragments', async () => {
    expect(await startAdminRecovery(url('', valid), replace)).toEqual({ kind: 'none' });
    expect(replace).toHaveBeenCalledWith('/admin/');
    expect(createClient).not.toHaveBeenCalled();
    expect(auth.setSession).not.toHaveBeenCalled();
  });

  it('preserves the confirmation marker while stripping an unrelated auth fragment', async () => {
    expect(await startAdminRecovery(url('?confirmed=1', valid), replace)).toEqual({ kind: 'none' });
    expect(replace).toHaveBeenCalledWith('/admin/?confirmed=1');
  });

  it('handles expired and malformed links without borrowing an ordinary session', async () => {
    expect((await startAdminRecovery(url('?recovery=1', '#error=access_denied&error_code=otp_expired'), replace)).kind).toBe('invalid');
    expect((await startAdminRecovery(url('?recovery=1', '#type=recovery'), replace)).kind).toBe('invalid');
    expect(auth.setSession).not.toHaveBeenCalled();
    auth.setSession.mockResolvedValue({ data: { user: null }, error: new Error('invalid') });
    expect((await startAdminRecovery(url('?recovery=1', valid), replace)).kind).toBe('invalid');
  });

  it('requires a verified factor when one exists and changes only the recovery session password', async () => {
    auth.mfa.listFactors.mockResolvedValue({ data: { totp: [{ id: 'factor-a', status: 'verified' }] }, error: null });
    expect(await startAdminRecovery(url('?recovery=1', valid), replace)).toEqual({ kind: 'ready', email: 'intended@example.test', factorId: 'factor-a' });
    await verifyAdminRecoveryFactor('factor-a', '123456');
    await finishAdminRecovery('long-new-password');
    expect(auth.mfa.challengeAndVerify).toHaveBeenCalledWith({ factorId: 'factor-a', code: '123456' });
    expect(auth.updateUser).toHaveBeenCalledWith({ password: 'long-new-password' });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('refuses a verified factor that this screen cannot challenge', async () => {
    auth.mfa.listFactors.mockResolvedValue({ data: { totp: [], all: [{ id: 'f2', factor_type: 'webauthn', status: 'verified' }] }, error: null });
    const result = await startAdminRecovery(url('?recovery=1', valid), replace);
    expect(result).toEqual({ kind: 'invalid', message: expect.stringContaining('cannot verify') });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it('clears only a matching ordinary local session after a successful update', async () => {
    ordinaryAuth.getSession.mockResolvedValue({ data: { session: { user: { id: 'recovered-user' } } }, error: null });
    await startAdminRecovery(url('?recovery=1', valid), replace);
    await finishAdminRecovery('long-new-password');
    expect(ordinaryAuth.signOut).toHaveBeenCalledOnce();
    expect(ordinaryAuth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('preserves a different account’s ordinary session', async () => {
    ordinaryAuth.getSession.mockResolvedValue({ data: { session: { user: { id: 'someone-else' } } }, error: null });
    await startAdminRecovery(url('?recovery=1', valid), replace);
    await finishAdminRecovery('long-new-password');
    expect(ordinaryAuth.signOut).not.toHaveBeenCalled();
  });

  it('leaves a missing ordinary session alone', async () => {
    await startAdminRecovery(url('?recovery=1', valid), replace);
    await finishAdminRecovery('long-new-password');
    expect(ordinaryAuth.signOut).not.toHaveBeenCalled();
  });

  it('keeps password-update success when ordinary local cleanup fails', async () => {
    ordinaryAuth.getSession.mockResolvedValue({ data: { session: { user: { id: 'recovered-user' } } }, error: null });
    ordinaryAuth.signOut.mockRejectedValue(new Error('offline'));
    await startAdminRecovery(url('?recovery=1', valid), replace);
    await expect(finishAdminRecovery('long-new-password')).resolves.toBeUndefined();
  });

  it('does not inspect or change an ordinary session on cancel', async () => {
    await startAdminRecovery(url('?recovery=1', valid), replace);
    await cancelAdminRecovery();
    expect(getSupabase).not.toHaveBeenCalled();
  });

  it('retains the verified user ID if cancellation races a successful password update', async () => {
    let release!: () => void;
    auth.updateUser.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ error: null }); }));
    ordinaryAuth.getSession.mockResolvedValue({ data: { session: { user: { id: 'recovered-user' } } }, error: null });
    await startAdminRecovery(url('?recovery=1', valid), replace);
    const updating = finishAdminRecovery('long-new-password');
    await cancelAdminRecovery();
    release();
    await expect(updating).resolves.toBeUndefined();
    expect(ordinaryAuth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});
