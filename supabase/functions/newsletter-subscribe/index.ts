// newsletter-subscribe (Spec §4.2). Public POST with Turnstile; always 202 {ok:true} except 503 when misconfigured.
import { newsletterDb, serviceClient } from '../_shared/db.ts';
import { canonicalClientIp, decodeIpKeyB64, ipKeyHmac } from '../_shared/nlIp.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { fillConfirmOutbox, fillAlreadyOutbox, type NlMailEnv } from '../_shared/nlOutbox.ts';
import { loadRing, type KeyRing } from '../_shared/nlToken.ts';
import { readCappedText } from '../_shared/readCapped.ts';
import { json, siteUrl, timingSafeEqual } from '../_shared/http.ts';

export interface SubscribeEnv {
  siteUrl: string; turnstileSecret: string; ring: KeyRing; ipKey: Uint8Array<ArrayBuffer> | null;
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

function cors(site: string, extra?: Record<string, string>): Record<string, string> {
  return { 'Access-Control-Allow-Origin': site, 'Vary': 'Origin', ...extra };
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
  const email = o.email.toLowerCase().trim();
  if (!email) return null;
  return { email, turnstile: o.turnstile, source: o.source, prefs };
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
  if (!env) {
    deps.log('subscribe_config');
    return json(503, { ok: false, code: 'config' });
  }
  const origin = req.headers.get('Origin') ?? '';
  const withCors = (r: Response) => {
    if (origin === site) {
      for (const [k, v] of Object.entries(cors(site))) r.headers.set(k, v);
    }
    r.headers.set('Cache-Control', 'no-store');
    return r;
  };
  if (origin !== site) { deps.log('subscribe_forbidden'); return withCors(json(403, { error: 'forbidden' })); }

  const raw = await readCappedText(req, MAX_BODY);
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
  const cip = canonicalClientIp(req.headers.get('x-forwarded-for') ?? '');
  const ip = cip && env.ipKey ? await ipKeyHmac(env.ipKey, cip) : null;

  let row: Record<string, unknown>;
  try {
    row = await deps.db.subscribe(parsed.email, parsed.prefs, parsed.source, ip, secretHash) as Record<string, unknown>;
  } catch {
    deps.log('subscribe_rpc_fail');
    return withCors(json(202, { ok: true }));
  }

  const mailEnv: NlMailEnv = { siteUrl: env.siteUrl, nlFrom: env.nlFrom, nlReplyTo: env.nlReplyTo };
  const nowS = Math.floor(deps.now().getTime() / 1000);
  if (row.act === 'confirm') {
    try { await fillConfirmOutbox(mailEnv, env.ring, deps.db, row, secret, parsed.email); } catch { deps.log('subscribe_fill_fail'); }
  } else if (row.act === 'already') {
    try { await fillAlreadyOutbox(mailEnv, env.ring, deps.db, row, parsed.email, nowS, false); } catch { deps.log('subscribe_fill_fail'); }
  } else {
    deps.log('subscribe_none');
  }
  deps.log('subscribe_ok');
  return withCors(json(202, { ok: true }));
}

export function readSubscribeEnv(): SubscribeEnv | null {
  const turnstileSecret = Deno.env.get('TURNSTILE_SECRET_KEY');
  const ring = loadRing(Deno.env.get('NL_HMAC_KEYS'));
  if (!turnstileSecret || !ring) return null;
  return {
    siteUrl: siteUrl(),
    turnstileSecret,
    ring,
    ipKey: decodeIpKeyB64(Deno.env.get('NL_IP_KEY') ?? undefined),
    nlFrom: Deno.env.get('NL_FROM') ?? 'TruckeeVibes <picks@mail.truckeevibes.com>',
    nlReplyTo: Deno.env.get('NL_REPLY_TO') ?? 'hello@truckeevibes.com',
  };
}

/** Production deps for tests (Amendment N1b-1 §1). */
export function buildSubscribeProd(sb: ReturnType<typeof serviceClient>): { env: SubscribeEnv | null; deps: Omit<SubscribeDeps, 'db'> & { db: SubscribeDb } } | null {
  if (!sb) return null;
  const env = readSubscribeEnv();
  if (!env) return null;
  return {
    env,
    deps: {
      now: () => new Date(),
      fetch,
      log: (c, n) => nlLog(c, n),
      db: newsletterDb(sb),
      randomBytes: (n) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return b; },
      sha256: async (b) => new Uint8Array(await crypto.subtle.digest('SHA-256', b)),
    },
  };
}

if (import.meta.main) {
  const env = readSubscribeEnv();
  const url = Deno.env.get('SUPABASE_URL') ?? '';
  const sb = serviceClient(url);
  const built = sb ? buildSubscribeProd(sb) : null;
  Deno.serve((req) => {
    if (!built?.env) return Promise.resolve(json(503, { ok: false, code: 'config' }));
    return handle(req, built.env, built.deps);
  });
}