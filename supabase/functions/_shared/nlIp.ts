// IP normalization for subscribe (Spec §4.2, Amendment N1b-1 §7).

const enc = new TextEncoder();

function parseIpv4(raw: string): string | null {
  const p = raw.split('.');
  if (p.length !== 4) return null;
  const oct: number[] = [];
  for (const s of p) {
    if (!/^\d{1,3}$/.test(s)) return null;
    const n = Number(s);
    if (n > 255) return null;
    oct.push(n);
  }
  return oct.join('.');
}

/** RFC 5952-ish lowercase compact IPv6; null when invalid. */
function parseIpv6(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s.includes(':')) return null;
  if (s.includes('.')) return null; // no v4-mapped in v1
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const expand = (half: string): number[] | null => {
    if (!half) return [];
    const groups = half.split(':');
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  let parts: number[];
  if (halves.length === 2) {
    const left = expand(halves[0]!);
    const right = expand(halves[1]!);
    if (!left || !right) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    parts = [...left, ...Array(missing).fill(0), ...right];
  } else {
    const single = expand(halves[0]!);
    if (!single || single.length !== 8) return null;
    parts = single;
  }
  if (parts.length !== 8 || parts.some((n) => n < 0 || n > 0xffff)) return null;
  return parts.map((n) => n.toString(16)).join(':');
}

export function canonicalClientIp(xff: string): string | null {
  const first = xff.split(',')[0]?.trim() ?? '';
  if (!first) return null;
  if (first.includes(':')) return parseIpv6(first);
  return parseIpv4(first);
}

export function decodeIpKeyB64(env: string | undefined): Uint8Array<ArrayBuffer> | null {
  if (!env) return null;
  try {
    const bin = atob(env);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    if (out.length !== 32) return null;
    return out;
  } catch { return null; }
}

export async function ipKeyHmac(key: Uint8Array<ArrayBuffer>, ip: string): Promise<Uint8Array<ArrayBuffer>> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(ip)));
}