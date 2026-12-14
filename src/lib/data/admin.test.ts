// AC-M0-17 (Amendment 4, A4-3): admin sign-up helpers against a mocked Supabase client.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = {
  signUp: vi.fn(),
  getUser: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
};
const rpc = vi.fn();
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth, rpc }) }));

import * as admin from './admin';
import { DataError } from './types';

function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(payload)}.sig`;
}

const PWTOTP = [{ method: 'totp', timestamp: 1 }, { method: 'password', timestamp: 0 }];

beforeEach(() => {
  auth.signUp.mockReset();
  auth.getUser.mockReset();
  auth.resetPasswordForEmail.mockReset();
  auth.getSession.mockReset();
  auth.onAuthStateChange.mockReset();
  rpc.mockReset();
});

describe('adminRequestPasswordReset', () => {
  it('sends a marked recovery redirect with captcha and no account enumeration in the UI contract', async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ error: null });
    await admin.adminRequestPasswordReset('person@example.test', 'captcha');
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('person@example.test', {
      captchaToken: 'captcha', redirectTo: expect.stringMatching(/\/admin\/\?recovery=1$/),
    });
  });
});

describe('adminSignUp', () => {
  it('calls auth.signUp with the captcha token and an /admin/?confirmed=1 redirect', async () => {
    auth.signUp.mockResolvedValue({ data: { user: { id: 'u1' }, session: null }, error: null });
    await admin.adminSignUp('a@b.test', 'correct horse battery', 'tok');
    expect(auth.signUp).toHaveBeenCalledTimes(1);
    const arg = auth.signUp.mock.calls[0][0];
    expect(arg.email).toBe('a@b.test');
    expect(arg.password).toBe('correct horse battery');
    expect(arg.options.captchaToken).toBe('tok');
    expect(arg.options.emailRedirectTo).toMatch(/\/admin\/\?confirmed=1$/);
  });

  it('needsConfirmation is true when there is no session', async () => {
    auth.signUp.mockResolvedValue({ data: { user: { id: 'u1' }, session: null }, error: null });
    await expect(admin.adminSignUp('a@b.test', 'pw', 't')).resolves.toEqual({ needsConfirmation: true });
  });

  it('an already-registered email (obfuscated user, no session) gets the same result', async () => {
    auth.signUp.mockResolvedValue({ data: { user: { id: 'u2', identities: [] }, session: null }, error: null });
    await expect(admin.adminSignUp('a@b.test', 'pw', 't')).resolves.toEqual({ needsConfirmation: true });
  });

  it('needsConfirmation is false when a session is returned', async () => {
    auth.signUp.mockResolvedValue({ data: { user: { id: 'u3' }, session: { access_token: 'x' } }, error: null });
    await expect(admin.adminSignUp('a@b.test', 'pw', 't')).resolves.toEqual({ needsConfirmation: false });
  });

  it('throws a DataError on an auth error', async () => {
    auth.signUp.mockResolvedValue({ data: { user: null, session: null }, error: { name: 'AuthApiError', message: 'boom' } });
    const err = await admin.adminSignUp('a@b.test', 'pw', 't').catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('auth_failed');
  });

  it('maps a captcha error to captcha_failed', async () => {
    auth.signUp.mockResolvedValue({ data: { user: null, session: null }, error: { name: 'AuthApiError', message: 'captcha verification process failed' } });
    const err = await admin.adminSignUp('a@b.test', 'pw', 't').catch((e) => e);
    expect(err.code).toBe('captcha_failed');
  });
});

describe('adminUserId', () => {
  it('returns the id of a non-anonymous user', async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: 'u1', is_anonymous: false } }, error: null });
    await expect(admin.adminUserId()).resolves.toBe('u1');
  });
  it('returns null for an anonymous user or no user', async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: 'anon', is_anonymous: true } }, error: null });
    await expect(admin.adminUserId()).resolves.toBeNull();
    auth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(admin.adminUserId()).resolves.toBeNull();
  });
  it('wraps errors as DataError', async () => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error: { name: 'AuthApiError', message: 'x' } });
    await expect(admin.adminUserId()).rejects.toBeInstanceOf(DataError);
  });
});

describe('data barrel', () => {
  it('exports adminSignUp and adminUserId from index', async () => {
    const idx = await import('./index');
    expect(typeof idx.adminSignUp).toBe('function');
    expect(typeof idx.adminUserId).toBe('function');
  });
});

describe('adminTokenClaims (AC-NA-53)', () => {
  it('accepts qualifying aal2 password+totp tokens with session_id and sub', () => {
    const token = jwt({
      session_id: 'sid-1', sub: 'user-1', aal: 'aal2', is_anonymous: false, amr: PWTOTP,
    });
    expect(admin.adminTokenClaims(token)).toEqual({ sid: 'sid-1', sub: 'user-1' });
  });

  it('rejects missing IDs, aal1, anonymous, string-only amr and malformed tokens', () => {
    expect(admin.adminTokenClaims(jwt({ sub: 'u', aal: 'aal2', is_anonymous: false, amr: PWTOTP }))).toBeNull();
    expect(admin.adminTokenClaims(jwt({ session_id: 's', aal: 'aal2', is_anonymous: false, amr: PWTOTP }))).toBeNull();
    expect(admin.adminTokenClaims(jwt({ session_id: 's', sub: 'u', aal: 'aal1', is_anonymous: false, amr: [{ method: 'password', timestamp: 0 }] }))).toBeNull();
    expect(admin.adminTokenClaims(jwt({ session_id: 's', sub: 'u', aal: 'aal2', is_anonymous: true, amr: PWTOTP }))).toBeNull();
    expect(admin.adminTokenClaims(jwt({ session_id: 's', sub: 'u', aal: 'aal2', is_anonymous: false, amr: ['password', 'totp'] }))).toBeNull();
    expect(admin.adminTokenClaims('not-a-jwt')).toBeNull();
    expect(admin.adminTokenClaims(null)).toBeNull();
  });

  it('rejects a token whose is_anonymous claim is missing, null or not the boolean false (AC-NA-53)', () => {
    const base = { session_id: 'sid-1', sub: 'user-1', aal: 'aal2', amr: PWTOTP };
    expect(admin.adminTokenClaims(jwt(base))).toBeNull();
    expect(admin.adminTokenClaims(jwt({ ...base, is_anonymous: null }))).toBeNull();
    expect(admin.adminTokenClaims(jwt({ ...base, is_anonymous: 'false' }))).toBeNull();
    expect(admin.adminTokenClaims(jwt({ ...base, is_anonymous: 0 }))).toBeNull();
  });

  it('rejects a qualifying token that is missing the password method (AC-NA-53)', () => {
    expect(admin.adminTokenClaims(jwt({
      session_id: 'sid-1', sub: 'user-1', aal: 'aal2', is_anonymous: false,
      amr: [{ method: 'totp', timestamp: 1 }],
    }))).toBeNull();
  });
});

describe('adminWhoamiFor (AC-NA-53)', () => {
  it('sends the bearer and abort signal to rpc', async () => {
    const signal = new AbortController().signal;
    const chain = {
      setHeader: vi.fn().mockReturnThis(),
      abortSignal: vi.fn().mockReturnThis(),
      then(onF: (v: { data: boolean; error: null }) => void) {
        onF({ data: true, error: null });
      },
    };
    rpc.mockReturnValue(chain);
    await expect(admin.adminWhoamiFor('tok-abc', signal)).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith('admin_whoami');
    expect(chain.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer tok-abc');
    expect(chain.abortSignal).toHaveBeenCalledWith(signal);
  });
});

describe('onAdminAuthChange (AC-NA-53)', () => {
  it('forwards events with access tokens and unsubscribes', () => {
    const cb = vi.fn();
    const sub = { unsubscribe: vi.fn() };
    auth.onAuthStateChange.mockImplementation((handler: (ev: string, sess: { access_token: string } | null) => void) => {
      handler('SIGNED_IN', { access_token: 'at' });
      return { data: { subscription: sub } };
    });
    const off = admin.onAdminAuthChange(cb);
    expect(cb).toHaveBeenCalledWith('SIGNED_IN', 'at');
    off();
    expect(sub.unsubscribe).toHaveBeenCalled();
  });
});
