// newsletter-manage (Spec §4.3).
import { json, siteUrl } from '../_shared/http.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { PREFS_TTL_S, verifyNl, type KeyRing, type NlClaims } from '../_shared/nlToken.ts';

export interface ManageEnv { siteUrl: string; ring: KeyRing | null }
export interface ManageDb {
  challengePeek(secretHash: Uint8Array<ArrayBuffer>): Promise<Record<string, unknown>>;
  confirm(secretHash: Uint8Array<ArrayBuffer>): Promise<Record<string, unknown>>;
  getPrefs(publicId: string, version: number, exp: string): Promise<Record<string, unknown>>;
  peekUnsub(publicId: string, version: number): Promise<Record<string, unknown>>;
  setPrefs(publicId: string, version: number, exp: string, prefs: Record<string, boolean>): Promise<Record<string, unknown>>;
  pause(publicId: string, version: number, exp: string, weeks: number): Promise<Record<string, unknown>>;
  unsubscribe(publicId: string, version: number, exp: string | null, issueUndo: boolean): Promise<Record<string, unknown>>;
  undo(publicId: string, version: number, nonce: string): Promise<Record<string, unknown>>;
  delete(publicId: string, version: number, exp: string): Promise<Record<string, unknown>>;
  freshLink(publicId: string, version: number, ipKey: null): Promise<Record<string, unknown>>;
}

export interface ManageDeps {
  now(): Date;
  log(code: string, counts?: Record<string, number>): void;
  db: ManageDb;
  verifyCred(auth: string | null): Promise<{ kind: 'challenge' | 'prefs' | 'unsub' | 'undo'; raw: string; claims?: NlClaims } | null>;
}

const MUTATING = new Set([
  'svc_nl_confirm', 'svc_nl_set_prefs', 'svc_nl_pause', 'svc_nl_unsubscribe',
  'svc_nl_undo', 'svc_nl_delete', 'svc_nl_fresh_link',
]);

const MATRIX: Record<string, Set<string>> = {
  challenge: new Set(['confirm']),
  prefs: new Set(['get_prefs', 'set_prefs', 'pause', 'delete', 'unsubscribe', 'fresh_link']),
  unsub: new Set(['unsubscribe', 'fresh_link']),
  undo: new Set(['undo']),
};

