// newsletter-subscribe (Spec §4.2). Public POST with Turnstile; always 202 {ok:true}.
import { buildNlEmail, renderAlready, renderConfirm } from '../_shared/nlEmail.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { serializePayload } from '../_shared/nlSend.ts';
import { PREFS_TTL_S, signNl, type KeyRing } from '../_shared/nlToken.ts';
import { json, siteUrl, timingSafeEqual } from '../_shared/http.ts';

export interface SubscribeEnv {
  siteUrl: string; turnstileSecret: string; ring: KeyRing | null; ipKey: string;
  nlFrom: string; nlReplyTo: string;
}

export interface SubscribeDb {
  subscribe(email: string, prefs: Record<string, boolean>, source: string, ipKey: Uint8Array<ArrayBuffer> | null, secretHash: Uint8Array<ArrayBuffer>): Promise<Record<string, unknown>>;
  outboxFill(outbox: string, payloadText: string): Promise<boolean>;
}

export interface SubscribeDeps {
  now(): Date;
  fetch: typeof fetch;
  log(code: string, counts?: Record<string, number>): void;
  db: SubscribeDb;
  randomBytes(n: number): Uint8Array<ArrayBuffer>;
  sha256(b: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
}

const MAX_BODY = 2048;
const SOURCES = new Set(['sheet', 'footer', 'banner']);
const enc = new TextEncoder();

function cors(site: string, extra?: Record<string, string>): Record<string, string> {
  return { 'Access-Control-Allow-Origin': site, 'Vary': 'Origin', ...extra };
}

async function readCapped(req: Request, cap: number): Promise<string | null> {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > cap) return null;
  const buf = await req.arrayBuffer();
  if (buf.byteLength > cap) return null;
  return new TextDecoder().decode(buf);
}

function canonicalIp(raw: string): string | null {
  const first = raw.split(',')[0]?.trim() ?? '';
  if (!first) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(first)) return first;
  if (first.includes(':')) return first.toLowerCase();
  return null;
}

async function ipKey(secret: string, req: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  const ip = canonicalIp(req.headers.get('x-forwarded-for') ?? '');
  if (!ip) return null;
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(ip)));
}

function b64urlSecret(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function turnstileOk(secret: string, token: string, doFetch: typeof fetch): Promise<boolean> {
  const idem = crypto.randomUUID();
  const body = new URLSearchParams({ secret, response: token, idempotency_key: idem });
  let res: Response;
  try {
    res = await doFetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
    });
  } catch { return false; }
  try {
    const j = await res.json() as { success?: boolean; hostname?: string; action?: string };
    return j.success === true &&
      (j.hostname === 'truckeevibes.com' || j.hostname === 'www.truckeevibes.com') &&
      j.action === 'subscribe';
  } catch { return false; }
}

function parseBody(raw: string | null): { email: string; turnstile: string; source: string; prefs: Record<string, boolean> } | null {
  if (!raw) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.email !== 'string' || typeof o.turnstile !== 'string' || typeof o.source !== 'string') return null;
  if (o.prefs !== undefined && (typeof o.prefs !== 'object' || o.prefs === null || Array.isArray(o.prefs))) return null;
  const prefs: Record<string, boolean> = {};
  if (o.prefs) {
    for (const [k, val] of Object.entries(o.prefs as Record<string, unknown>)) {
      if ((k !== 'weekly' && k !== 'monthly') || typeof val !== 'boolean') return null;
      prefs[k] = val;
    }
  }
  return { email: o.email, turnstile: o.turnstile, source: o.source, prefs };
}

async function fillOutbox(
  env: SubscribeEnv, ring: KeyRing, deps: SubscribeDeps, row: Record<string, unknown>, secret: Uint8Array<ArrayBuffer>, toEmail: string,
): Promise<void> {
  const outbox = String(row.outbox);
  const nowS = Math.floor(deps.now().getTime() / 1000);
  if (row.act === 'confirm') {
    const intent = (row.intent as { prefs?: { weekly?: boolean; monthly?: boolean } })?.prefs ?? {};
    const rendered = renderConfirm({
      masked: String(row.masked),
      secretB64: b64urlSecret(secret),
      intent: { weekly: intent.weekly !== false, monthly: intent.monthly !== false },
      site: env.siteUrl,
    });
    const mail = buildNlEmail(rendered, toEmail, env.nlFrom, env.nlReplyTo, `ob:${outbox}`);
    await deps.db.outboxFill(outbox, serializePayload(mail));
    return;
  }
  if (row.act === 'already') {
    const publicId = String(row.public_id);
    const version = Number(row.version);
    const prefsTok = await signNl(ring, { publicId, version, purpose: 'prefs', kid: ring.current, exp: nowS + PREFS_TTL_S });
    const unsubTok = await signNl(ring, { publicId, version, purpose: 'unsub', kid: ring.current, exp: 0 });
    const rendered = renderAlready({ prefsToken: prefsTok, unsubToken: unsubTok, site: env.siteUrl, fresh: false });
    const email = typeof row.email === 'string' ? row.email : String(row.masked);
    const mail = buildNlEmail(rendered, email, env.nlFrom, env.nlReplyTo, `ob:${outbox}`);
    await deps.db.outboxFill(outbox, serializePayload(mail));
  }
}

