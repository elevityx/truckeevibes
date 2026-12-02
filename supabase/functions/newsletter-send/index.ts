// newsletter-send worker (Spec §4.5 N1 outbox; §7.3 N3 issue sending after the outbox in the same invocation).
import { type IssueClaimRow, type IssueDueRow, newsletterDb, serviceClient } from '../_shared/db.ts';
import { json, siteUrl, timingSafeEqual } from '../_shared/http.ts';
import { assertContentGate, buildNlEmail, type IssueView, renderIssue } from '../_shared/nlEmail.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { sendOnce, serializePayload } from '../_shared/nlSend.ts';
import { type KeyRing, loadRing, PREFS_TTL_S, signNl } from '../_shared/nlToken.ts';

export const NL_SEND_RATE_PER_S = 2;

/** Issue rendering config (N3). Without it the worker sends outbox mail only. */
export interface IssueEnv { ring: KeyRing; siteUrl: string; fnHost: string; nlFrom: string; nlReplyTo: string }
export interface SendEnv { cronSecret: string; resendKey: string; issue?: IssueEnv }
export type ProdSendEnv = SendEnv & { issue: IssueEnv };

export interface SendDb {
  workerBegin(worker: string): Promise<boolean>;
  outboxClaim(worker: string, limit: number): Promise<{ id: string; payload_text: string }[]>;
  prepare(ref: string, worker: string): Promise<{ go: boolean; code?: string }>;
  mark(ref: string, worker: string, result: string, providerId: string | null, error: string | null, retryAfterS?: number): Promise<void>;
  release(worker: string): Promise<number>;
  // N3 (§7.2); optional so an outbox-only fake stays valid
  issueDue?(): Promise<IssueDueRow[]>;
  materialize?(issue: string, site: string): Promise<{ rows: number; view: IssueView | null }>;
  issueClaim?(issue: string, worker: string, limit: number): Promise<IssueClaimRow[]>;
  storePayload?(ref: string, worker: string, payloadText: string, gateHash: Uint8Array): Promise<boolean>;
  issueSkip?(issue: string, reason: string): Promise<void>;
  issueFinalize?(issue: string): Promise<unknown>;
}

export interface SendDeps {
  now(): Date;
  fetch: typeof fetch;
  log(code: string, counts?: Record<string, number>): void;
  workerId: string;
  stopAfterPrepare?: boolean;
  sendRatePerS?: number;
  db: SendDb;
  sleep(ms: number): Promise<void>;
}

const BUDGET_MS = 45_000;
const enc = new TextEncoder();

