// newsletter-manage (Spec §4.3).
import { RpcError, newsletterDb, serviceClient } from '../_shared/db.ts';
import { decodeIpKeyB64, canonicalClientIp, ipKeyHmac } from '../_shared/nlIp.ts';
import { json, siteUrl } from '../_shared/http.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { fillAlreadyOutbox, type NlMailEnv } from '../_shared/nlOutbox.ts';
import { PREFS_TTL_S, signNl, loadRing, verifyNl, type KeyRing, type NlClaims } from '../_shared/nlToken.ts';
import { readCappedBytes, readCappedText } from '../_shared/readCapped.ts';

export interface ManageEnv { siteUrl: string; ring: KeyRing; nlFrom: string; nlReplyTo: string; ipKey: Uint8Array<ArrayBuffer> | null }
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
  freshLink(publicId: string, version: number, ipKey: Uint8Array<ArrayBuffer> | null): Promise<Record<string, unknown>>;
  outboxFill(outbox: string, payloadText: string): Promise<boolean>;
}

export interface ManageDeps {
  now(): Date;
  log(code: string, counts?: Record<string, number>): void;
  db: ManageDb;
}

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

export type ParsedCred =
  | { ok: true; kind: 'challenge' | 'prefs' | 'unsub' | 'undo'; raw: string; claims?: NlClaims }
  | { ok: false; code: 'expired' | 'forbidden' };

export async function parseCred(auth: string | null, ring: KeyRing | null, nowS: number, allowExpired = false):
Promise<ParsedCred> {
  if (!auth?.startsWith('Nl ')) return { ok: false, code: 'forbidden' };
  const rest = auth.slice(3).trim();
  if (rest.startsWith('c=')) {
    const raw = rest.slice(2);
    if (!raw) return { ok: false, code: 'forbidden' };
    if (!b64urlToBytes(raw)) return { ok: false, code: 'forbidden' };
    return { ok: true, kind: 'challenge', raw };
  }
  if (rest.startsWith('t=')) {
    const token = rest.slice(2);
    if (!ring) return { ok: false, code: 'forbidden' };
    const v = await verifyNl(ring, token, nowS, { allowExpired });
    if (v.ok) return { ok: true, kind: v.c.purpose, raw: token, claims: v.c };
    if (v.code === 'expired') return { ok: false, code: 'expired' };
    return { ok: false, code: 'forbidden' };
  }
  return { ok: false, code: 'forbidden' };
}

function mapPeek(out: Record<string, unknown>, purpose?: string): Record<string, unknown> {
  if (out.ok === false && typeof out.code === 'string') return { ok: false, code: out.code };
  if (purpose === 'undo') return { ok: true, purpose: 'undo' };
  if (purpose === 'unsub' && out.ok === true) {
    return { ok: true, purpose: 'unsub', masked: out.masked, status: out.status };
  }
  if (out.ok === true && out.prefs && typeof out.prefs === 'object') {
    return {
      ok: true, purpose: 'prefs', masked: out.masked, status: out.status,
      prefs: out.prefs, paused_until: out.paused_until ?? null,
    };
  }
  if (out.ok === true && out.intent) {
    return { ok: true, masked: out.masked, intent: out.intent };
  }
  return { ok: false, code: 'forbidden' };
}

function rpcCode(row: Record<string, unknown>): string {
  return typeof row.code === 'string' && /^[a-z0-9_]{1,40}$/.test(row.code) ? row.code : 'error';
}

function rpcFail(err: unknown): Response {
  if (err instanceof RpcError && err.code) return json(200, { ok: false, code: err.code });
  return json(503, { ok: false, code: 'config' });
}

function prefsExpIso(claims: NlClaims): string {
  return new Date(claims.exp * 1000).toISOString();
}

function unsubExpArg(claims: NlClaims): string | null {
  return claims.purpose === 'unsub' ? null : prefsExpIso(claims);
}

