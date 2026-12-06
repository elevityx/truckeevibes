// newsletter-events: Resend webhooks (Spec §4.4).
import { newsletterDb, serviceClient, takedownEventsDb } from '../_shared/db.ts';
import { json } from '../_shared/http.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { readCappedBytes } from '../_shared/readCapped.ts';
import { tdRefOf, validNlRef, validTdRef, verifySvix } from '../_shared/svixVerify.ts';

const TYPES = new Set(['email.sent', 'email.delivered', 'email.bounced', 'email.complained', 'email.delivery_delayed']);
const MAX = 64 * 1024;
const enc = new TextEncoder();

export interface EventsEnv { webhookSecret: string }
export interface EventsDb {
  providerEvent(args: {
    p_svix_id: string; p_type: string; p_bounce_kind: string | null; p_email_hashes: string[];
    p_provider_id: string | null; p_send_ref: string | null;
  }): Promise<'new' | 'dup'>;
  /** Takedown T3: a webhook about a takedown note (tag td_ref). Never reaches the newsletter tables. */
  takedownAckEvent(args: { p_svix_id: string; p_type: string; p_ref: string; p_bounce_kind: string | null }): Promise<string>;
}

export interface EventsDeps {
  now(): Date;
  log(code: string, counts?: Record<string, number>): void;
  db: EventsDb;
}

async function sha256Email(v: string): Promise<string> {
  const email = v.toLowerCase().trim();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(email)));
  return '\\x' + [...digest].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export async function handle(req: Request, env: EventsEnv | null, deps: EventsDeps): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!env?.webhookSecret) { deps.log('events_config'); return json(503, { ok: false, code: 'config' }); }
  const buf = await readCappedBytes(req, MAX);
  if (buf === null) { deps.log('events_too_large'); return json(413, { error: 'too_large' }); }
  const body = new TextDecoder().decode(buf);
  const hdrs = {
    'svix-id': req.headers.get('svix-id') ?? '',
    'svix-timestamp': req.headers.get('svix-timestamp') ?? '',
    'svix-signature': req.headers.get('svix-signature') ?? '',
  };
  const ok = await verifySvix(env.webhookSecret, body, hdrs, deps.now().getTime());
  if (!ok) {
    deps.log('events_bad_sig');
    return json(401, { error: 'unauthorized' });
  }
  let payload: { type?: string; data?: Record<string, unknown> };
  try { payload = JSON.parse(body); } catch { return json(400, { error: 'bad_body' }); }
  const type = payload.type ?? '';
  if (!TYPES.has(type)) { deps.log('events_ignored'); return json(200, { ok: true }); }
  const data = payload.data ?? {};
  const toRaw = data.to;
  const list = Array.isArray(toRaw) ? toRaw : [toRaw];
  const hashes: string[] = [];
  for (const item of list) if (typeof item === 'string') hashes.push(await sha256Email(item));
  let bounce: string | null = null;
  const bt = (data.bounce as { type?: string } | undefined)?.type;
  if (bt === 'Permanent') bounce = 'permanent';
  else if (bt === 'Transient') bounce = 'transient';
  else if (bt || type === 'email.bounced') bounce = 'undetermined';
  // Takedown note events (§P-9): ANY td_ref key keeps the event away from svc_nl_provider_event, valid or not.
  const td = tdRefOf(data.tags);
  if (td.present) {
    const ref = validTdRef(td.ref);
    if (!ref) { deps.log('events_td_ignored'); return json(200, { ok: true }); }
    try {
      await deps.db.takedownAckEvent({ p_svix_id: hdrs['svix-id'], p_type: type, p_ref: ref, p_bounce_kind: bounce });
      deps.log('events_td_applied');
      return json(200, { ok: true });
    } catch {
      deps.log('events_rpc_fail');
      return json(500, { error: 'unavailable' });
    }
  }
  const providerId = typeof data.email_id === 'string' ? data.email_id : null;
  const tags = data.tags as { nl_ref?: string } | undefined;
  const sendRef = validNlRef(tags?.nl_ref);
  try {
    const r = await deps.db.providerEvent({
      p_svix_id: hdrs['svix-id'], p_type: type, p_bounce_kind: bounce, p_email_hashes: hashes,
      p_provider_id: providerId, p_send_ref: sendRef,
    });
    deps.log('events_applied', { n: r === 'new' ? 1 : 0 });
    return json(200, { ok: true });
  } catch {
    deps.log('events_rpc_fail');
    return json(500, { error: 'unavailable' });
  }
}

export function readEventsEnv(): EventsEnv | null {
  const webhookSecret = Deno.env.get('RESEND_WEBHOOK_SECRET');
  if (!webhookSecret) return null;
  return { webhookSecret };
}

export function buildEventsProd(sb: ReturnType<typeof serviceClient>) {
  const env = readEventsEnv();
  if (!sb || !env) return null;
  return {
    env,
    deps: {
      now: () => new Date(),
      log: (c: string, n?: Record<string, number>) => nlLog(c, n),
      db: { ...newsletterDb(sb), ...takedownEventsDb(sb) },
    } satisfies EventsDeps,
  };
}

if (import.meta.main) {
  const sb = serviceClient(Deno.env.get('SUPABASE_URL') ?? '');
  const built = buildEventsProd(sb);
  Deno.serve((req) => {
    if (!built) return Promise.resolve(json(503, { ok: false, code: 'config' }));
    return handle(req, built.env, built.deps);
  });
}