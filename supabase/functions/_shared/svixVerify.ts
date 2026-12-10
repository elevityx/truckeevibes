// Hand-rolled Svix v1 verification (Spec §4.4, Amendment N1b-1 §8).

const enc = new TextEncoder();

function b64decode(s: string): Uint8Array<ArrayBuffer> | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

function timingEqual(a: Uint8Array, b: Uint8Array): boolean {
  const n = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < n; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** `RESEND_WEBHOOK_SECRET` is `whsec_<base64>` after the prefix. */
export function svixSecretBytes(secret: string): Uint8Array<ArrayBuffer> | null {
  if (!secret.startsWith('whsec_')) return null;
  return b64decode(secret.slice(6));
}

export async function verifySvix(
  secret: string,
  body: string,
  headers: { 'svix-id': string; 'svix-timestamp': string; 'svix-signature': string },
  nowMs: number,
  windowS = 300,
): Promise<boolean> {
  const key = svixSecretBytes(secret);
  if (!key) return false;
  const id = headers['svix-id'];
  const ts = headers['svix-timestamp'];
  const sigHdr = headers['svix-signature'];
  if (!id || !ts || !sigHdr || !/^\d+$/.test(ts)) return false;
  const tsN = Number(ts);
  if (!Number.isFinite(tsN) || Math.abs(nowMs / 1000 - tsN) > windowS) return false;
  const signed = `${id}.${ts}.${body}`;
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expected = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(signed)));
  for (const part of sigHdr.split(' ')) {
    const m = /^v1,(.+)$/.exec(part);
    if (!m) continue;
    const got = b64decode(m[1]!);
    if (got && timingEqual(got, expected)) return true;
  }
  return false;
}

export function validNlRef(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // Tag form `ob_<uuid>` (Resend-valid, current) or the old `ob:<uuid>`; always returned as the database ref `ob:<uuid>`.
  const m = /^(ob|nl)[:_]([0-9a-f-]{36})$/.exec(raw);
  return m ? `${m[1]}:${m[2]}` : null;
}
/** A takedown note's `td_ref` tag value: a lower-case uuid string, nothing else. */
export function validTdRef(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(raw) ? raw : null;
}

/** Finds a `td_ref` tag in a Resend webhook's `data.tags` (object form `{td_ref: v}` or array form `[{name, value}]`). `present` is true for
 *  ANY td_ref key, valid or not: such an event never belongs to the newsletter path. */
export function tdRefOf(tags: unknown): { present: boolean; ref: unknown } {
  if (Array.isArray(tags)) {
    let present = false;
    let ref: unknown = null;
    for (const t of tags) {
      if (t && typeof t === 'object' && (t as { name?: unknown }).name === 'td_ref') {
        present = true;
        ref = (t as { value?: unknown }).value;
      }
    }
    return { present, ref };
  }
  if (tags && typeof tags === 'object' && Object.prototype.hasOwnProperty.call(tags, 'td_ref')) {
    return { present: true, ref: (tags as { td_ref?: unknown }).td_ref };
  }
  return { present: false, ref: null };
}
