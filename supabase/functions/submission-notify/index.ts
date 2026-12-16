// submission-notify worker (claim → prepare → Resend → mark).
import { type SubmissionDb, serviceClient, submissionDb } from '../_shared/db.ts';
import { json } from '../_shared/http.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { renderSubmissionNotify } from '../_shared/submissionMail.ts';
import { cronAuthorized } from '../_shared/submissionAdmin.ts';
import { sendEmail } from '../_shared/resend.ts';

export interface NotifyEnv {
  cronSecret: string;
  resendKey: string;
  from: string;
  to: string;
}

export interface NotifyDeps {
  workerId: string;
  fetch: typeof fetch;
  log(code: string, counts?: Record<string, number>): void;
  db: SubmissionDb;
}

export function readEnv(): NotifyEnv | null {
  const cronSecret = Deno.env.get('SUBMISSION_CRON_SECRET') ?? Deno.env.get('NOTIFY_CRON_SECRET');
  const resendKey = Deno.env.get('RESEND_API_KEY');
  const to = Deno.env.get('EVENTS_NOTIFY_TO') ?? 'events@truckeevibes.com';
  if (!cronSecret || !resendKey || !to) return null;
  return {
    cronSecret,
    resendKey,
    to,
    from: Deno.env.get('SUBMISSION_NOTIFY_FROM') ?? Deno.env.get('NOTIFY_FROM') ?? 'TruckeeVibes <notify@mail.truckeevibes.com>',
  };
}

export async function handle(req: Request, env: NotifyEnv | null, deps: NotifyDeps): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!env) { deps.log('sub_notify_config'); return json(503, { error: 'unavailable' }); }
  if (!cronAuthorized(req, env.cronSecret)) { deps.log('sub_notify_unauthorized'); return json(401, { error: 'unauthorized' }); }

  const claimed = await deps.db.notifyClaim(deps.workerId, 5);
  let sent = 0;
  for (const row of claimed) {
    const prep = await deps.db.notifyPrepare(row.outbox_id, deps.workerId);
    if (!prep.go) {
      if (prep.code === 'cap') {
        await deps.db.notifyMark(row.outbox_id, deps.workerId, 'rate_limited', 'cap', 3600);
      }
      deps.log('sub_notify_skip');
      continue;
    }
    const sid = prep.submission_id ?? row.submission_id;
    const idem = prep.idempotency_key ?? row.idempotency_key;
    const payload = await deps.db.notifyMailPayload(sid);
    if (!payload) {
      await deps.db.notifyMark(row.outbox_id, deps.workerId, 'failed', 'payload', undefined);
      continue;
    }
    const mail = renderSubmissionNotify(payload);
    const result = await sendEmail(env.resendKey, idem, {
      from: env.from, to: env.to, subject: mail.subject, html: mail.html, text: mail.text,
    }, { fetch: deps.fetch });
    if (result.ok) {
      await deps.db.notifyMark(row.outbox_id, deps.workerId, 'sent', null);
      sent++;
    } else if (result.ambiguous) {
      await deps.db.notifyMark(row.outbox_id, deps.workerId, 'ambiguous', result.code);
    } else if (result.code === 'http_429') {
      await deps.db.notifyMark(row.outbox_id, deps.workerId, 'rate_limited', result.code, 60);
    } else {
      await deps.db.notifyMark(row.outbox_id, deps.workerId, 'failed', result.code);
    }
  }
  deps.log('sub_notify_ok', { n: sent });
  return json(200, { ok: true, n: sent });
}

if (import.meta.main) {
  const env = readEnv();
  const sb = serviceClient(Deno.env.get('SUPABASE_URL') ?? '');
  const workerId = crypto.randomUUID();
  Deno.serve((req) => {
    if (!sb) return Promise.resolve(json(503, { error: 'unavailable' }));
    return handle(req, env, { workerId, fetch, log: (c, n) => nlLog(c, n), db: submissionDb(sb) });
  });
}