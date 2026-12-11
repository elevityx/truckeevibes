import { publicEnv, supabaseConfigured } from '@/config/public-env';
import { getSupabase } from '@/lib/supabase/client';
export type NlSource = 'sheet' | 'footer' | 'banner';

export type NlEmailPrefs = { weekly: boolean; monthly: boolean };

export type NlNextSends = { weekly: string | null; monthly: string | null };

type Intent = { weekly: boolean; monthly: boolean };

export type NlPeekResult =
  | { ok: true; kind: 'challenge'; masked: string; intent: Intent }
  | { ok: true; kind: 'prefs'; masked: string; status: string; prefs: NlEmailPrefs; pausedUntil: string | null }
  | { ok: true; kind: 'unsub'; masked: string; status: string }
  | { ok: true; kind: 'undo' }
  | { ok: false; code: string };

function fnUrl(name: string): string {
  const base = publicEnv.supabaseUrl.replace(/\/$/, '');
  return `${base}/functions/v1/${name}`;
}

async function manageGet(cred: string): Promise<Record<string, unknown>> {
  try {
    const res = await fetch(`${fnUrl('newsletter-manage')}?op=peek`, {
      method: 'GET',
      headers: { Authorization: `Nl ${cred}`, Accept: 'application/json' },
      cache: 'no-store',
    });
    return (await res.json().catch(() => ({}))) as Record<string, unknown>;
  } catch {
    return { ok: false, code: 'network' };
  }
}

async function managePost(cred: string, op: string, extra?: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    const res = await fetch(fnUrl('newsletter-manage'), {
      method: 'POST',
      headers: {
        Authorization: `Nl ${cred}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ op, ...extra }),
      cache: 'no-store',
    });
    if (res.status === 204 || res.headers.get('content-length') === '0') return {};
    return (await res.json().catch(() => ({}))) as Record<string, unknown>;
  } catch {
    return { ok: false, code: 'network' };
  }
}

function parsePeek(raw: Record<string, unknown>): NlPeekResult {
  if (raw.ok === false) return { ok: false, code: String(raw.code ?? 'forbidden') };
  if (raw.purpose === 'undo') return { ok: true, kind: 'undo' };
  if (typeof raw.masked === 'string' && raw.intent && typeof raw.intent === 'object') {
    // Stored and returned as {"kind":"subscribe","prefs":{"weekly":b,"monthly":b}}; a missing field is true, like the RPC's coalesce.
    const p = ((raw.intent as { prefs?: unknown }).prefs ?? {}) as Partial<Record<keyof Intent, unknown>>;
    return {
      ok: true,
      kind: 'challenge',
      masked: raw.masked,
      intent: { weekly: p.weekly !== false, monthly: p.monthly !== false },
    };
  }
  if (typeof raw.masked === 'string' && raw.prefs && typeof raw.prefs === 'object') {
    const prefs = raw.prefs as Intent;
    return {
      ok: true,
      kind: 'prefs',
      masked: raw.masked,
      status: String(raw.status ?? ''),
      prefs: { weekly: Boolean(prefs.weekly), monthly: Boolean(prefs.monthly) },
      pausedUntil: raw.paused_until != null ? String(raw.paused_until) : null,
    };
  }
  if (typeof raw.masked === 'string') {
    return { ok: true, kind: 'unsub', masked: raw.masked, status: String(raw.status ?? '') };
  }
  return { ok: false, code: 'forbidden' };
}

let enrollOpenOnce: Promise<boolean> | null = null;

/** Test-only: clears the per-page-load enroll cache. */
export function resetNlEnrollOpenCache(): void {
  enrollOpenOnce = null;
}

async function loadEnrollOpen(): Promise<boolean> {
  if (!supabaseConfigured()) return false;
  try {
    const { data, error } = await getSupabase().rpc('public_nl_enroll_open');
    if (error) throw error;
    return data === true;
  } catch {
    return false;
  }
}

/** Whether new subscriptions are accepted (false when RPC fails or returns false). */
export async function nlEnrollOpen(): Promise<boolean> {
  if (!enrollOpenOnce) enrollOpenOnce = loadEnrollOpen();
  return enrollOpenOnce;
}

/** Next ordinary weekly and monthly send instants (N1: both often null). */
export async function nlNextSends(): Promise<NlNextSends> {
  if (!supabaseConfigured()) return { weekly: null, monthly: null };
  try {
    const { data, error } = await getSupabase().rpc('public_nl_next_sends');
    if (error) throw error;
    const o = (data ?? {}) as { weekly?: string | null; monthly?: string | null };
    return { weekly: o.weekly ?? null, monthly: o.monthly ?? null };
  } catch {
    return { weekly: null, monthly: null };
  }
}

export type NlSubscribeResult = { kind: 'sent' } | { kind: 'network' };

/** POST newsletter-subscribe; uniform success on any HTTP response (§4.2, §16.21 rule 5). */
export async function nlSubscribe(
  email: string,
  turnstile: string,
  source: NlSource,
  prefs: NlEmailPrefs,
): Promise<NlSubscribeResult> {
  try {
    const res = await fetch(fnUrl('newsletter-subscribe'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email: email.trim(), turnstile, source, prefs }),
      cache: 'no-store',
    });
    void res;
    return { kind: 'sent' };
  } catch {
    return { kind: 'network' };
  }
}

export async function nlManagePeek(cred: string): Promise<NlPeekResult> {
  return parsePeek(await manageGet(cred));
}

export type NlConfirmResult =
  | { ok: true; prefsToken: string; already?: boolean }
  | { ok: false; code: string };

export async function nlManageConfirm(cred: string): Promise<NlConfirmResult> {
  const raw = await managePost(cred, 'confirm');
  if (raw.ok === true && typeof raw.prefs_token === 'string') {
    return { ok: true, prefsToken: raw.prefs_token, already: raw.already === true };
  }
  return { ok: false, code: String(raw.code ?? 'forbidden') };
}

export async function nlManageSetPrefs(cred: string, prefs: NlEmailPrefs): Promise<NlPeekResult> {
  return parsePeek(await managePost(cred, 'set_prefs', { prefs }));
}

export async function nlManagePause(cred: string, weeks = 4): Promise<NlPeekResult> {
  return parsePeek(await managePost(cred, 'pause', { weeks }));
}

export async function nlManageUnsubscribe(
  cred: string,
): Promise<{ ok: true; undoToken: string | null } | { ok: false; code: string }> {
  const raw = await managePost(cred, 'unsubscribe', { issue_undo: true });
  if (raw.ok === true) {
    const undo = typeof raw.undo_token === 'string' ? raw.undo_token : null;
    return { ok: true, undoToken: undo };
  }
  return { ok: false, code: String(raw.code ?? 'forbidden') };
}

export async function nlManageUndo(
  cred: string,
): Promise<{ ok: true; prefsToken: string } | { ok: false; code: string }> {
  const raw = await managePost(cred, 'undo');
  if (raw.ok === true && typeof raw.prefs_token === 'string') return { ok: true, prefsToken: raw.prefs_token };
  return { ok: false, code: String(raw.code ?? 'forbidden') };
}

export async function nlManageDelete(cred: string): Promise<{ ok: boolean; code?: string }> {
  const raw = await managePost(cred, 'delete');
  return raw.ok === true ? { ok: true } : { ok: false, code: String(raw.code ?? 'forbidden') };
}

export async function nlManageFreshLink(cred: string): Promise<{ ok: boolean; code?: string }> {
  const raw = await managePost(cred, 'fresh_link');
  return raw.ok === true ? { ok: true } : { ok: false, code: String(raw.code ?? 'forbidden') };
}