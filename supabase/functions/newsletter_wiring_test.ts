// Amendment N1b-1 §1 / §3.2: prod deps call svc_nl_* with exact argument names.
import { assertEquals } from '@std/assert';

type RpcLog = { fn: string; args: Record<string, unknown> };

function mockSb(): { client: { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: null }> }; log: RpcLog[] } {
  const log: RpcLog[] = [];
  return {
    log,
    client: {
      rpc: (fn, args) => {
        log.push({ fn, args });
        return Promise.resolve({ data: fn === 'svc_nl_outbox_claim' ? [] : true, error: null });
      },
    },
  };
}

const k2 = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 64 + i)));
const HASH = '\\x' + '00'.repeat(32);
const PID = '00000000-0000-4000-8000-000000000001';

function stashEnv(): () => void {
  const keys = ['SUPABASE_SERVICE_ROLE_KEY', 'NL_HMAC_KEYS', 'TURNSTILE_SECRET_KEY', 'NL_CRON_SECRET', 'RESEND_API_KEY', 'RESEND_WEBHOOK_SECRET', 'NL_IP_KEY',
    'SUPABASE_URL'] as const;
  const prev = new Map(keys.map((k) => [k, Deno.env.get(k) ?? '']));
  Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'fixture-service-key');
  Deno.env.set('NL_HMAC_KEYS', JSON.stringify({ current: 'k2', keys: { k2 } }));
  Deno.env.set('TURNSTILE_SECRET_KEY', 'ts_fixture');
  Deno.env.set('NL_CRON_SECRET', 'cron_fixture_secret_value______');
  Deno.env.set('RESEND_API_KEY', 're_fixture');
  Deno.env.set('RESEND_WEBHOOK_SECRET', `whsec_${btoa('fixture_webhook_secret_32bytes_xx')}`);
  Deno.env.set('SUPABASE_URL', 'https://fixture-project.supabase.test');
  return () => { for (const [k, v] of prev) (v ? Deno.env.set(k, v) : Deno.env.delete(k)); };
}

Deno.test('wiring buildSubscribeProd -> svc_nl_subscribe', async () => {
  const restore = stashEnv();
  try {
    const sb = mockSb();
    const { buildSubscribeProd } = await import('./newsletter-subscribe/index.ts');
    const built = buildSubscribeProd(sb.client as never);
    assertEquals(built !== null, true);
    await built!.deps.db.subscribe('a@example.test', { weekly: true, monthly: true }, 'sheet', null, new Uint8Array(32));
    assertEquals(sb.log[0]!.fn, 'svc_nl_subscribe');
    assertEquals(Object.keys(sb.log[0]!.args).sort(), ['p_email', 'p_ip_key', 'p_prefs', 'p_secret_hash', 'p_source']);
  } finally { restore(); }
});

Deno.test('wiring buildManageProd -> manage RPC names', async () => {
  const restore = stashEnv();
  try {
    const sb = mockSb();
    const { buildManageProd } = await import('./newsletter-manage/index.ts');
    const built = buildManageProd(sb.client as never);
    assertEquals(built !== null, true);
    const db = built!.deps.db;
    await db.challengePeek(new Uint8Array(32));
    await db.confirm(new Uint8Array(32));
    await db.getPrefs(PID, 1, new Date().toISOString());
    await db.peekUnsub(PID, 1);
    await db.setPrefs(PID, 1, new Date().toISOString(), { weekly: true, monthly: true });
    await db.pause(PID, 1, new Date().toISOString(), 4);
    await db.unsubscribe(PID, 1, null, true);
    await db.undo(PID, 1, PID);
    await db.delete(PID, 1, new Date().toISOString());
    await db.freshLink(PID, 1, null);
    await db.outboxFill(PID, '{}');
    const fns = sb.log.map((x) => x.fn);
    assertEquals(fns, [
      'svc_nl_challenge_peek', 'svc_nl_confirm', 'svc_nl_get_prefs', 'svc_nl_peek_unsub',
      'svc_nl_set_prefs', 'svc_nl_pause', 'svc_nl_unsubscribe', 'svc_nl_undo', 'svc_nl_delete',
      'svc_nl_fresh_link', 'svc_nl_outbox_fill',
    ]);
    const unsub = sb.log.find((x) => x.fn === 'svc_nl_unsubscribe')!;
    assertEquals(Object.keys(unsub.args).sort(), ['p_exp', 'p_issue_undo', 'p_public_id', 'p_version']);
  } finally { restore(); }
});

