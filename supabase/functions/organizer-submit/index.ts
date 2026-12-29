// POST organizer-submit (`.intake-sql-contract.md` → svc_submission_create).
import { type SubmissionCreateOut, type SubmissionDb, serviceClient, submissionDb } from '../_shared/db.ts';
import { json, siteUrl } from '../_shared/http.ts';
import { canonicalClientIp, decodeIpKeyB64, ipKeyHmac } from '../_shared/nlIp.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { readCappedText } from '../_shared/readCapped.ts';
import { allowedOrigins, intakeCors, originAllowed } from '../_shared/submissionOrigin.ts';
import { ipKeyHex, storageObjectKey, SUBMISSION_TERMS_VERSION } from '../_shared/submissionRpc.ts';
import { turnstileHostnames, turnstileOk } from '../_shared/submissionTurnstile.ts';
import { honeypotTripped, intakeHasMedia, parseIntake, type IntakeBody } from '../_shared/submissionValidate.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.117.3';

export const MAX_BODY = 32_768;
const BUCKET = 'submission-uploads';

export interface SubmitEnv {
  turnstileSecret: string;
  ipKey: Uint8Array<ArrayBuffer> | null;
  termsVersion: string;
  allowed: Set<string>;
  turnstileHosts: Set<string>;
}

export interface SubmitDeps {
  fetch: typeof fetch;
  log(code: string, counts?: Record<string, number>): void;
  db: SubmissionDb;
  storage: Pick<SupabaseClient['storage'], 'from'>;
}

/** First non-empty value. The last name of each list is the one production already holds for the newsletter form. */
function firstEnv(...names: string[]): string | undefined {
  for (const n of names) {
    const v = Deno.env.get(n);
    if (v) return v;
  }
  return undefined;
}

export function readEnv(): SubmitEnv | null {
  const turnstileSecret = firstEnv('TURNSTILE_SECRET', 'SUPABASE_AUTH_CAPTCHA_SECRET', 'TURNSTILE_SECRET_KEY');
  if (!turnstileSecret) return null;
  const site = siteUrl();
  return {
    turnstileSecret,
    ipKey: decodeIpKeyB64(firstEnv('SUBMISSION_IP_KEY_HMAC', 'NL_IP_KEY_HMAC', 'NL_IP_KEY')),
    termsVersion: SUBMISSION_TERMS_VERSION,
    allowed: allowedOrigins(),
    turnstileHosts: turnstileHostnames(site),
  };
}

function rpcBody(b: IntakeBody, ip: Uint8Array<ArrayBuffer> | null, termsVersion: string): Record<string, unknown> {
  const { turnstile_token: _t, website: _w, media, refresh_uploads, ...rest } = b;
  const out: Record<string, unknown> = { ...rest, renew_existing: true, terms_version: termsVersion };
  if (refresh_uploads) out.refresh_uploads = true;
  if (ip) out.ip_key = ipKeyHex(ip);
  if (media?.length) {
    out.media = media.map((m, i) => ({
      slot: i + 1,
      name: m.name,
      mime: m.type,
      bytes: m.size,
    }));
  }
  return out;
}

export async function handle(req: Request, env: SubmitEnv | null, deps: SubmitDeps): Promise<Response> {
  const allowed = env?.allowed ?? allowedOrigins();
  if (req.method === 'OPTIONS') {
    const origin = req.headers.get('Origin') ?? '';
    const cors = intakeCors(origin, allowed);
    if (!cors) return new Response(null, { status: 204 });
    return new Response(null, {
      status: 204,
      headers: { ...cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info', 'Access-Control-Max-Age': '600' },
    });
  }
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!env) { deps.log('submit_config'); return json(503, { error: 'unavailable' }); }

  const origin = req.headers.get('Origin') ?? '';
  const cors = intakeCors(origin, allowed);
  const withCors = (r: Response) => {
    if (cors) for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
    r.headers.set('Cache-Control', 'no-store');
    return r;
  };
  if (!originAllowed(origin, allowed)) { deps.log('submit_forbidden'); return withCors(json(403, { error: 'forbidden' })); }
  if ((req.headers.get('content-type') ?? '').split(';')[0]?.trim() !== 'application/json') {
    return withCors(json(400, { error: 'bad_body' }));
  }

  const raw = await readCappedText(req, MAX_BODY);
  if (raw === null) return withCors(json(413, { error: 'too_large' }));
  const parsed = parseIntake(raw);
  if (!parsed) return withCors(json(400, { error: 'bad_body' }));

  if (honeypotTripped(parsed)) {
    deps.log('submit_honeypot');
    return withCors(json(201, { submission_id: crypto.randomUUID(), status: 'pending' }));
  }

  if (
    !(await turnstileOk(env.turnstileSecret, parsed.turnstile_token, 'submit', deps.fetch, env.turnstileHosts))
  ) {
    deps.log('turnstile_fail');
    return withCors(json(400, { error: 'captcha' }));
  }

  if (intakeHasMedia(parsed) && parsed.site_rights !== true) {
    return withCors(json(400, { error: 'site_rights_required' }));
  }

  const cip = canonicalClientIp(req.headers.get('x-forwarded-for') ?? '');
  const ip = cip && env.ipKey ? await ipKeyHmac(env.ipKey, cip) : null;
  if (!ip) { deps.log('submit_no_ip'); return withCors(json(503, { error: 'unavailable' })); }

  let created: SubmissionCreateOut;
  try {
    created = await deps.db.create(rpcBody(parsed, ip, env.termsVersion));
  } catch {
    deps.log('submit_rpc');
    return withCors(json(503, { error: 'unavailable' }));
  }

  if (!created.ok) {
    deps.log('submit_refused', { n: 1 });
    const code = created.code;
    if (code === 'rate_limited' || code === 'global_cap' || code === 'pending_cap') return withCors(json(429, { error: code }));
    return withCors(json(400, { error: code }));
  }

  const out: Record<string, unknown> = { submission_id: created.submission_id, status: created.status };
  if (created.replay) out.replay = true;
  if (created.finalize_token) out.finalize_token = created.finalize_token;
  if (created.status === 'uploading' && created.uploads?.length) {
    const signed: { path: string; token: string }[] = [];
    for (const u of created.uploads) {
      const key = storageObjectKey(u.path);
      const { data, error } = await deps.storage.from(BUCKET).createSignedUploadUrl(key);
      if (error || !data?.token) { deps.log('submit_sign'); return withCors(json(503, { error: 'unavailable' })); }
      signed.push({ path: key, token: data.token });
    }
    out.uploads = signed;
  }

  deps.log('submit_ok');
  return withCors(json(201, out));
}

if (import.meta.main) {
  const env = readEnv();
  const sb = serviceClient(Deno.env.get('SUPABASE_URL') ?? '');
  Deno.serve((req) => {
    if (!sb) return Promise.resolve(json(503, { error: 'unavailable' }));
    return handle(req, env, { fetch, log: (c, n) => nlLog(c, n), db: submissionDb(sb), storage: sb.storage });
  });
}