export async function handle(req: Request, env: ManageEnv | null, deps: ManageDeps): Promise<Response> {
  const site = env?.siteUrl ?? siteUrl();
  if (!env) {
    deps.log('manage_config');
    return json(503, { ok: false, code: 'config' });
  }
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

  if (req.method === 'POST' && tokenQ) {
    const rawBody = await readCappedBytes(req, 1024);
    if (rawBody === null) return json(413, { error: 'too_large' }, extra);
    const ct = (req.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (!['application/x-www-form-urlencoded', 'multipart/form-data'].includes(ct)) {
      return json(400, { error: 'bad_body' }, extra);
    }
    let listVal: FormDataEntryValue | null = null;
    try {
      const replay = new Request(req.url, { method: 'POST', headers: req.headers, body: rawBody });
      const fd = await replay.formData();
      listVal = fd.get('List-Unsubscribe');
    } catch {
      return json(400, { error: 'bad_body' }, extra);
    }
    if (listVal !== 'One-Click') return json(400, { error: 'bad_body' }, extra);
    const nowS = Math.floor(deps.now().getTime() / 1000);
    const v = await verifyNl(env.ring, tokenQ, nowS, { allowExpired: true });
    if (!v.ok || (v.c.purpose !== 'unsub' && v.c.purpose !== 'prefs')) return json(403, { error: 'forbidden' }, extra);
    try {
      await deps.db.unsubscribe(v.c.publicId, v.c.version, null, false);
    } catch (e) {
      return rpcFail(e);
    }
    deps.log('one_click_ok');
    return new Response('', { status: 200, headers: extra });
  }

  const nowS = Math.floor(deps.now().getTime() / 1000);

  if (req.method === 'GET' || req.method === 'HEAD') {
    if (!originOk(req, site)) return json(403, { error: 'forbidden' }, extra);
    if (url.searchParams.get('op') !== 'peek') return json(403, { error: 'forbidden' }, extra);
    const auth = req.headers.get('Authorization');
    const parsed = await parseCred(auth, env.ring, nowS, false);
    if (!parsed.ok) {
      return parsed.code === 'expired'
        ? json(200, { ok: false, code: 'expired' }, extra)
        : json(403, { ok: false, code: 'forbidden' }, extra);
    }
    const cred = parsed;
    let out: Record<string, unknown>;
    try {
      if (cred.kind === 'challenge') {
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', b64urlToBytes(cred.raw)!));
        out = await deps.db.challengePeek(hash);
        out = mapPeek(out);
      } else if (cred.kind === 'prefs' && cred.claims) {
        out = mapPeek(await deps.db.getPrefs(cred.claims.publicId, cred.claims.version, prefsExpIso(cred.claims)), 'prefs');
      } else if (cred.kind === 'unsub' && cred.claims) {
        out = mapPeek(await deps.db.peekUnsub(cred.claims.publicId, cred.claims.version), 'unsub');
      } else if (cred.kind === 'undo') {
        out = mapPeek({}, 'undo');
      } else {
        return json(403, { ok: false, code: 'forbidden' }, extra);
      }
    } catch (e) {
      return rpcFail(e);
    }
    deps.log('peek_ok');
    const body = req.method === 'HEAD' ? null : JSON.stringify(out);
    return new Response(body, { status: 200, headers: { ...extra, 'Content-Type': 'application/json' } });
  }

  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' }, extra);
  if (!originOk(req, site)) return json(403, { error: 'forbidden' }, extra);

  const raw = await readCappedText(req, 1024);
  if (raw === null) return json(413, { error: 'too_large' }, extra);
  let body: { op?: string; prefs?: Record<string, boolean> };
  try {
    body = JSON.parse(raw) as { op?: string; prefs?: Record<string, boolean> };
  } catch {
    return json(400, { error: 'bad_body' }, extra);
  }
  const op = typeof body.op === 'string' ? body.op : '';
  const auth = req.headers.get('Authorization');
  const allowExpired = op === 'fresh_link';
  const parsed = await parseCred(auth, env.ring, nowS, allowExpired);
  if (!parsed.ok) {
    return parsed.code === 'expired'
      ? json(200, { ok: false, code: 'expired' }, extra)
      : json(403, { ok: false, code: 'forbidden' }, extra);
  }
  const cred = parsed;
  if (!MATRIX[cred.kind]?.has(op)) {
    deps.log('manage_forbidden', { calls: 0 });
    return json(403, { ok: false, code: 'forbidden' }, extra);
  }

  try {
    if (op === 'confirm' && cred.kind === 'challenge') {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', b64urlToBytes(cred.raw)!));
      const row = await deps.db.confirm(hash);
      if (row.ok !== true) return json(200, { ok: false, code: rpcCode(row) }, extra);
      const publicId = String(row.public_id);
      const version = Number(row.version);
      const prefsTok = await signNl(env.ring, { publicId, version, purpose: 'prefs', kid: env.ring.current, exp: nowS + PREFS_TTL_S });
      deps.log('manage_ok');
      const okBody: Record<string, unknown> = { ok: true, prefs_token: prefsTok };
      if (row.already === true) okBody.already = true;
      return json(200, okBody, extra);
    }
    const claims = cred.claims;
    if (!claims) return json(403, { ok: false, code: 'forbidden' }, extra);

    if (op === 'get_prefs' || op === 'set_prefs' || op === 'pause') {
      const exp = prefsExpIso(claims);
      const row = op === 'get_prefs' ? await deps.db.getPrefs(claims.publicId, claims.version, exp)
        : op === 'set_prefs' ? await deps.db.setPrefs(claims.publicId, claims.version, exp, body.prefs ?? {})
          : await deps.db.pause(claims.publicId, claims.version, exp, 4);
      deps.log('manage_ok');
      return json(200, mapPeek(row, 'prefs'), extra);
    }
    if (op === 'unsubscribe') {
      const row = await deps.db.unsubscribe(claims.publicId, claims.version, unsubExpArg(claims), true);
      if (row.ok !== true) return json(200, { ok: false, code: rpcCode(row) }, extra);
      let undoToken: string | null = null;
      const nonce = row.undo_nonce;
      const undoExp = row.undo_expires_at;
      if (typeof nonce === 'string' && typeof undoExp === 'string') {
        const expS = Math.floor(new Date(undoExp).getTime() / 1000);
        undoToken = await signNl(env.ring, {
          publicId: claims.publicId, version: claims.version, purpose: 'undo', kid: env.ring.current, exp: expS, nonce,
        });
      }
      deps.log('manage_ok');
      return json(200, { ok: true, undo_token: undoToken }, extra);
    }
    if (op === 'undo' && cred.kind === 'undo' && claims.nonce) {
      const row = await deps.db.undo(claims.publicId, claims.version, claims.nonce);
      if (row.ok !== true) return json(200, { ok: false, code: rpcCode(row) }, extra);
      const prefsTok = await signNl(env.ring, {
        publicId: claims.publicId, version: claims.version, purpose: 'prefs', kid: env.ring.current, exp: nowS + PREFS_TTL_S,
      });
      deps.log('manage_ok');
      return json(200, { ok: true, prefs_token: prefsTok }, extra);
    }
    if (op === 'delete') {
      const row = await deps.db.delete(claims.publicId, claims.version, prefsExpIso(claims));
      deps.log('manage_ok');
      return json(200, row.ok === true ? { ok: true } : { ok: false, code: rpcCode(row) }, extra);
    }
    if (op === 'fresh_link') {
      const cip = canonicalClientIp(req.headers.get('x-forwarded-for') ?? '');
      const ip = cip && env.ipKey ? await ipKeyHmac(env.ipKey, cip) : null;
      const row = await deps.db.freshLink(claims.publicId, claims.version, ip);
      if (row.act !== 'fresh_link') {
        deps.log('manage_ok');
        return json(200, { ok: true }, extra);
      }
      const mailEnv: NlMailEnv = { siteUrl: env.siteUrl, nlFrom: env.nlFrom, nlReplyTo: env.nlReplyTo };
      // {ok:true} always after a valid signature (§16.6 item 2): a fill failure is logged as a code only.
      try {
        await fillAlreadyOutbox(mailEnv, env.ring, deps.db, row, String(row.email), nowS, true);
      } catch {
        deps.log('manage_fill_fail');
        return json(200, { ok: true }, extra);
      }
      deps.log('manage_ok');
      return json(200, { ok: true }, extra);
    }
  } catch (e) {
    return rpcFail(e);
  }
  return json(403, { ok: false, code: 'forbidden' }, extra);
}

function originOk(req: Request, site: string): boolean {
  return (req.headers.get('Origin') ?? '') === site;
}

export function readManageEnv(): ManageEnv | null {
  const ring = loadRing(Deno.env.get('NL_HMAC_KEYS'));
  if (!ring) return null;
  return {
    siteUrl: siteUrl(),
    ring,
    nlFrom: Deno.env.get('NL_FROM') ?? 'TruckeeVibes <picks@mail.truckeevibes.com>',
    nlReplyTo: Deno.env.get('NL_REPLY_TO') ?? 'hello@truckeevibes.com',
    ipKey: decodeIpKeyB64(Deno.env.get('NL_IP_KEY') ?? undefined),
  };
}

export function buildManageProd(sb: ReturnType<typeof serviceClient>) {
  const env = readManageEnv();
  if (!sb || !env) return null;
  return {
    env,
    deps: {
      now: () => new Date(),
      log: (c: string, n?: Record<string, number>) => nlLog(c, n),
      db: newsletterDb(sb),
    } satisfies ManageDeps,
  };
}

if (import.meta.main) {
  const sb = serviceClient(Deno.env.get('SUPABASE_URL') ?? '');
  const built = buildManageProd(sb);
  Deno.serve((req) => {
    if (!built) return Promise.resolve(json(503, { ok: false, code: 'config' }));
    return handle(req, built.env, built.deps);
  });
}