export interface BuildInfo {
  builtAt: string;
  eventPages: number;
  redirects: number;
}

export type Prev =
  | { ok: true; info: BuildInfo }
  | { ok: false; reason: 'not_https' | 'redirect' | `http_${number}` | 'too_large' | 'not_json' | 'bad_schema' | 'timeout' | 'network' };

const MAX_BYTES = 1024;

function parseInfo(body: unknown): BuildInfo | 'bad_schema' {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'bad_schema';
  const o = body as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 3 || !keys.includes('builtAt') || !keys.includes('eventPages') || !keys.includes('redirects')) {
    return 'bad_schema';
  }
  if (typeof o.builtAt !== 'string' || Number.isNaN(Date.parse(o.builtAt))) return 'bad_schema';
  if (typeof o.eventPages !== 'number' || !Number.isInteger(o.eventPages) || o.eventPages < 0 || o.eventPages > 100_000) {
    return 'bad_schema';
  }
  if (typeof o.redirects !== 'number' || !Number.isInteger(o.redirects) || o.redirects < 0 || o.redirects > 100_000) {
    return 'bad_schema';
  }
  return { builtAt: o.builtAt, eventPages: o.eventPages, redirects: o.redirects };
}

export async function prevDeploy(origin: string, fetchImpl: typeof fetch = fetch): Promise<Prev> {
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return { ok: false, reason: 'network' };
  }
  if (u.protocol !== 'https:') return { ok: false, reason: 'not_https' };
  const href = `${u.origin}/build-info.json`;
  try {
    const res = await fetchImpl(href, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (res.status >= 300 && res.status < 400) return { ok: false, reason: 'redirect' };
    if (res.status !== 200) return { ok: false, reason: `http_${res.status}` };
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_BYTES) return { ok: false, reason: 'too_large' };
    const text = new TextDecoder().decode(buf);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, reason: 'not_json' };
    }
    const info = parseInfo(parsed);
    if (info === 'bad_schema') return { ok: false, reason: 'bad_schema' };
    return { ok: true, info };
  } catch (e) {
    if (e instanceof Error && e.name === 'TimeoutError') return { ok: false, reason: 'timeout' };
    if (e instanceof DOMException && e.name === 'AbortError') return { ok: false, reason: 'timeout' };
    return { ok: false, reason: 'network' };
  }
}