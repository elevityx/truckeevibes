// AC-N1-38 outbox worker, AC-N1-26 bytes, AC-X-04.
import { assert, assertEquals } from '@std/assert';

const LINE_RE = /^[a-z0-9_]{1,40}( \{("[a-z0-9_]+":[0-9]+,?)*\})?$/;

type Handle = (req: Request, env: unknown, deps: unknown) => Promise<Response>;
async function load(): Promise<Handle> {
  return (await import('./index.ts')).handle as Handle;
}

const CRON = 'cron_fixture_secret_value______';
const PAYLOAD = '{"to":"a@example.test","from":"x","subject":"s","html":"h","text":"t","reply_to":"r","tags":[{"name":"nl_ref","value":"ob:00000000-0000-4000-8000-000000000099"}]}';
const OB_ID = '00000000-0000-4000-8000-000000000099';
const WORKER = '00000000-0000-4000-8000-000000000088';

function workerDeps(opts: {
  startMs?: number;
  stopAfterPrepare?: boolean;
  prepare?: { go: boolean; code?: string };
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}) {
  const logs: string[] = [];
  const marks: unknown[] = [];
  const sends: { key: string; body: string }[] = [];
  let t = opts.startMs ?? 0;
  const fetchFn = opts.fetch ?? ((_u, init) => {
    sends.push({ key: String(new Headers(init?.headers).get('Idempotency-Key')), body: String(init?.body) });
    return Promise.resolve(new Response(JSON.stringify({ id: 're_1' }), { status: 200 }));
  });
  return {
    logs,
    marks,
    sends,
    deps: {
      now: () => { const d = new Date(t); t += 5000; return d; },
      workerId: WORKER,
      stopAfterPrepare: opts.stopAfterPrepare ?? false,
      log: (c: string, n?: Record<string, number>) => logs.push(n ? `${c} ${JSON.stringify(n)}` : c),
      fetch: fetchFn,
      db: {
        workerBegin: () => Promise.resolve(true),
        outboxClaim: () => Promise.resolve([{ id: OB_ID, payload_text: PAYLOAD }]),
        prepare: (ref: string, worker: string) => {
          marks.push(['prepare', ref, worker]);
          return Promise.resolve(opts.prepare ?? { go: true });
        },
        mark: (ref: string, worker: string, result: string, providerId: string | null, error: string | null, retryAfterS?: number) => {
          marks.push(['mark', ref, worker, result, providerId, error, retryAfterS]);
          return Promise.resolve();
        },
        release: () => Promise.resolve(1),
        sendRate: () => Promise.resolve(2),
      },
      sleep: (_ms: number) => Promise.resolve(),
    },
  };
}

const post = () => new Request('https://fn.test/send', {
  method: 'POST',
  headers: { Authorization: `Bearer ${CRON}` },
});

Deno.test('AC-N1-38 stop after prepare then retry sends same bytes and key', async () => {
  const handle = await load();
  const start = Date.parse('2026-12-02T10:00:00Z');
  const allSends: { key: string; body: string }[] = [];
  const sharedFetch = (_u: string, init?: RequestInit) => {
    allSends.push({ key: String(new Headers(init?.headers).get('Idempotency-Key')), body: String(init?.body) });
    return Promise.resolve(new Response(JSON.stringify({ id: 're_1' }), { status: 200 }));
  };
  const w = workerDeps({ startMs: start, stopAfterPrepare: true, fetch: sharedFetch });
  await handle(post(), { cronSecret: CRON, resendKey: 'rk' }, w.deps);
  assertEquals(allSends.length, 0);

  const w2 = workerDeps({ startMs: start + 120_000, fetch: sharedFetch });
  await handle(post(), { cronSecret: CRON, resendKey: 'rk' }, w2.deps);
  assertEquals(allSends.length, 1);
  assertEquals(allSends[0]!.body, PAYLOAD);
  assertEquals(allSends[0]!.key, `ob:${OB_ID}`);
});

Deno.test('AC-N1-38 network error -> ambiguous mark', async () => {
  const handle = await load();
  const w = workerDeps({
    fetch: () => Promise.reject(new Error('net')),
  });
  await handle(post(), { cronSecret: CRON, resendKey: 'rk' }, w.deps);
  const m = w.marks.find((x) => Array.isArray(x) && x[0] === 'mark');
  assert(m);
  assertEquals((m as unknown[])[3], 'ambiguous');
});

Deno.test('AC-N1-38 429 -> rate_limited mark with retryAfterS', async () => {
  const handle = await load();
  const w = workerDeps({
    fetch: () => Promise.resolve(new Response('', { status: 429, headers: { 'Retry-After': '3' } })),
  });
  await handle(post(), { cronSecret: CRON, resendKey: 'rk' }, w.deps);
  const m = w.marks.find((x) => Array.isArray(x) && x[0] === 'mark') as unknown[] | undefined;
  assert(m);
  assertEquals(m[3], 'rate_limited');
  assertEquals(m[6], 3);
});

Deno.test('AC-X-04 send worker logs', async () => {
  const handle = await load();
  const w = workerDeps({});
  await handle(post(), { cronSecret: CRON, resendKey: 'rk' }, w.deps);
  for (const l of w.logs) assert(LINE_RE.test(l), l);
});