export async function handle(req: Request, env: SendEnv | null, deps: SendDeps): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!env?.cronSecret || !env.resendKey) {
    deps.log('send_config');
    return json(503, { ok: false, code: 'config' });
  }
  const auth = req.headers.get('authorization') ?? '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!bearer || !timingSafeEqual(bearer, env.cronSecret)) {
    deps.log('send_unauthorized');
    return json(401, { error: 'unauthorized' });
  }
  if (!(await deps.db.workerBegin(deps.workerId))) {
    deps.log('send_busy');
    return json(200, { ok: true, skipped: 'busy' });
  }

  const start = deps.now().getTime();
  const rate = deps.sendRatePerS ?? NL_SEND_RATE_PER_S;
  const gapMs = 1000 / rate;
  const remaining = () => BUDGET_MS - (deps.now().getTime() - start);
  const claimLimit = (rem: number) => Math.max(1, Math.floor((rem - 12_000) * rate * 0.6 / 1000));
  const done = () => json(200, { ok: true });

  const bail = async () => {
    await deps.db.release(deps.workerId);
    deps.log('send_release', { n: 1 });
  };

  // One provider attempt for a row whose exact payload text is known (outbox text or a stored issue payload).
  // 'skip' = prepare said no; 'sent' = a call was made; 'exit' = the invocation must end now.
  const attempt = async (ref: string, payloadText: string): Promise<'skip' | 'sent' | 'exit'> => {
    const prep = await deps.db.prepare(ref, deps.workerId);
    if (!prep.go) return 'skip';
    if (deps.stopAfterPrepare) {
      deps.log('send_stop_after_prepare');
      return 'exit';
    }
    if (remaining() < 11_000) {
      await bail();
      deps.log('send_too_late');
      return 'exit';
    }
    const sent = await sendOnce(env.resendKey, ref, payloadText, { fetch: deps.fetch });
    if (sent.ok) {
      await deps.db.mark(ref, deps.workerId, 'sent', sent.id, null);
      deps.log('send_sent', { n: 1 });
    } else if (sent.kind === 'rate_limited') {
      await deps.db.mark(ref, deps.workerId, 'rate_limited', null, sent.code, sent.retryAfterS);
      deps.log('send_rate_limited', { n: 1 });
    } else if (sent.kind === 'ambiguous') {
      await deps.db.mark(ref, deps.workerId, 'ambiguous', null, sent.code);
      deps.log('send_ambiguous', { n: 1 });
    } else {
      await deps.db.mark(ref, deps.workerId, 'failed', null, sent.code);
      deps.log('send_failed', { n: 1 });
    }
    // No further call fits after a pacing wait: release and exit (no wait, no new batch).
    if (remaining() < 12_000 + gapMs) {
      await bail();
      deps.log('send_done');
      return 'exit';
    }
    await deps.sleep(gapMs);
    return 'sent';
  };

  // ---- outbox (N1, §4.5)
  for (;;) {
    const rem = remaining();
    if (rem < 12_000) {
      await bail();
      deps.log('send_done');
      return done();
    }
    if (!(await deps.db.workerBegin(deps.workerId))) {
      await bail();
      deps.log('send_lost_lease');
      return done();
    }
    const rows = await deps.db.outboxClaim(deps.workerId, claimLimit(rem));
    if (rows.length === 0) break;
    let sentAny = false;
    for (const row of rows) {
      if (remaining() < 12_000) { await bail(); return done(); }
      const res = await attempt(`ob:${row.id}`, row.payload_text);
      if (res === 'exit') return done();
      if (res === 'sent') sentAny = true;
    }
    if (!sentAny) break;
  }

  // ---- issues (N3, §7.3): worklist and frozen view through the RPCs only; never a table or event read
  const db = deps.db;
  const ie = env.issue;
  if (ie && db.issueDue && db.materialize && db.issueClaim && db.storePayload && db.issueSkip && db.issueFinalize) {
    const due = await db.issueDue();
    if (due.length > 0) deps.log('send_issue_due', { n: due.length });
    for (const d of due) {
      if (remaining() < 12_000) {
        await bail();
        deps.log('send_done');
        return done();
      }
      if (d.past_cutoff) {
        await db.issueFinalize(d.issue_id);
        deps.log('send_issue_finalize');
        continue;
      }
      let view = d.view;
      if (d.status === 'locked') {
        const m = await db.materialize(d.issue_id, ie.siteUrl);   // site-class pick links use the same origin as every other link
        if (!m.rows || !m.view) {
          deps.log('send_issue_none');
          continue;
        }
        deps.log('send_issue_materialized', { n: m.rows });
        view = m.view;
      }
      if (!view) continue;
      let gateFailed = false;
      for (;;) {
        const rem = remaining();
        if (rem < 12_000) {
          await bail();
          deps.log('send_done');
          return done();
        }
        if (!(await db.workerBegin(deps.workerId))) {
          await bail();
          deps.log('send_lost_lease');
          return done();
        }
        const rows = await db.issueClaim(d.issue_id, deps.workerId, claimLimit(rem));
        if (rows.length === 0) break;
        let wentAny = false;
        for (const row of rows) {
          if (remaining() < 12_000) { await bail(); return done(); }
          const ref = `nl:${row.id}`;
          let text = row.payload_text;
          if (text === null || text === undefined) {
            const nowS = Math.floor(deps.now().getTime() / 1000);
            const prefsToken = await signNl(ie.ring, {
              publicId: row.public_id, version: row.version, purpose: 'prefs', kid: ie.ring.current, exp: nowS + PREFS_TTL_S,
            });
            const unsubToken = await signNl(ie.ring, { publicId: row.public_id, version: row.version, purpose: 'unsub', kid: ie.ring.current, exp: 0 });
            const postal = view.postal ?? null;
            const rendered = renderIssue({ view, masked: row.masked, prefsToken, unsubToken, site: ie.siteUrl, fnHost: ie.fnHost, postal });
            try {
              assertContentGate(rendered, { view, site: ie.siteUrl, fnHost: ie.fnHost, postal, commercial: view.commercial === true });
            } catch {
              await db.issueSkip(d.issue_id, 'content_gate');
              deps.log('send_content_gate');
              gateFailed = true;
              break;
            }
            text = serializePayload(buildNlEmail(rendered, row.email, ie.nlFrom, ie.nlReplyTo, ref));
            const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
            // never send bytes that are not stored: a refused store means no call for this row now
            if (!(await db.storePayload(ref, deps.workerId, text, hash))) {
              deps.log('send_store_refused', { n: 1 });
              continue;
            }
          }
          const res = await attempt(ref, text);
          if (res === 'exit') return done();
          if (res === 'sent') wentAny = true;
        }
        if (gateFailed || !wentAny) break;
      }
      if (!gateFailed) await db.issueFinalize(d.issue_id);
    }
  }
  deps.log('send_done');
  return done();
}

export function readSendEnv(): ProdSendEnv | null {
  const cronSecret = Deno.env.get('NL_CRON_SECRET');
  const resendKey = Deno.env.get('RESEND_API_KEY');
  const ring = loadRing(Deno.env.get('NL_HMAC_KEYS'));
  let fnHost: string | null = null;
  try {
    const u = Deno.env.get('SUPABASE_URL');
    fnHost = u ? new URL(u).host : null;
  } catch {
    fnHost = null;
  }
  if (!cronSecret || !resendKey || !ring || !fnHost) return null;
  return {
    cronSecret,
    resendKey,
    issue: {
      ring,
      siteUrl: siteUrl(),
      fnHost,
      nlFrom: Deno.env.get('NL_FROM') ?? 'TruckeeVibes <picks@mail.truckeevibes.com>',
      nlReplyTo: Deno.env.get('NL_REPLY_TO') ?? 'hello@truckeevibes.com',
    },
  };
}

export function buildSendProd(sb: ReturnType<typeof serviceClient>, workerId: string) {
  const env = readSendEnv();
  if (!sb || !env) return null;
  return {
    env,
    deps: {
      now: () => new Date(),
      fetch,
      log: (c: string, n?: Record<string, number>) => nlLog(c, n),
      workerId,
      stopAfterPrepare: Deno.env.get('NL_TEST_STOP_AFTER_PREPARE') === '1',
      sendRatePerS: NL_SEND_RATE_PER_S,
      db: newsletterDb(sb),
      sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
    } satisfies SendDeps,
  };
}

if (import.meta.main) {
  const sb = serviceClient(Deno.env.get('SUPABASE_URL') ?? '');
  const built = buildSendProd(sb, crypto.randomUUID());
  Deno.serve((req) => {
    if (!built) return Promise.resolve(json(503, { ok: false, code: 'config' }));
    return handle(req, built.env, built.deps);
  });
}
