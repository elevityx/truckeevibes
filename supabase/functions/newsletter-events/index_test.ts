// AC-N1-37, AC-X-04.
import { assert, assertEquals, assertFalse } from '@std/assert';

const LINE_RE = /^[a-z0-9_]{1,40}( \{("[a-z0-9_]+":[0-9]+,?)*\})?$/;
const enc = new TextEncoder();

type Handle = (req: Request, env: unknown, deps: unknown) => Promise<Response>;
async function load(): Promise<Handle> {
  return (await import('./index.ts')).handle as Handle;
}

const WEBHOOK_SECRET = `whsec_${btoa('fixture_webhook_secret_32bytes_xx')}`;
const NOW = new Date('2026-12-02T10:00:00Z');

function deps(opts: { rpc?: string; now?: Date; logs?: string[] } = {}) {
  const rpcCalls: unknown[] = [];
  const logs = opts.logs ?? [];
  return {
    rpcCalls,
    logs,
    deps: {
      now: () => opts.now ?? NOW,
      log: (c: string, n?: Record<string, number>) => logs.push(n ? `${c} ${JSON.stringify(n)}` : c),
      db: {
        providerEvent: (a: unknown) => { rpcCalls.push(a); return Promise.resolve(opts.rpc ?? 'new'); },
      },
    },
  };
}

