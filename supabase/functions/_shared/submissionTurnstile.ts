export async function turnstileOk(
  secret: string,
  token: string,
  action: string,
  doFetch: typeof fetch,
  hostnames: Set<string>,
): Promise<boolean> {
  const idem = crypto.randomUUID();
  const body = new URLSearchParams({ secret, response: token, idempotency_key: idem });
  let res: Response;
  try {
    res = await doFetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
  } catch {
    return false;
  }
  try {
    const j = await res.json() as { success?: boolean; hostname?: string; action?: string };
    return j.success === true && (j.hostname ? hostnames.has(j.hostname) : false) && j.action === action;
  } catch {
    return false;
  }
}

export function turnstileHostnames(siteUrl: string): Set<string> {
  const out = new Set<string>();
  try {
    const h = new URL(siteUrl).hostname;
    if (h) out.add(h);
  } catch { /* ignore */ }
  return out;
}