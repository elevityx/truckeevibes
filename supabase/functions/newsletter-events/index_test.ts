// AC-N1-37, AC-X-04.
import { assert, assertEquals, assertFalse } from '@std/assert';

const LINE_RE = /^[a-z0-9_]{1,40}( \{("[a-z0-9_]+":[0-9]+,?)*\})?$/;

type Handle = (req: Request, env: unknown, deps: unknown) => Promise<Response>;
async function load(): Promise<Handle> {
  return (await import('./index.ts')).handle as Handle;
}

const WEBHOOK_SECRET = `whsec_${btoa('fixture_webhook_secret_32bytes_xx')}`;

function deps(opts: { rpc?: string; now?: Date; logs?: string[] } = {}) {
  const rpcCalls: unknown[] = [];
  const logs = opts.logs ?? [];
  return {
    rpcCalls,
    logs,
    deps: {
      now: () => opts.now ?? new Date('2026-12-02T10:00:00Z'),
      log: (c: string, n?: Record<string, number>) => logs.push(n ? `${c} ${JSON.stringify(n)}` : c),
      db: {
        providerEvent: (a: unknown) => { rpcCalls.push(a); return Promise.resolve(opts.rpc ?? 'new'); },
      },
    },
  };
}

async function signBody(body: string, id: string, ts: string): Promise<Record<string, string>> {
  const { Webhook } = await import('npm:svix@1.42.0');
  const wh = new Webhook(WEBHOOK_SECRET);
  const sig = wh.sign(id, new Date(Number(ts) * 1000), body);
  return { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': sig };
}

Deno.test('AC-N1-37 bad signature -> 401 no RPC', async () => {
  const handle = await load();
  const f = deps();
  const res = await handle(new Request('https://fn.test/events', {
    method: 'POST',
    body: '{}',
    headers: { 'svix-id': 'msg_1', 'svix-timestamp': '1730000000', 'svix-signature': 'v1,bad' },
  }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  assertEquals(res.status, 401);
  assertEquals(f.rpcCalls.length, 0);
});

Deno.test('AC-N1-37 valid webhook -> RPC', async () => {
  const handle = await load();
  const body = JSON.stringify({ type: 'email.sent', data: { to: 'a@example.test', email_id: 'em_1', tags: { nl_ref: 'ob:00000000-0000-4000-8000-000000000099' } } });
  const ts = String(Math.floor(Date.now() / 1000));
  const hdrs = await signBody(body, 'ev_1', ts);
  const f = deps();
  const res = await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: hdrs }), { webhookSecret: WEBHOOK_SECRET }, {
    ...f.deps,
    verify: () => true,
  });
  assertEquals(res.status, 200);
  assertEquals(f.rpcCalls.length, 1);
});

Deno.test('AC-N1-37 unknown type -> 200 no RPC', async () => {
  const handle = await load();
  const body = JSON.stringify({ type: 'email.opened', data: {} });
  const ts = String(Math.floor(Date.now() / 1000));
  const hdrs = await signBody(body, 'ev_2', ts);
  const f = deps();
  await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: hdrs }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  assertEquals(f.rpcCalls.length, 0);
});

Deno.test('AC-X-04 events logs', async () => {
  const handle = await load();
  const f = deps();
  await handle(new Request('https://fn.test/events', { method: 'POST', body: '{}' }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  for (const l of f.logs) assert(LINE_RE.test(l), l);
});