async function signBody(body: string, id: string, ts: string): Promise<Record<string, string>> {
  const { svixSecretBytes } = await import('../_shared/svixVerify.ts');
  const key = svixSecretBytes(WEBHOOK_SECRET)!;
  const signed = `${id}.${ts}.${body}`;
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(signed)));
  const b64 = btoa(String.fromCharCode(...sig));
  return { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${b64}` };
}

Deno.test('AC-N1-37 bad signature -> 401 no RPC', async () => {
  const handle = await load();
  const body = JSON.stringify({ type: 'email.sent', data: { to: 'a@example.test' } });
  const ts = String(Math.floor(NOW.getTime() / 1000));
  const f = deps();
  const res = await handle(new Request('https://fn.test/events', {
    method: 'POST',
    body,
    headers: { 'svix-id': 'msg_1', 'svix-timestamp': ts, 'svix-signature': 'v1,AAAAAAAA' },
  }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  assertEquals(res.status, 401);
  assertEquals(f.rpcCalls.length, 0);
});

Deno.test('AC-N1-37 timestamp 301s outside window -> 401', async () => {
  const handle = await load();
  const body = JSON.stringify({ type: 'email.sent', data: { to: 'a@example.test', email_id: 'em_1' } });
  const ts = String(Math.floor(NOW.getTime() / 1000) - 301);
  const hdrs = await signBody(body, 'ev_old', ts);
  const f = deps();
  const res = await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: hdrs }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  assertEquals(res.status, 401);
  assertEquals(f.rpcCalls.length, 0);
});

Deno.test('AC-N1-37 valid webhook -> RPC with verifySvix', async () => {
  const handle = await load();
  const body = JSON.stringify({ type: 'email.sent', data: { to: 'a@example.test', email_id: 'em_1', tags: { nl_ref: 'ob:00000000-0000-4000-8000-000000000099' } } });
  const ts = String(Math.floor(NOW.getTime() / 1000));
  const hdrs = await signBody(body, 'ev_1', ts);
  const f = deps();
  const res = await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: hdrs }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  assertEquals(res.status, 200);
  assertEquals(f.rpcCalls.length, 1);
});

Deno.test('AC-N1-37 two recipients and invalid nl_ref', async () => {
  const handle = await load();
  const body = JSON.stringify({
    type: 'email.delivered',
    data: { to: ['a@example.test', 'b@example.test'], email_id: 'em_2', tags: { nl_ref: 'not-a-ref' } },
  });
  const ts = String(Math.floor(NOW.getTime() / 1000));
  const hdrs = await signBody(body, 'ev_2', ts);
  const f = deps();
  await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: hdrs }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  assertEquals(f.rpcCalls.length, 1);
  const args = f.rpcCalls[0] as { p_email_hashes: string[]; p_send_ref: string | null };
  assertEquals(args.p_email_hashes.length, 2);
  assertEquals(args.p_send_ref, null);
});

Deno.test('AC-N1-37 unknown type -> 200 no RPC', async () => {
  const handle = await load();
  const body = JSON.stringify({ type: 'email.opened', data: {} });
  const ts = String(Math.floor(NOW.getTime() / 1000));
  const hdrs = await signBody(body, 'ev_3', ts);
  const f = deps();
  await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: hdrs }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  assertEquals(f.rpcCalls.length, 0);
});

Deno.test('AC-N1-37 body over 64 KiB -> 413', async () => {
  const handle = await load();
  const f = deps();
  const big = 'x'.repeat(65 * 1024);
  const res = await handle(new Request('https://fn.test/events', {
    method: 'POST',
    body: big,
    headers: { 'content-length': String(big.length), 'svix-id': 'x', 'svix-timestamp': '1', 'svix-signature': 'v1,x' },
  }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  assertEquals(res.status, 413);
  assertEquals(f.rpcCalls.length, 0);
});

Deno.test('AC-X-04 events POST logs', async () => {
  const handle = await load();
  const body = JSON.stringify({ type: 'email.opened', data: {} });
  const ts = String(Math.floor(NOW.getTime() / 1000));
  const hdrs = await signBody(body, 'ev_4', ts);
  const f = deps();
  await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: hdrs }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  for (const l of f.logs) assert(LINE_RE.test(l), l);
});
// ---- N1b-3: remaining AC-N1-37 cases.
async function hexHash(addr: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(addr)));
  return '\\x' + [...d].map((x) => x.toString(16).padStart(2, '0')).join('');
}

Deno.test('AC-N1-37 unknown type -> 200 and no RPC', async () => {
  const handle = await load();
  const body = JSON.stringify({ type: 'email.opened', data: { to: 'a@example.test' } });
  const hdrs = await signBody(body, 'ev_5', String(Math.floor(NOW.getTime() / 1000)));
  const f = deps();
  const res = await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: hdrs }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  assertEquals(res.status, 200);
  assertEquals(f.rpcCalls.length, 0);
});

Deno.test('AC-N1-37 two recipients -> exact sha256 of lower(btrim) each; Permanent bounce; valid nl_ref', async () => {
  const handle = await load();
  const ref = 'ob:00000000-0000-4000-8000-000000000099';
  const body = JSON.stringify({
    type: 'email.bounced',
    data: { to: [' A@Example.test ', 'b@example.test'], email_id: 'em_9', bounce: { type: 'Permanent' }, tags: { nl_ref: ref } },
  });
  const hdrs = await signBody(body, 'ev_6', String(Math.floor(NOW.getTime() / 1000)));
  const f = deps();
  const res = await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: hdrs }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  assertEquals(res.status, 200);
  assertEquals(f.rpcCalls, [{
    p_svix_id: 'ev_6', p_type: 'email.bounced', p_bounce_kind: 'permanent',
    p_email_hashes: [await hexHash('a@example.test'), await hexHash('b@example.test')],
    p_provider_id: 'em_9', p_send_ref: ref,
  }]);
});

Deno.test('AC-N1-37 bounced without a bounce type -> undetermined', async () => {
  const handle = await load();
  const body = JSON.stringify({ type: 'email.bounced', data: { to: 'a@example.test' } });
  const hdrs = await signBody(body, 'ev_7', String(Math.floor(NOW.getTime() / 1000)));
  const f = deps();
  await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: hdrs }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  assertEquals((f.rpcCalls[0] as { p_bounce_kind: string }).p_bounce_kind, 'undetermined');
});

Deno.test('AC-N1-37 several signatures: one valid v1 among others -> accepted; body tamper -> 401', async () => {
  const handle = await load();
  const body = JSON.stringify({ type: 'email.delivered', data: { to: 'a@example.test' } });
  const ts = String(Math.floor(NOW.getTime() / 1000));
  const hdrs = await signBody(body, 'ev_8', ts);
  const multi = { ...hdrs, 'svix-signature': `v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= v2,xyz ${hdrs['svix-signature']}` };
  const f = deps();
  assertEquals((await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: multi }), { webhookSecret: WEBHOOK_SECRET }, f.deps)).status, 200);
  assertEquals(f.rpcCalls.length, 1);
  const f2 = deps();
  const tampered = body.replace('delivered', 'complained');
  assertEquals((await handle(new Request('https://fn.test/events', { method: 'POST', body: tampered, headers: multi }), { webhookSecret: WEBHOOK_SECRET }, f2.deps)).status, 401);
  assertEquals(f2.rpcCalls.length, 0);
});

Deno.test('AC-N1-37 timestamp 301 s in the future -> 401; RPC error -> 500', async () => {
  const handle = await load();
  const body = JSON.stringify({ type: 'email.sent', data: { to: 'a@example.test' } });
  const fut = await signBody(body, 'ev_9', String(Math.floor(NOW.getTime() / 1000) + 301));
  const f = deps();
  assertEquals((await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: fut }), { webhookSecret: WEBHOOK_SECRET }, f.deps)).status, 401);
  assertEquals(f.rpcCalls.length, 0);
  const hdrs = await signBody(body, 'ev_10', String(Math.floor(NOW.getTime() / 1000)));
  const f2 = deps();
  f2.deps.db.providerEvent = () => Promise.reject(new Error('rpc'));
  assertEquals((await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: hdrs }), { webhookSecret: WEBHOOK_SECRET }, f2.deps)).status, 500);
});
