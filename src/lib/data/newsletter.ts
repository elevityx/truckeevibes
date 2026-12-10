import { publicEnv, supabaseConfigured } from '@/config/public-env';
import { getSupabase } from '@/lib/supabase/client';
export type NlSource = 'sheet' | 'footer' | 'banner';

export type NlEmailPrefs = { weekly: boolean; monthly: boolean };

export type NlNextSends = { weekly: string | null; monthly: string | null };

export type NlLatestPick = {
  slug: string;
  title: string;
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  timeKnown: boolean;
  venue: string | null;
  town: string | null;
  free: boolean;
};

export type NlLatestPicks = {
  periodStart: string;
  periodEnd: string;
  picks: NlLatestPick[];
};

const SLUG_RE = /^[a-z0-9-]{3,60}-[a-z0-9]{6}$/;

function isCalendarDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(5, 7));
  const d = Number(s.slice(8, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

function isFiniteInstant(s: string): boolean {
  return typeof s === 'string' && s.length > 0 && Number.isFinite(Date.parse(s));
}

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

let latestPicksOnce: Promise<NlLatestPicks | null> | null = null;

/** Test-only: clears the per-page-load latest-picks cache. */
export function resetNlLatestPicksCache(): void {
  latestPicksOnce = null;
}

function parseLatestPick(raw: unknown): NlLatestPick | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.all_day !== 'boolean' || typeof o.time_known !== 'boolean' || typeof o.free !== 'boolean') return null;
  const slug = typeof o.slug === 'string' ? o.slug : '';
  const title = typeof o.title === 'string' ? o.title : '';
  const startsAt = typeof o.starts_at === 'string' ? o.starts_at : '';
  if (!SLUG_RE.test(slug) || !title || !isFiniteInstant(startsAt)) return null;
  const endsRaw = o.ends_at;
  const endsAt = endsRaw == null ? null : typeof endsRaw === 'string' && isFiniteInstant(endsRaw) ? endsRaw : null;
  if (endsRaw != null && endsAt == null) return null;
  const venue = o.venue == null ? null : typeof o.venue === 'string' ? o.venue : null;
  const town = o.town == null ? null : typeof o.town === 'string' ? o.town : null;
  if (o.venue != null && venue == null) return null;
  if (o.town != null && town == null) return null;
  return {
    slug,
    title,
    startsAt,
    endsAt,
    allDay: o.all_day,
    timeKnown: o.time_known,
    venue,
    town,
    free: o.free,
  };
}

function parseLatestPicks(data: unknown): NlLatestPicks | null {
  if (data == null) return null;
  if (typeof data !== 'object') return null;
  const o = data as Record<string, unknown>;
  const periodStart = typeof o.period_start === 'string' ? o.period_start : '';
  const periodEnd = typeof o.period_end === 'string' ? o.period_end : '';
  if (!isCalendarDate(periodStart) || !isCalendarDate(periodEnd) || periodEnd <= periodStart) return null;
  const picks = Array.isArray(o.picks)
    ? o.picks.map(parseLatestPick).filter((p): p is NlLatestPick => p != null)
    : [];
  if (picks.length < 3) return null;
  return { periodStart, periodEnd, picks };
}

async function loadLatestPicks(): Promise<NlLatestPicks | null> {
  if (!supabaseConfigured()) return null;
  try {
    const { data, error } = await getSupabase().rpc('public_nl_latest_picks');
    if (error) throw error;
    return parseLatestPicks(data);
  } catch {
    return null;
  }
}

/** Latest locked weekly picks for the signup card (null when unavailable or invalid). */
export async function nlLatestPicks(): Promise<NlLatestPicks | null> {
  if (!latestPicksOnce) latestPicksOnce = loadLatestPicks();
  return latestPicksOnce;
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
  | { ok: true; prefsToken: string }
  | { ok: false; code: string };

export async function nlManageConfirm(cred: string): Promise<NlConfirmResult> {
  const raw = await managePost(cred, 'confirm');
  if (raw.ok === true && typeof raw.prefs_token === 'string') return { ok: true, prefsToken: raw.prefs_token };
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