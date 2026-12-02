// AC-N1-32, AC-N1-33 (confirm payload path), AC-X-04.
import { assert, assertEquals, assertFalse } from '@std/assert';

const LINE_RE = /^[a-z0-9_]{1,40}( \{("[a-z0-9_]+":[0-9]+,?)*\})?$/;

type Handle = (req: Request, env: unknown, deps: unknown) => Promise<Response>;
async function load(): Promise<Handle> {
  const m = await import('./index.ts');
  return m.handle as Handle;
}

const SITE = 'https://truckeevibes.com';
const ENV = {
  siteUrl: SITE,
  turnstileSecret: 'ts_fixture',
  ring: { current: 'k2', keys: { k2: new Uint8Array(32) } },
  ipKey: 'ip_fixture_key________32bytes!!',
  nlFrom: 'TruckeeVibes <picks@mail.truckeevibes.com>',
  nlReplyTo: 'hello@truckeevibes.com',
};

function deps(opts: { rpc?: unknown; turnstile?: boolean; logs?: string[] } = {}) {
  const rpcCalls: unknown[] = [];
  const logs = opts.logs ?? [];
  const secretBytes = new Uint8Array(32);
  crypto.getRandomValues(secretBytes);
  return {
    rpcCalls,
    logs,
    deps: {
      now: () => new Date('2026-12-02T10:00:00Z'),
      log: (c: string, n?: Record<string, number>) => {
        const line = n ? `${c} ${JSON.stringify(n)}` : c;
        logs.push(line);
      },
      fetch: (url: string | URL | Request, init?: RequestInit) => {
        if (String(url).includes('turnstile')) {
          return Promise.resolve(new Response(JSON.stringify({
            success: opts.turnstile !== false,
            hostname: 'truckeevibes.com',
            action: 'subscribe',
          })));
        }
        return Promise.resolve(new Response('', { status: 404 }));
      },
      db: {
        subscribe: (args: unknown) => { rpcCalls.push(['subscribe', args]); return Promise.resolve(opts.rpc ?? { act: 'none' }); },
        outboxFill: (id: string, text: string) => { rpcCalls.push(['fill', id, text]); return Promise.resolve(true); },
      },
      randomBytes: (n: number) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return b; },
      sha256: async (b: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest('SHA-256', b)),
    },
  };
}

const jsonPost = (body: unknown, origin = SITE) => new Request(`${SITE}/functions/v1/newsletter-subscribe`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: origin },
  body: JSON.stringify(body),
});

Deno.test('AC-N1-32 wrong Origin -> 403; OPTIONS CORS', async () => {
  const handle = await load();
  const f = deps();
  assertEquals((await handle(jsonPost({ email: 'a@example.test', turnstile: 'x', source: 'sheet' }, 'https://evil.test'), ENV, f.deps)).status, 403);
  const opt = await handle(new Request(`${SITE}/functions/v1/newsletter-subscribe`, { method: 'OPTIONS', headers: { Origin: SITE } }), ENV, f.deps);
  assertEquals(opt.status, 204);
  assertEquals(opt.headers.get('Access-Control-Allow-Origin'), SITE);
  const opt2 = await handle(new Request(`${SITE}/functions/v1/newsletter-subscribe`, { method: 'OPTIONS', headers: { Origin: 'https://evil.test' } }), ENV, f.deps);
  assertFalse(opt2.headers.has('Access-Control-Allow-Origin'));
});

Deno.test('AC-N1-32 always 202 ok:true after outcomes', async () => {
  const handle = await load();
  for (const rpc of [{ act: 'none' }, { act: 'confirm', outbox: '00000000-0000-4000-8000-000000000099', masked: 'a•••@example.test', intent: { prefs: { weekly: true, monthly: true } } }]) {
    const f = deps({ rpc });
    const res = await handle(jsonPost({ email: 'a@example.test', turnstile: 'tok', source: 'sheet' }), ENV, f.deps);
    assertEquals(res.status, 202);
    assertEquals((await res.json()).ok, true);
    assertEquals(res.headers.get('Cache-Control'), 'no-store');
  }
});

Deno.test('AC-N1-32 Turnstile fail -> no RPC', async () => {
  const handle = await load();
  const f = deps({ turnstile: false });
  await handle(jsonPost({ email: 'a@example.test', turnstile: 'bad', source: 'sheet' }), ENV, f.deps);
  assertEquals(f.rpcCalls.length, 0);
});

Deno.test('AC-X-04 subscribe logs match regex', async () => {
  const handle = await load();
  const f = deps();
  await handle(jsonPost({ email: 'a@example.test', turnstile: 'tok', source: 'sheet' }), ENV, f.deps);
  for (const l of f.logs) assert(LINE_RE.test(l), l);
});