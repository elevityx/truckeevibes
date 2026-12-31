// Contract tests aligned with `.intake-sql-contract.md`.
import { assertEquals, assertRejects } from '@std/assert';

type Reply = { data: unknown; error: { code?: string; message: string } | null };
function fakeClient(replies: Record<string, Reply>) {
  const calls: [string, Record<string, unknown>][] = [];
  const sb = {
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push([fn, args]);
      return Promise.resolve(replies[fn] ?? { data: null, error: null });
    },
  };
  return { sb, calls };
}

const ID = '00000000-0000-4000-8000-000000000001';

Deno.test('submissionDb RPC parameter names match contract', async () => {
  const { submissionDb } = await import('./db.ts');
  const { sb, calls } = fakeClient({
    svc_submission_create: { data: { ok: true, submission_id: ID, status: 'pending' }, error: null },
    svc_submission_media_verify: { data: true, error: null },
    svc_submission_finalize: { data: { ok: true, status: 'pending' }, error: null },
    svc_submission_notify_claim: { data: [], error: null },
    svc_submission_notify_prepare: { data: { go: false, code: 'lease' }, error: null },
    svc_submission_notify_mark: { data: null, error: null },
    svc_submission_approve: { data: { ok: true, status: 'approved' }, error: null },
    svc_submission_decline: { data: { ok: true, status: 'declined' }, error: null },
    svc_submission_map_calendar: { data: { ok: true }, error: null },
    svc_submission_stop_series: { data: { ok: true }, error: null },
    svc_submission_storage_claim: { data: [], error: null },
    svc_submission_storage_mark: { data: null, error: null },
    svc_submission_sweep: { data: { abandoned: 0 }, error: null },
    svc_submission_notify_payload: { data: null, error: null },
  });
  // deno-lint-ignore no-explicit-any
  const db = submissionDb(sb as any);
  await db.create({ client_request_id: ID, kind: 'event' });
  await db.mediaVerify(ID, 1, { mime: 'image/png', bytes: 1, width: 1, height: 1, sha256: 'aa' });
  await db.finalize(ID, 'a'.repeat(32));
  await db.notifyClaim(ID, 5);
  await db.notifyPrepare(ID, ID);
  await db.notifyMark(ID, ID, 'sent', null);
  await db.approve(ID, { summary: 'x'.repeat(10) });
  await db.decline(ID, 'n');
  await db.mapCalendar(ID, 'queued_terms_review', null);
  await db.stopSeries(ID, true);
  await db.storageClaim(5);
  await db.storageMark(ID, 'done');
  await db.sweep();
  await db.notifyMailPayload(ID);
  assertEquals(calls[0], ['svc_submission_create', { p: { client_request_id: ID, kind: 'event' } }]);
  assertEquals(calls[1], ['svc_submission_media_verify', { p_submission_id: ID, p_slot: 1, p_verified: { mime: 'image/png', bytes: 1, width: 1, height: 1, sha256: 'aa' } }]);
  assertEquals(calls[2], ['svc_submission_finalize', { p_submission_id: ID, p_finalize_token: 'a'.repeat(32) }]);
});