function cors(site: string): Record<string, string> {
  return { 'Access-Control-Allow-Origin': site, 'Vary': 'Origin', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
}

function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> | null {
  const padded = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

export async function parseCred(auth: string | null, ring: KeyRing | null, nowS: number, allowExpired = false):
Promise<{ kind: 'challenge' | 'prefs' | 'unsub' | 'undo'; raw: string; claims?: NlClaims } | null> {
  if (!auth?.startsWith('Nl ')) return null;
  const rest = auth.slice(3).trim();
  if (rest.startsWith('c=')) {
    const raw = rest.slice(2);
    if (!raw) return null;
    const bytes = b64urlToBytes(raw);
    if (!bytes) return null;
    return { kind: 'challenge', raw };
  }
  if (rest.startsWith('t=')) {
    const token = rest.slice(2);
    if (!ring) return null;
    const v = await verifyNl(ring, token, nowS, { allowExpired });
    if (!v.ok) return null;
    return { kind: v.c.purpose, raw: token, claims: v.c };
  }
  return null;
}

export async function handle(req: Request, env: ManageEnv | null, deps: ManageDeps): Promise<Response> {
  const site = env?.siteUrl ?? siteUrl();
  const extra = originOk(req, site) ? cors(site) : {};
  if (req.method === 'OPTIONS') {
    if (!originOk(req, site)) return new Response(null, { status: 204 });
    return new Response(null, {
      status: 204,
      headers: { ...extra, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Max-Age': '600' },
    });
  }

  const url = new URL(req.url);
  const tokenQ = url.searchParams.get('t');

  if (req.method === 'POST' && tokenQ && !req.headers.get('Origin')) {
    const ct = (req.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
    if (!['application/x-www-form-urlencoded', 'multipart/form-data'].includes(ct)) return json(400, { error: 'bad_body' }, extra);
    const body = await req.text();
    if (body.length > 1024 || !body.includes('List-Unsubscribe=One-Click')) return json(400, { error: 'bad_body' }, extra);
    const ring = env?.ring;
    if (!ring) return new Response('', { status: 200, headers: extra });
    const nowS = Math.floor(deps.now().getTime() / 1000);
    const v = await verifyNl(ring, tokenQ, nowS, { allowExpired: true });
    if (!v.ok || (v.c.purpose !== 'unsub' && v.c.purpose !== 'prefs')) return json(403, { error: 'forbidden' }, extra);
    await deps.db.unsubscribe(v.c.publicId, v.c.version, null, false);
    deps.log('one_click_ok');
    return new Response('', { status: 200, headers: extra });
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    if (!originOk(req, site)) return json(403, { error: 'forbidden' }, extra);
    const op = url.searchParams.get('op');
    if (op !== 'peek') return json(403, { error: 'forbidden' }, extra);
    const cred = await deps.verifyCred(req.headers.get('Authorization'));
    if (!cred) return json(403, { error: 'forbidden' }, extra);
    let out: Record<string, unknown> = { ok: false, code: 'forbidden' };
    if (cred.kind === 'challenge') {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', b64urlToBytes(cred.raw)!));
      out = await deps.db.challengePeek(hash);
    } else if (cred.kind === 'prefs' && cred.claims) {
      out = await deps.db.getPrefs(cred.claims.publicId, cred.claims.version, new Date(cred.claims.exp * 1000).toISOString());
    } else if (cred.kind === 'unsub' && cred.claims) {
      out = await deps.db.peekUnsub(cred.claims.publicId, cred.claims.version);
    } else if (cred.kind === 'undo') {
      out = { ok: true, purpose: 'undo' };
    }
  deps.log('peek_ok');
    const body = req.method === 'HEAD' ? null : JSON.stringify(out);
    return new Response(body, { status: 200, headers: { ...extra, 'Content-Type': 'application/json' } });
  }

  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' }, extra);
  if (!originOk(req, site)) return json(403, { error: 'forbidden' }, extra);
  const raw = await req.text();
  if (raw.length > 1024) return json(413, { error: 'too_large' }, extra);
  let op = '';
  try { op = String((JSON.parse(raw) as { op?: unknown }).op ?? ''); } catch { return json(400, { error: 'bad_body' }, extra); }
  const cred = await deps.verifyCred(req.headers.get('Authorization'));
  if (!cred || !MATRIX[cred.kind]?.has(op)) {
    deps.log('manage_forbidden', { calls: 0 });
    return json(403, { ok: false, code: 'forbidden' }, extra);
  }
  const claims = cred.claims;
  let result: Record<string, unknown> = { ok: false };
  const expIso = claims ? new Date(claims.exp * 1000).toISOString() : '';
  if (op === 'confirm' && cred.kind === 'challenge') {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', b64urlToBytes(cred.raw)!));
    result = await deps.db.confirm(hash);
  } else if (claims) {
    if (op === 'get_prefs') result = await deps.db.getPrefs(claims.publicId, claims.version, expIso);
    else if (op === 'set_prefs') {
      const prefs = (JSON.parse(raw) as { prefs?: Record<string, boolean> }).prefs ?? {};
      result = await deps.db.setPrefs(claims.publicId, claims.version, expIso, prefs);
    } else if (op === 'pause') result = await deps.db.pause(claims.publicId, claims.version, expIso, 4);
    else if (op === 'unsubscribe') result = await deps.db.unsubscribe(claims.publicId, claims.version, expIso, true);
    else if (op === 'undo' && cred.kind === 'undo' && claims.nonce) result = await deps.db.undo(claims.publicId, claims.version, claims.nonce);
    else if (op === 'delete') result = await deps.db.delete(claims.publicId, claims.version, expIso);
    else if (op === 'fresh_link') result = await deps.db.freshLink(claims.publicId, claims.version, null);
  }
  deps.log('manage_ok');
  return json(200, result, extra);
}

function originOk(req: Request, site: string): boolean {
  return (req.headers.get('Origin') ?? '') === site;
}

if (import.meta.main) {
  Deno.serve((req) => handle(req, { siteUrl: siteUrl(), ring: null }, {
    now: () => new Date(),
    log: (c, n) => nlLog(c, n),
    db: {} as ManageDb,
    verifyCred: () => Promise.resolve(null),
  }));
}