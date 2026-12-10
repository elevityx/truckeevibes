// Newsletter Resend delivery: one attempt, exact payload bytes (Spec §4.1, §6.4).
import { logProviderError, providerErrorOf } from './resendError.ts';

export interface NlEmail {
  from: string; to: string; reply_to: string; subject: string; html: string; text: string;
  headers?: Record<string, string>;
  tags: { name: 'nl_ref'; value: string }[];
}

export function serializePayload(e: NlEmail): string {
  return JSON.stringify({
    from: e.from,
    to: e.to,
    reply_to: e.reply_to,
    subject: e.subject,
    html: e.html,
    text: e.text,
    ...(e.headers ? { headers: e.headers } : {}),
    tags: e.tags,
  });
}

export type Once =
  | { ok: true; id: string | null }
  | { ok: false; kind: 'definite' | 'ambiguous' | 'rate_limited'; code: string; retryAfterS?: number };

export const RESEND_URL = 'https://api.resend.com/emails';

export async function sendOnce(
  apiKey: string, idemKey: string, payloadText: string, deps?: { fetch?: typeof fetch },
): Promise<Once> {
  const doFetch = deps?.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(RESEND_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idemKey,
      },
      body: payloadText,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false, kind: 'ambiguous', code: 'network' };
  }
  if (res.ok) {
    let id: string | null = null;
    try {
      const b = await res.json() as { id?: unknown };
      if (typeof b.id === 'string') id = b.id;
    } catch { /* ignore */ }
    return { ok: true, id };
  }
  if (res.status === 429) {
    try { await res.body?.cancel(); } catch { /* locked */ }
    const ra = Math.min(Math.max(Number(res.headers.get('retry-after')) || 2, 2), 60);
    return { ok: false, kind: 'rate_limited', code: 'http_429', retryAfterS: ra };
  }
  const pe = await providerErrorOf(res);
  logProviderError(res.status, pe.name, pe.message);
  if (res.status >= 500) return { ok: false, kind: 'ambiguous', code: pe.code };
  return { ok: false, kind: 'definite', code: pe.code };
}