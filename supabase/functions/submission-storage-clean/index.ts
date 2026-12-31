// submission-storage-clean: sweep + storage job deletes.
import { type SubmissionDb, serviceClient, submissionDb } from '../_shared/db.ts';
import { json } from '../_shared/http.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { cronAuthorized } from '../_shared/submissionAdmin.ts';
import { storageObjectKey } from '../_shared/submissionRpc.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.117.3';

export interface CleanEnv { cronSecret: string }

export interface CleanDeps {
  log(code: string, counts?: Record<string, number>): void;
  db: SubmissionDb;
  storage: SupabaseClient['storage'];
}

export function readEnv(): CleanEnv | null {
  const cronSecret = Deno.env.get('SUBMISSION_CRON_SECRET') ?? Deno.env.get('NOTIFY_CRON_SECRET');
  return cronSecret ? { cronSecret } : null;
}

export async function handle(req: Request, env: CleanEnv | null, deps: CleanDeps): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!env) { deps.log('sub_clean_config'); return json(503, { error: 'unavailable' }); }
  if (!cronAuthorized(req, env.cronSecret)) { deps.log('sub_clean_unauthorized'); return json(401, { error: 'unauthorized' }); }

  let swept: Record<string, unknown> = {};
  try { swept = await deps.db.sweep(); } catch { deps.log('sub_clean_sweep'); }

  const jobs = await deps.db.storageClaim(10);
  let done = 0;
  for (const job of jobs) {
    const key = job.bucket === 'submission-uploads' ? storageObjectKey(job.object_path) : job.object_path;
    const { error } = await deps.storage.from(job.bucket).remove([key]);
    await deps.db.storageMark(job.id, error ? 'failed' : 'done');
    if (!error) done++;
  }
  deps.log('sub_clean_ok', { n: done });
  return json(200, { ok: true, deleted: done, swept });
}

if (import.meta.main) {
  const env = readEnv();
  const sb = serviceClient(Deno.env.get('SUPABASE_URL') ?? '');
  Deno.serve((req) => {
    if (!sb) return Promise.resolve(json(503, { error: 'unavailable' }));
    return handle(req, env, { log: (c, n) => nlLog(c, n), db: submissionDb(sb), storage: sb.storage });
  });
}