export async function handle(req: Request, env: SubscribeEnv | null, deps: SubscribeDeps): Promise<Response> {
  const site = env?.siteUrl ?? siteUrl();
  if (req.method === 'OPTIONS') {
    const origin = req.headers.get('Origin') ?? '';
    if (origin === site) {
      return new Response(null, {
        status: 204,
        headers: { ...cors(site), 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Max-Age': '600' },
      });
    }
    return new Response(null, { status: 204 });
  }
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  const origin = req.headers.get('Origin') ?? '';
  const withCors = (r: Response) => {
    if (origin === site) {
      for (const [k, v] of Object.entries(cors(site))) r.headers.set(k, v);
    }
    r.headers.set('Cache-Control', 'no-store');
    return r;
  };
  if (origin !== site) { deps.log('subscribe_forbidden'); return withCors(json(403, { error: 'forbidden' })); }
  if (!env?.ring) { deps.log('subscribe_config'); return withCors(json(202, { ok: true })); }

  const raw = await readCapped(req, MAX_BODY);
  if (raw === null) { deps.log('subscribe_too_large'); return withCors(json(413, { error: 'too_large' })); }
  const parsed = parseBody(raw);
  if (!parsed || !SOURCES.has(parsed.source)) { deps.log('subscribe_shape'); return withCors(json(202, { ok: true })); }

  const ct = (req.headers.get('content-type') ?? '').split(';')[0]?.trim();
  if (ct !== 'application/json') { deps.log('subscribe_shape'); return withCors(json(202, { ok: true })); }

  if (!(await turnstileOk(env.turnstileSecret, parsed.turnstile, deps.fetch))) {
    deps.log('turnstile_fail');
    return withCors(json(202, { ok: true }));
  }

  const secret = deps.randomBytes(32);
  const secretHash = await deps.sha256(secret);
  const ip = await ipKey(env.ipKey, req);

  let row: Record<string, unknown>;
  try {
    row = await deps.db.subscribe(parsed.email, parsed.prefs, parsed.source, ip, secretHash) as Record<string, unknown>;
  } catch {
    deps.log('subscribe_rpc_fail');
    return withCors(json(202, { ok: true }));
  }

  if (row.act === 'confirm' || row.act === 'already') {
    try { await fillOutbox(env, env.ring, deps, row, secret, parsed.email); } catch { deps.log('subscribe_fill_fail'); }
  } else {
    deps.log('subscribe_none');
  }
  deps.log('subscribe_ok');
  return withCors(json(202, { ok: true }));
}

export function readEnv(): SubscribeEnv | null {
  const turnstileSecret = Deno.env.get('TURNSTILE_SECRET_KEY');
  const ipKey = Deno.env.get('NL_IP_KEY');
  const ringRaw = Deno.env.get('NL_HMAC_KEYS');
  if (!turnstileSecret || !ipKey) return null;
  const ring = (() => {
    try {
      const p = JSON.parse(ringRaw ?? '') as { current: string; keys: Record<string, string> };
      const keys: Record<string, Uint8Array<ArrayBuffer>> = {};
      for (const [k, b64] of Object.entries(p.keys)) {
        const bin = atob(b64);
        const buf = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
        keys[k] = buf;
      }
      return { current: p.current, keys };
    } catch { return null; }
  })();
  if (!ring) return null;
  return {
    siteUrl: siteUrl(),
    turnstileSecret,
    ring,
    ipKey,
    nlFrom: Deno.env.get('NL_FROM') ?? 'TruckeeVibes <picks@example.test>',
    nlReplyTo: Deno.env.get('NL_REPLY_TO') ?? 'hello@example.test',
  };
}

if (import.meta.main) {
  const env = readEnv();
  Deno.serve((req) => handle(req, env, {
    now: () => new Date(),
    fetch,
    log: (c, n) => nlLog(c, n),
    db: { subscribe: async () => ({ act: 'none' }), outboxFill: async () => false },
    randomBytes: (n) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return b; },
    sha256: async (b) => new Uint8Array(await crypto.subtle.digest('SHA-256', b)),
  }));
}