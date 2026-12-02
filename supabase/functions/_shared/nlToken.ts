// Newsletter link tokens (Spec §4.1). Wire: v1.<publicId>.<version>.<purpose>.<kid>.<exp>[.<nonce>].<sig>
import { UUID } from './http.ts';

export type NlPurpose = 'prefs' | 'unsub' | 'undo';
export interface NlClaims {
  publicId: string; version: number; purpose: NlPurpose; kid: string; exp: number; nonce?: string;
}
export type KeyRing = { current: string; keys: Record<string, Uint8Array<ArrayBuffer>> };
export const PREFS_TTL_S = 60 * 86400;

type VerifyFail = { ok: false; code: 'malformed' | 'bad_sig' | 'expired' | 'unknown_kid' };
type VerifyOk = { ok: true; c: NlClaims };

const enc = new TextEncoder();
function parseVersion(versionS: string): number | null {
  if (!/^[1-9]\d{0,9}$/.test(versionS)) return null;
  const n = Number(versionS);
  if (!Number.isInteger(n) || n < 1 || n > 2147483647) return null;
  return n;
}
const EXP_RE = /^\d{10}$/;
const KID_RE = /^k[0-9]{1,3}$/;
const NONCE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function b64urlEncode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  const padded = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

async function hmac(key: Uint8Array<ArrayBuffer>, msg: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}

function timingEqual(a: Uint8Array, b: Uint8Array): boolean {
  const n = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < n; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

function bodyBeforeSig(c: NlClaims): string {
  const base = `v1.${c.publicId}.${c.version}.${c.purpose}.${c.kid}.${c.exp}`;
  return c.purpose === 'undo' && c.nonce ? `${base}.${c.nonce}` : base;
}

export async function signNl(ring: KeyRing, c: NlClaims): Promise<string> {
  if (c.purpose === 'unsub' && c.exp !== 0) throw new Error('unsub_exp');
  if (c.purpose === 'undo' && !c.nonce) throw new Error('undo_nonce');
  const kid = c.kid || ring.current;
  const key = ring.keys[kid];
  if (!key) throw new Error('no_key');
  const claims = { ...c, kid };
  const body = bodyBeforeSig(claims);
  const sig = await hmac(key, body);
  return `${body}.${b64urlEncode(sig)}`;
}

export async function verifyNl(
  ring: KeyRing, token: string, nowS: number, opts?: { allowExpired?: boolean },
): Promise<VerifyOk | VerifyFail> {
  if (typeof token !== 'string' || token.length > 200) return { ok: false, code: 'malformed' };
  const parts = token.split('.');
  if (parts.length < 7 || parts[0] !== 'v1') return { ok: false, code: 'malformed' };
  const sigPart = parts[parts.length - 1]!;
  const head = parts.slice(1, parts.length - 1);
  let publicId: string; let versionS: string; let purpose: string; let kid: string; let expS: string; let nonce: string | undefined;
  if (head.length === 5) {
    [publicId, versionS, purpose, kid, expS] = head as [string, string, string, string, string];
  } else if (head.length === 6) {
    [publicId, versionS, purpose, kid, expS, nonce] = head as [string, string, string, string, string, string];
  } else return { ok: false, code: 'malformed' };

  if (!UUID.test(publicId) || publicId !== publicId.toLowerCase()) return { ok: false, code: 'malformed' };
  const version = parseVersion(versionS);
  if (version === null) return { ok: false, code: 'malformed' };
  if (purpose !== 'prefs' && purpose !== 'unsub' && purpose !== 'undo') return { ok: false, code: 'malformed' };
  if (!KID_RE.test(kid)) return { ok: false, code: 'malformed' };
  if (purpose === 'unsub') {
    if (expS !== '0') return { ok: false, code: 'malformed' };
  } else if (!EXP_RE.test(expS) || expS === '0000000000') return { ok: false, code: 'malformed' };
  if (purpose === 'undo') {
    if (head.length !== 6 || !nonce || !NONCE_RE.test(nonce) || nonce !== nonce.toLowerCase()) {
      return { ok: false, code: 'malformed' };
    }
  } else {
    if (head.length !== 5 || nonce) return { ok: false, code: 'malformed' };
  }

  const key = ring.keys[kid];
  if (!key) return { ok: false, code: 'unknown_kid' };
  const sig = b64urlDecode(sigPart);
  if (!sig) return { ok: false, code: 'malformed' };

  const c: NlClaims = {
    publicId, version, purpose: purpose as NlPurpose, kid, exp: Number(expS), nonce,
  };
  const dot = token.lastIndexOf('.');
  const wireBody = dot > 0 ? token.slice(0, dot) : '';
  const expected = await hmac(key, wireBody);
  if (!timingEqual(sig, expected)) return { ok: false, code: 'bad_sig' };

  if (purpose !== 'unsub' && c.exp <= nowS && !opts?.allowExpired) return { ok: false, code: 'expired' };
  return { ok: true, c };
}

export function loadRing(env: string | undefined): KeyRing | null {
  if (!env) return null;
  try {
    const p = JSON.parse(env) as { current?: string; keys?: Record<string, string> };
    if (!p.current || !p.keys || typeof p.keys !== 'object') return null;
    const keys: Record<string, Uint8Array<ArrayBuffer>> = {};
    for (const [kid, b64] of Object.entries(p.keys)) {
      if (typeof b64 !== 'string') return null;
      const bin = atob(b64);
      const buf = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      if (buf.length !== 32) return null;
      keys[kid] = buf;
    }
    if (!keys[p.current]) return null;
    return { current: p.current, keys };
  } catch { return null; }
}