Deno.test('wiring buildSendProd -> worker RPC names', async () => {
  const restore = stashEnv();
  try {
    const sb = mockSb();
    const { buildSendProd } = await import('./newsletter-send/index.ts');
    const built = buildSendProd(sb.client as never, PID);
    assertEquals(built !== null, true);
    const db = built!.deps.db;
    const ref = 'ob:00000000-0000-4000-8000-000000000099';
    await db.workerBegin(PID);
    await db.outboxClaim(PID, 1);
    await db.prepare(ref, PID);
    await db.mark(ref, PID, 'sent', 're_1', null, 3);
    await db.release(PID);
    assertEquals(sb.log.map((x) => x.fn), [
      'svc_nl_worker_begin', 'svc_nl_outbox_claim', 'svc_nl_prepare', 'svc_nl_mark', 'svc_nl_release',
    ]);
    const mark = sb.log.find((x) => x.fn === 'svc_nl_mark')!;
    assertEquals(Object.keys(mark.args).sort(), ['p_error', 'p_provider_id', 'p_ref', 'p_result', 'p_retry_after_s', 'p_worker']);
  } finally { restore(); }
});

Deno.test('wiring buildSendProd -> N3 issue RPC names and §7.2 argument names', async () => {
  const restore = stashEnv();
  try {
    const sb = mockSb();
    const { buildSendProd } = await import('./newsletter-send/index.ts');
    const built = buildSendProd(sb.client as never, PID);
    assertEquals(built !== null, true);
    assertEquals(built!.env.issue.fnHost, 'fixture-project.supabase.test');
    const db = built!.deps.db;
    const ref = 'nl:00000000-0000-4000-8000-000000000099';
    await db.issueDue();
    await db.materialize(PID, 'https://truckeevibes.com');
    await db.issueClaim(PID, PID, 3);
    await db.storePayload(ref, PID, '{"a":1}', new Uint8Array(32));
    await db.issueSkip(PID, 'content_gate');
    await db.issueFinalize(PID);
    assertEquals(sb.log.map((x) => [x.fn, Object.keys(x.args).sort().join(',')]), [
      ['svc_nl_issue_due', ''],
      ['svc_nl_materialize', 'p_issue,p_site'],
      ['svc_nl_issue_claim', 'p_issue,p_limit,p_worker'],
      ['svc_nl_store_payload', 'p_gate_hash,p_payload_text,p_ref,p_worker'],
      ['svc_nl_issue_skip', 'p_issue,p_reason'],
      ['svc_nl_issue_finalize', 'p_issue'],
    ]);
    assertEquals(sb.log[3]!.args.p_gate_hash, HASH);
    assertEquals(sb.log[3]!.args.p_payload_text, '{"a":1}');
  } finally { restore(); }
});

Deno.test('wiring buildEventsProd -> svc_nl_provider_event', async () => {
  const restore = stashEnv();
  try {
    const sb = mockSb();
    const { buildEventsProd } = await import('./newsletter-events/index.ts');
    const built = buildEventsProd(sb.client as never);
    assertEquals(built !== null, true);
    await built!.deps.db.providerEvent({
      p_svix_id: 'ev_1',
      p_type: 'email.sent',
      p_bounce_kind: null,
      p_email_hashes: [HASH],
      p_provider_id: 'em_1',
      p_send_ref: 'ob:00000000-0000-4000-8000-000000000099',
    });
    assertEquals(sb.log[0]!.fn, 'svc_nl_provider_event');
    assertEquals(Object.keys(sb.log[0]!.args).sort(), ['p_bounce_kind', 'p_email_hashes', 'p_provider_id', 'p_send_ref', 'p_svix_id', 'p_type']);
  } finally { restore(); }
});