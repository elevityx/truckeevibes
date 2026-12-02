// newsletter-send outbox worker (Spec §4.5 N1).
import { json, timingSafeEqual } from '../_shared/http.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { sendOnce } from '../_shared/nlSend.ts';

export interface SendEnv { cronSecret: string; resendKey: string }
export interface SendDb {
  workerBegin(worker: string): Promise<boolean>;
  outboxClaim(worker: string, limit: number): Promise<{ id: string; payload_text: string }[]>;
  prepare(ref: string, worker: string): Promise<{ go: boolean; code?: string }>;
  mark(ref: string, worker: string, result: string, providerId: string | null, error: string | null, retryAfterS?: number): Promise<void>;
  release(worker: string): Promise<number>;
  sendRate(): Promise<number>;
}

export interface SendDeps {
  now(): Date;
  fetch: typeof fetch;
  log(code: string, counts?: Record<string, number>): void;
  workerId: string;
  stopAfterPrepare?: boolean;
  db: SendDb;
  sleep(ms: number): Promise<void>;
}

const BUDGET_MS = 45_000;

export async function handle(req: Request, env: SendEnv | null, deps: SendDeps): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  const auth = req.headers.get('authorization') ?? '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!env?.cronSecret || !bearer || !timingSafeEqual(bearer, env.cronSecret)) {
    deps.log('send_unauthorized');
    return json(401, { error: 'unauthorized' });
  }
  if (!(await deps.db.workerBegin(deps.workerId))) {
    deps.log('send_busy');
    return json(200, { ok: true, skipped: 'busy' });
  }

  const start = deps.now().getTime();
  const rate = await deps.db.sendRate();
  const gapMs = 1000 / rate;

  for (;;) {
    const elapsed = deps.now().getTime() - start;
    const remaining = BUDGET_MS - elapsed;
    if (remaining < 12_000) {
      await deps.db.release(deps.workerId);
      deps.log('send_release', { n: 1 });
      break;
    }
    if (!(await deps.db.workerBegin(deps.workerId))) break;
    const limit = Math.max(1, Math.floor((remaining - 12_000) * rate * 0.6 / 1000));
    const rows = await deps.db.outboxClaim(deps.workerId, limit);
    if (rows.length === 0) { break; }
    let sentAny = false;
    for (const row of rows) {
      const rem = BUDGET_MS - (deps.now().getTime() - start);
      if (rem < 12_000) { await deps.db.release(deps.workerId); deps.log('send_release', { n: 1 }); return json(200, { ok: true }); }
      const ref = `ob:${row.id}`;
      const prep = await deps.db.prepare(ref, deps.workerId);
      if (!prep.go) { continue; }
      sentAny = true;
      if (deps.stopAfterPrepare) {
        deps.log('send_stop_after_prepare');
        return json(200, { ok: true });
      }
      const rem2 = BUDGET_MS - (deps.now().getTime() - start);
      if (rem2 < 11_000) {
        deps.log('send_too_late');
        return json(200, { ok: true });
      }
      const sent = await sendOnce(env.resendKey, ref, row.payload_text, { fetch: deps.fetch });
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
      if (BUDGET_MS - (deps.now().getTime() - start) < 12_000 + gapMs) break;
      await deps.sleep(gapMs);
    }
    if (!sentAny) break;
  }
  deps.log('send_done');
  return json(200, { ok: true });
}

if (import.meta.main) {
  const secret = Deno.env.get('NL_CRON_SECRET') ?? '';
  const resendKey = Deno.env.get('RESEND_API_KEY') ?? '';
  const stop = Deno.env.get('NL_TEST_STOP_AFTER_PREPARE') === '1';
  Deno.serve((req) => handle(req, { cronSecret: secret, resendKey }, {
    now: () => new Date(),
    fetch,
    log: (c, n) => nlLog(c, n),
    workerId: crypto.randomUUID(),
    stopAfterPrepare: stop,
    db: {
      workerBegin: async () => true,
      outboxClaim: async () => [],
      prepare: async () => ({ go: false }),
      mark: async () => {},
      release: async () => 0,
      sendRate: async () => 2,
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  }));
}