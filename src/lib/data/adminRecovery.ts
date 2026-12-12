import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { publicEnv } from '@/config/public-env';
import { getSupabase } from '@/lib/supabase/client';

type RecoveryClient = Pick<SupabaseClient, 'auth'>;
let recoveryClient: RecoveryClient | null = null;
let recoveryUserId: string | null = null;

function client(): RecoveryClient {
  if (!recoveryClient) {
    recoveryClient = createClient(publicEnv.supabaseUrl, publicEnv.supabaseKey, {
      auth: {
        storageKey: 'tv-admin-recovery-only',
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }
  return recoveryClient;
}

export type RecoveryStart =
  | { kind: 'none' }
  | { kind: 'invalid'; message: string }
  | { kind: 'ready'; email: string; factorId: string | null };

/** Consume a marked Supabase implicit recovery callback before any asynchronous work. */
export async function startAdminRecovery(
  location: Pick<Location, 'search' | 'hash' | 'pathname'>,
  replace: (url: string) => void,
): Promise<RecoveryStart> {
  const marked = new URLSearchParams(location.search).get('recovery') === '1';
  const fragment = new URLSearchParams(location.hash.replace(/^#/, ''));
  const authFragment = ['access_token', 'refresh_token', 'error', 'error_code', 'error_description', 'type']
    .some((key) => fragment.has(key));
  if (marked || authFragment) replace(`${location.pathname || '/admin/'}${marked ? '?recovery=1' : location.search}`);
  if (!marked) return { kind: 'none' };

  const invalid = { kind: 'invalid' as const, message: 'This reset link has expired or was already used. Request a new link.' };
  if (fragment.has('error') || fragment.has('error_code')) return invalid;
  if (fragment.get('type') !== 'recovery' || !fragment.get('access_token') || !fragment.get('refresh_token')) return invalid;

  try {
    const auth = client().auth;
    const { data, error } = await auth.setSession({
      access_token: fragment.get('access_token')!,
      refresh_token: fragment.get('refresh_token')!,
    });
    if (error || !data.user?.id || data.user.is_anonymous || !data.user.email) {
      await cancelAdminRecovery().catch(() => {});
      return invalid;
    }
    const factors = await auth.mfa.listFactors();
    if (factors.error) {
      await cancelAdminRecovery().catch(() => {});
      return invalid;
    }
    const factor = factors.data.totp?.find((f) => f.status === 'verified');
    if (!factor && factors.data.all?.some((f) => f.status === 'verified')) {
      await cancelAdminRecovery().catch(() => {});
      return { kind: 'invalid', message: 'This account uses an authenticator method this reset screen cannot verify. Contact the site operator for help.' };
    }
    recoveryUserId = data.user.id;
    return { kind: 'ready', email: data.user.email, factorId: factor?.id ?? null };
  } catch {
    await cancelAdminRecovery().catch(() => {});
    return invalid;
  }
}

export async function verifyAdminRecoveryFactor(factorId: string, code: string): Promise<void> {
  const { error } = await client().auth.mfa.challengeAndVerify({ factorId, code });
  if (error) throw error;
}

export async function finishAdminRecovery(password: string): Promise<void> {
  const current = client();
  const updatedUserId = recoveryUserId;
  const { error } = await current.auth.updateUser({ password });
  if (error) throw error;
  if (recoveryClient === current) await cancelAdminRecovery().catch(() => {});
  // The provider revokes other sessions server-side. Remove only a matching cached browser session.
  if (updatedUserId) {
    try {
      const ordinary = getSupabase().auth;
      // The SDK may clear an already expired ordinary session while reading it; use its public API.
      const { data } = await ordinary.getSession();
      if (data.session?.user.id === updatedUserId) await ordinary.signOut({ scope: 'local' });
    } catch {
      // Password mutation succeeded; local-session cleanup is best effort.
    }
  }
}

export async function cancelAdminRecovery(): Promise<void> {
  const current = recoveryClient;
  recoveryClient = null;
  recoveryUserId = null;
  if (current) await current.auth.signOut({ scope: 'local' });
}
