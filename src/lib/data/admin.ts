import { getSupabase } from '@/lib/supabase/client';
import { publicEnv } from '@/config/public-env';
import { toDataError } from './errors';

// Every function wraps its errors with toDataError. The database enforces non-anonymous + aal2 +
// password and totp amr + an admins row on every admin RPC; nothing here is a security boundary.

export async function adminSignIn(email: string, password: string, captchaToken: string): Promise<void> {
  try {
    const { error } = await getSupabase().auth.signInWithPassword({
      email,
      password,
      options: { captchaToken },
    });
    if (error) throw error;
  } catch (e) {
    throw toDataError(e);
  }
}

export async function adminRequestPasswordReset(email: string, captchaToken: string): Promise<void> {
  try {
    const { error } = await getSupabase().auth.resetPasswordForEmail(email, {
      captchaToken,
      redirectTo: `${publicEnv.siteUrl}/admin/?recovery=1`,
    });
    if (error) throw error;
  } catch (e) {
    throw toDataError(e);
  }
}

export async function adminAal(): Promise<{ current: 'aal1' | 'aal2' | null; next: 'aal1' | 'aal2' | null }> {
  try {
    const { data, error } = await getSupabase().auth.mfa.getAuthenticatorAssuranceLevel();
    if (error) throw error;
    const lvl = (v: string | null | undefined): 'aal1' | 'aal2' | null => (v === 'aal1' || v === 'aal2' ? v : null);
    return { current: lvl(data?.currentLevel), next: lvl(data?.nextLevel) };
  } catch (e) {
    throw toDataError(e);
  }
}

/**
 * Addition to the frozen contract (UI convenience only): true when a non-anonymous session exists.
 * A visitor's anonymous session counts as "no session" for the back office.
 */
export async function adminHasUserSession(): Promise<boolean> {
  try {
    const { data, error } = await getSupabase().auth.getSession();
    if (error) throw error;
    const user = data.session?.user;
    return !!user && !user.is_anonymous;
  } catch (e) {
    throw toDataError(e);
  }
}

export async function adminVerifiedTotp(): Promise<{ id: string; friendlyName: string } | null> {
  try {
    const { data, error } = await getSupabase().auth.mfa.listFactors();
    if (error) throw error;
    const f = (data?.totp ?? []).find((x) => x.factor_type === 'totp' && x.status === 'verified');
    return f ? { id: f.id, friendlyName: f.friendly_name ?? '' } : null;
  } catch (e) {
    throw toDataError(e);
  }
}

export async function adminEnrollTotp(friendlyName: string): Promise<{ factorId: string; qrCode: string; secret: string }> {
  try {
    const { data, error } = await getSupabase().auth.mfa.enroll({ factorType: 'totp', friendlyName });
    if (error) throw error;
    return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
  } catch (e) {
    throw toDataError(e);
  }
}

export async function adminVerifyTotp(factorId: string, code: string): Promise<void> {
  try {
    const { error } = await getSupabase().auth.mfa.challengeAndVerify({ factorId, code });
    if (error) throw error;
  } catch (e) {
    throw toDataError(e);
  }
}

export async function adminChangePassword(pw: string): Promise<void> {
  try {
    const { error } = await getSupabase().auth.updateUser({ password: pw });
    if (error) throw error;
  } catch (e) {
    throw toDataError(e);
  }
}

export async function adminSignOut(): Promise<void> {
  try {
    const { error } = await getSupabase().auth.signOut();
    if (error) throw error;
  } catch (e) {
    throw toDataError(e);
  }
}

export async function adminWhoami(): Promise<boolean> {
  try {
    const { data, error } = await getSupabase().rpc('admin_whoami');
    if (error) throw error;
    return data === true;
  } catch (e) {
    throw toDataError(e);
  }
}

/**
 * Create a powerless auth user (Turnstile + Supabase rate limits). Authorization stays in the database:
 * the account does nothing until public.admins has its row. An already-registered email returns the same
 * result (obfuscated user, no session), so the UI never reveals whether an address exists.
 */
export async function adminSignUp(email: string, password: string, captchaToken: string): Promise<{ needsConfirmation: boolean }> {
  try {
    const { data, error } = await getSupabase().auth.signUp({
      email,
      password,
      options: { captchaToken, emailRedirectTo: `${publicEnv.siteUrl}/admin/?confirmed=1` },
    });
    if (error) throw error;
    return { needsConfirmation: data.session === null };
  } catch (e) {
    throw toDataError(e);
  }
}

/** The id of the signed-in non-anonymous user, else null. Shown so the operator can add the admins row. */
export async function adminUserId(): Promise<string | null> {
  try {
    const { data, error } = await getSupabase().auth.getUser();
    if (error) throw error;
    const u = data.user;
    return u && !u.is_anonymous ? u.id : null;
  } catch (e) {
    throw toDataError(e);
  }
}

export interface AdminSessionClaims { sid: string; sub: string }

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const pad = part.length % 4 === 0 ? '' : '='.repeat(4 - (part.length % 4));
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + pad;
    const json = typeof Buffer !== 'undefined'
      ? Buffer.from(b64, 'base64').toString('utf8')
      : decodeURIComponent(escape(globalThis.atob(b64)));
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function amrHasMethod(amr: unknown, method: string): boolean {
  if (!Array.isArray(amr)) return false;
  return amr.some((x) => x && typeof x === 'object' && (x as { method?: string }).method === method);
}

/** Decode locally. Authorization stays in the database (private.is_admin()). */
export function adminTokenClaims(accessToken: string | null | undefined): AdminSessionClaims | null {
  if (!accessToken || accessToken.split('.').length !== 3) return null;
  const p = decodeJwtPayload(accessToken);
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const sid = p.session_id;
  const sub = p.sub;
  if (typeof sid !== 'string' || !sid || typeof sub !== 'string' || !sub) return null;
  // D-S13 / AC-NA-53: only the literal boolean false qualifies. Missing, null and other types do not.
  if (p.is_anonymous !== false) return null;
  if (p.aal !== 'aal2') return null;
  if (!amrHasMethod(p.amr, 'password') || !amrHasMethod(p.amr, 'totp')) return null;
  return { sid, sub };
}

export async function adminAccessToken(): Promise<string | null> {
  try {
    const { data, error } = await getSupabase().auth.getSession();
    if (error) throw error;
    return data.session?.access_token ?? null;
  } catch (e) {
    throw toDataError(e);
  }
}

export async function adminWhoamiFor(token: string, signal: AbortSignal): Promise<boolean> {
  try {
    const { data, error } = await getSupabase().rpc('admin_whoami')
      .setHeader('Authorization', `Bearer ${token}`)
      .abortSignal(signal);
    if (error) throw error;
    return data === true;
  } catch (e) {
    throw toDataError(e);
  }
}

/** Pass the event and the token supplied with it synchronously. */
export function onAdminAuthChange(cb: (event: string, token: string | null) => void): () => void {
  const { data } = getSupabase().auth.onAuthStateChange((ev, s) => cb(ev, s?.access_token ?? null));
  return () => data.subscription.unsubscribe();
}
