// AAL2 staff gate for submission admin Edge Functions (publishable key + caller JWT → admin_whoami).
import { timingSafeEqual } from './http.ts';

export const MAX_BEARER = 4096;
const BEARER_RE = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

export type AdminCheck = 'admin' | 'forbidden' | 'unauthorized' | 'unavailable';

export function bearerOf(req: Request): string | null {
  const h = req.headers.get('authorization');
  if (!h || h.length > MAX_BEARER) return null;
  const m = BEARER_RE.exec(h);
  return m ? m[1] : null;
}

export function publishableKey(): string | undefined {
  const keys = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS'); // hosted projects: the current keys as JSON, like SUPABASE_SECRET_KEYS
  if (keys) {
    try {
      const parsed = JSON.parse(keys) as Record<string, string>;
      if (parsed.default) return parsed.default;
    } catch { /* fall through */ }
  }
  return Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
}

export async function checkAdmin(jwt: string, fetchFn: typeof fetch, timeoutMs = 4000): Promise<AdminCheck> {
  const base = Deno.env.get('SUPABASE_URL');
  const key = publishableKey();
  if (!base || !key) return 'unavailable';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetchFn(`${base.replace(/\/$/, '')}/rest/v1/rpc/admin_whoami`, {
        method: 'POST',
        headers: { apikey: key, authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
        body: '{}',
        signal: ctl.signal,
        redirect: 'manual',
      });
    } catch {
      return 'unavailable';
    }
    if (res.status === 200) {
      try { return (await res.json()) === true ? 'admin' : 'forbidden'; } catch { return 'forbidden'; }
    }
    try { await res.body?.cancel(); } catch { /* best effort */ }
    if (res.status === 401) return 'unauthorized';
    if (res.status === 403) return 'forbidden';
    return 'unavailable';
  } finally {
    clearTimeout(timer);
  }
}

/** Admin submission POST: Origin on SITE_URL allowlist (functions host differs from the static site). No CORS. */
export function adminPostAllowed(req: Request, allowed: Set<string>): boolean {
  const origin = req.headers.get('origin') ?? '';
  if (!origin) return false;
  const ct = (req.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') return false;
  const o = origin.replace(/\/+$/, '');
  return allowed.has(o);
}

export function cronAuthorized(req: Request, secret: string): boolean {
  const auth = req.headers.get('authorization') ?? '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  return bearer.length > 0 && timingSafeEqual(bearer, secret);
}