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

// ---------------------------------------------------------------------------------------------------------------------
// AC-T3-07 (Takedown T3, step 3.6, §P-9): a webhook whose tags carry td_ref belongs to the takedown note, never to the newsletter.
// ---------------------------------------------------------------------------------------------------------------------
const TD_REF = '0b9d6a52-2e47-4c1c-9d1f-3f7a5c1b2e10';

function tdDeps(opts: { tdResult?: string; tdThrows?: boolean } = {}) {
  const f = deps();
  const tdCalls: unknown[] = [];
  const db = {
    providerEvent: f.deps.db.providerEvent,
    takedownAckEvent: (a: unknown) => {
      tdCalls.push(a);
      return opts.tdThrows ? Promise.reject(new Error('rpc')) : Promise.resolve(opts.tdResult ?? 'complained');
    },
  };
  return { ...f, tdCalls, deps: { ...f.deps, db } };
}
async function send(f: ReturnType<typeof tdDeps>, payload: unknown, id: string): Promise<Response> {
  const handle = await load();
  const body = JSON.stringify(payload);
  const hdrs = await signBody(body, id, String(Math.floor(NOW.getTime() / 1000)));
  return await handle(new Request('https://fn.test/events', { method: 'POST', body, headers: hdrs }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
}

Deno.test('AC-T3-07 a signed complaint with tags {td_ref} (object form) -> takedownAckEvent once, providerEvent never', async () => {
  const f = tdDeps();
  const res = await send(f, { type: 'email.complained', data: { to: ['x@example.test'], email_id: 'em_t1', tags: { td_ref: TD_REF } } }, 'td_1');
  assertEquals(res.status, 200);
  assertEquals(f.tdCalls, [{ p_svix_id: 'td_1', p_type: 'email.complained', p_ref: TD_REF, p_bounce_kind: null }]);
  assertEquals(f.rpcCalls.length, 0);
});

Deno.test('AC-T3-07 the same with tags [{name:td_ref, value}] (array form)', async () => {
  const f = tdDeps();
  const res = await send(f, { type: 'email.complained', data: { to: 'x@example.test', tags: [{ name: 'td_ref', value: TD_REF }] } }, 'td_2');
  assertEquals(res.status, 200);
  assertEquals(f.tdCalls, [{ p_svix_id: 'td_2', p_type: 'email.complained', p_ref: TD_REF, p_bounce_kind: null }]);
  assertEquals(f.rpcCalls.length, 0);
});

Deno.test('AC-T3-07 td_ref "not-a-uuid" (or upper-case) -> neither RPC, 200', async () => {
  for (const bad of ['not-a-uuid', TD_REF.toUpperCase(), '', 5, null, `${TD_REF} `]) {
    const f = tdDeps();
    const res = await send(f, { type: 'email.complained', data: { to: 'x@example.test', tags: { td_ref: bad } } }, 'td_3');
    assertEquals(res.status, 200, String(bad));
    assertEquals(f.tdCalls.length, 0, String(bad));
    assertEquals(f.rpcCalls.length, 0, String(bad));
    const g = tdDeps();
    const res2 = await send(g, { type: 'email.complained', data: { to: 'x@example.test', tags: [{ name: 'td_ref', value: bad }] } }, 'td_3b');
    assertEquals(res2.status, 200, String(bad));
    assertEquals(g.tdCalls.length + g.rpcCalls.length, 0, String(bad));
  }
});

Deno.test('AC-T3-07 an untagged complaint -> providerEvent as before, takedownAckEvent never', async () => {
  const f = tdDeps();
  const ref = 'nl:00000000-0000-4000-8000-000000000099';
  const res = await send(f, { type: 'email.complained', data: { to: 'x@example.test', email_id: 'em_t4', tags: { nl_ref: ref } } }, 'td_4');
  assertEquals(res.status, 200);
  assertEquals(f.rpcCalls.length, 1);
  assertEquals((f.rpcCalls[0] as { p_send_ref: string }).p_send_ref, ref);
  assertEquals(f.tdCalls.length, 0);
  const g = tdDeps();
  await send(g, { type: 'email.complained', data: { to: 'x@example.test' } }, 'td_4b');
  assertEquals(g.rpcCalls.length, 1);
  assertEquals(g.tdCalls.length, 0);
});

Deno.test('AC-T3-07 td_ref wins over nl_ref: any td_ref key keeps the event away from the newsletter path', async () => {
  const f = tdDeps();
  await send(f, { type: 'email.complained', data: { to: 'x@example.test', tags: { td_ref: TD_REF, nl_ref: 'nl:00000000-0000-4000-8000-000000000099' } } }, 'td_5');
  assertEquals(f.tdCalls.length, 1);
  assertEquals(f.rpcCalls.length, 0);
  const g = tdDeps();
  await send(g, { type: 'email.complained', data: { to: 'x@example.test', tags: { td_ref: 'garbage', nl_ref: 'nl:00000000-0000-4000-8000-000000000099' } } }, 'td_5b');
  assertEquals(g.tdCalls.length + g.rpcCalls.length, 0);
});

Deno.test('AC-T3-07 a permanent bounce passes p_bounce_kind permanent; a transient one transient; a type outside the list is ignored', async () => {
  const f = tdDeps({ tdResult: 'bounced' });
  await send(f, { type: 'email.bounced', data: { to: 'x@example.test', bounce: { type: 'Permanent' }, tags: { td_ref: TD_REF } } }, 'td_6');
  assertEquals((f.tdCalls[0] as { p_bounce_kind: string }).p_bounce_kind, 'permanent');
  const g = tdDeps({ tdResult: 'ignored' });
  await send(g, { type: 'email.bounced', data: { to: 'x@example.test', bounce: { type: 'Transient' }, tags: { td_ref: TD_REF } } }, 'td_6b');
  assertEquals((g.tdCalls[0] as { p_bounce_kind: string }).p_bounce_kind, 'transient');
  const h = tdDeps();
  const res = await send(h, { type: 'email.opened', data: { tags: { td_ref: TD_REF } } }, 'td_6c');
  assertEquals(res.status, 200);
  assertEquals(h.tdCalls.length + h.rpcCalls.length, 0);
});

Deno.test('AC-T3-07 takedownAckEvent failing -> 500 unavailable, providerEvent never (the webhook is retried)', async () => {
  const f = tdDeps({ tdThrows: true });
  const res = await send(f, { type: 'email.complained', data: { to: 'x@example.test', tags: { td_ref: TD_REF } } }, 'td_7');
  assertEquals(res.status, 500);
  assertEquals((await res.json()).error, 'unavailable');
  assertEquals(f.rpcCalls.length, 0);
});

Deno.test('AC-T3-07 a bad signature with a td_ref -> 401, no RPC at all', async () => {
  const handle = await load();
  const f = tdDeps();
  const body = JSON.stringify({ type: 'email.complained', data: { tags: { td_ref: TD_REF } } });
  const res = await handle(new Request('https://fn.test/events', {
    method: 'POST', body,
    headers: { 'svix-id': 'td_8', 'svix-timestamp': String(Math.floor(NOW.getTime() / 1000)), 'svix-signature': 'v1,AAAAAAAA' },
  }), { webhookSecret: WEBHOOK_SECRET }, f.deps);
  assertEquals(res.status, 401);
  assertEquals(f.tdCalls.length + f.rpcCalls.length, 0);
});

Deno.test('AC-T3-07 log lines stay in the closed vocabulary and hold no ref or address', async () => {
  const f = tdDeps();
  await send(f, { type: 'email.complained', data: { to: 'x@example.test', tags: { td_ref: TD_REF } } }, 'td_9');
  await send(f, { type: 'email.complained', data: { to: 'x@example.test', tags: { td_ref: 'nope' } } }, 'td_9b');
  assertEquals(f.logs.length > 0, true);
  for (const l of f.logs) {
    assert(LINE_RE.test(l), l);
    assertEquals(l.includes(TD_REF) || l.includes('example.test'), false, l);
  }
});

Deno.test('AC-T3-07 validTdRef accepts only a lower-case uuid string', async () => {
  const m = await import('../_shared/svixVerify.ts') as { validTdRef?: (v: unknown) => string | null };
  assertEquals(typeof m.validTdRef, 'function');
  const v = m.validTdRef!;
  assertEquals(v(TD_REF), TD_REF);
  for (const bad of [TD_REF.toUpperCase(), 'ob:' + TD_REF, TD_REF + 'x', ' ' + TD_REF, '', null, undefined, 7, {}, [TD_REF]]) assertEquals(v(bad), null, String(bad));
});
