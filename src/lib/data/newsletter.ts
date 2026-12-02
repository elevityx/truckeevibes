import { publicEnv, supabaseConfigured } from '@/config/public-env';
import { getSupabase } from '@/lib/supabase/client';
import { toDataError } from './errors';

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

async function manageGet(cred: string): Promise<unknown> {
  const res = await fetch(`${fnUrl('newsletter-manage')}?op=peek`, {
    method: 'GET',
    headers: { Authorization: `Nl ${cred}`, Accept: 'application/json' },
    cache: 'no-store',
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return body;
}

async function managePost(cred: string, op: string, extra?: Record<string, unknown>): Promise<unknown> {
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
}

function parsePeek(raw: Record<string, unknown>): NlPeekResult {
  if (raw.ok === false) return { ok: false, code: String(raw.code ?? 'forbidden') };
  if (raw.purpose === 'undo') return { ok: true, kind: 'undo' };
  if (typeof raw.masked === 'string' && raw.intent && typeof raw.intent === 'object') {
    const intent = raw.intent as Intent;
    return {
      ok: true,
      kind: 'challenge',
      masked: raw.masked,
      intent: { weekly: Boolean(intent.weekly), monthly: Boolean(intent.monthly) },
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

/** Whether new subscriptions are accepted (false when RPC fails or returns false). */
export async function nlEnrollOpen(): Promise<boolean> {
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('nlfixture')) return true;
  if (!supabaseConfigured()) return false;
  try {
    const { data, error } = await getSupabase().rpc('public_nl_enroll_open');
    if (error) throw error;
    return data === true;
  } catch {
    return false;
  }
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

/** POST newsletter-subscribe; always resolves ok on 202 (spec §4.2). */
export async function nlSubscribe(
  email: string,
  turnstile: string,
  source: NlSource,
  prefs: NlEmailPrefs,
): Promise<void> {
  const res = await fetch(fnUrl('newsletter-subscribe'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email: email.trim(), turnstile, source, prefs }),
    cache: 'no-store',
  });
  if (!res.ok && res.status !== 202) throw toDataError({ message: 'network', status: res.status });
}

export async function nlManagePeek(cred: string): Promise<NlPeekResult> {
  const raw = (await manageGet(cred)) as Record<string, unknown>;
  return parsePeek(raw);
}

export type NlConfirmResult =
  | { ok: true; prefsToken: string }
  | { ok: false; code: string };

export async function nlManageConfirm(cred: string): Promise<NlConfirmResult> {
  const raw = (await managePost(cred, 'confirm')) as Record<string, unknown>;
  if (raw.ok === true && typeof raw.prefs_token === 'string') return { ok: true, prefsToken: raw.prefs_token };
  if (raw.ok === true && typeof raw.token === 'string') return { ok: true, prefsToken: raw.token };
  return { ok: false, code: String(raw.code ?? 'forbidden') };
}

export async function nlManageSetPrefs(cred: string, prefs: NlEmailPrefs): Promise<NlPeekResult> {
  const raw = (await managePost(cred, 'set_prefs', { prefs })) as Record<string, unknown>;
  return parsePeek(raw);
}

export async function nlManagePause(cred: string, weeks = 4): Promise<NlPeekResult> {
  const raw = (await managePost(cred, 'pause', { weeks })) as Record<string, unknown>;
  return parsePeek(raw);
}

export async function nlManageUnsubscribe(cred: string): Promise<{ ok: true; undoToken?: string } | { ok: false; code: string }> {
  const raw = (await managePost(cred, 'unsubscribe', { issue_undo: true })) as Record<string, unknown>;
  if (raw.ok === true) {
    const undo = typeof raw.undo_token === 'string' ? raw.undo_token : undefined;
    return { ok: true, undoToken: undo };
  }
  return { ok: false, code: String(raw.code ?? 'forbidden') };
}

export async function nlManageUndo(cred: string): Promise<{ ok: boolean; code?: string }> {
  const raw = (await managePost(cred, 'undo')) as Record<string, unknown>;
  return raw.ok === true ? { ok: true } : { ok: false, code: String(raw.code ?? 'forbidden') };
}

export async function nlManageDelete(cred: string): Promise<{ ok: boolean; code?: string }> {
  const raw = (await managePost(cred, 'delete')) as Record<string, unknown>;
  return raw.ok === true ? { ok: true } : { ok: false, code: String(raw.code ?? 'forbidden') };
}

export async function nlManageFreshLink(cred: string): Promise<{ ok: boolean; code?: string }> {
  const raw = (await managePost(cred, 'fresh_link')) as Record<string, unknown>;
  return raw.ok === true ? { ok: true } : { ok: false, code: String(raw.code ?? 'forbidden') };
}