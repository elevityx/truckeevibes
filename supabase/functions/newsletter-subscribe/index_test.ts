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
  ipKey: new TextEncoder().encode('ip_fixture_key________32bytes!!'),
  nlFrom: 'TruckeeVibes <picks@mail.truckeevibes.com>',
  nlReplyTo: 'hello@truckeevibes.com',
};

function deps(opts: {
  rpc?: unknown;
  turnstile?: { success?: boolean; hostname?: string; action?: string };
  logs?: string[];
  secret?: Uint8Array;
  rpcThrows?: boolean;
} = {}) {
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
  const fills: string[] = [];
  const fetchUrls: string[] = [];
  const logs = opts.logs ?? [];
  const secret = opts.secret ?? (() => { const b = new Uint8Array(32); crypto.getRandomValues(b); return b; })();
  return {
    rpcCalls,
    fills,
    fetchUrls,
    logs,
    secret,
    deps: {
      now: () => new Date('2026-12-02T10:00:00Z'),
      log: (c: string, n?: Record<string, number>) => {
        const line = n ? `${c} ${JSON.stringify(n)}` : c;
        logs.push(line);
      },
      fetch: (url: string | URL | Request) => {
        fetchUrls.push(String(url));
        if (String(url).includes('turnstile')) {
          const t = opts.turnstile ?? { success: true, hostname: 'truckeevibes.com', action: 'subscribe' };
          return Promise.resolve(new Response(JSON.stringify({
            success: t.success !== false,
            hostname: t.hostname ?? 'truckeevibes.com',
            action: t.action ?? 'subscribe',
          })));
        }
        return Promise.resolve(new Response('', { status: 404 }));
      },
      db: {
        subscribe: (email: string, prefs: Record<string, boolean>, source: string, ipKey: unknown, secretHash: Uint8Array) => {
          rpcCalls.push({
            fn: 'subscribe',
            args: { p_email: email, p_prefs: prefs, p_source: source, p_ip_key: ipKey, p_secret_hash: secretHash },
          });
          if (opts.rpcThrows) return Promise.reject(new Error('rpc'));
          return Promise.resolve(opts.rpc ?? { act: 'none' });
        },
        outboxFill: (id: string, text: string) => { rpcCalls.push({ fn: 'fill', args: { p_outbox: id, p_payload_text: text } }); fills.push(text); return Promise.resolve(true); },
      },
      randomBytes: (n: number) => (n === 32 ? secret.slice(0, n) : crypto.getRandomValues(new Uint8Array(n))),
      sha256: async (b: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest('SHA-256', b)),
    },
  };
}

const jsonPost = (body: unknown, origin = SITE, extraHeaders: Record<string, string> = {}) =>
  new Request(`${SITE}/functions/v1/newsletter-subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, ...extraHeaders },
    body: JSON.stringify(body),
  });

async function snap(res: Response): Promise<string> {
  const hdrs = [...res.headers.entries()]
    .filter(([k]) => !['date', 'content-length'].includes(k.toLowerCase()))
    .sort(([a], [b]) => a.localeCompare(b));
  const body = await res.clone().text();
  return `${res.status}\n${JSON.stringify(hdrs)}\n${body}`;
}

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

Deno.test('AC-N1-32 eight cases byte-identical snapshots', async () => {
  const handle = await load();
  const base = { email: 'a@example.test', turnstile: 'tok', source: 'sheet' as const };
  const cases: { name: string; req: Request; setup: ReturnType<typeof deps> }[] = [];
  const rpcCases = [
    ['new', { act: 'confirm', outbox: '00000000-0000-4000-8000-000000000099', masked: 'a•••@example.test', intent: { prefs: { weekly: true, monthly: true } } }],
    ['pending', { act: 'none' }],
    ['active', { act: 'already', outbox: '00000000-0000-4000-8000-000000000088', public_id: '00000000-0000-4000-8000-000000000001', version: 1, masked: 'a•••@example.test' }],
    ['suppressed', { act: 'none' }],
    ['rate-limited', { act: 'none' }],
    ['closed-enrollment', { act: 'none' }],
  ] as const;
  for (const [name, rpc] of rpcCases) {
    const f = deps({ rpc });
    cases.push({ name, req: jsonPost(base), setup: f });
  }
  cases.push({ name: 'turnstile-fail', req: jsonPost(base), setup: deps({ turnstile: { success: false } }) });
  cases.push({ name: 'rpc-error', req: jsonPost(base), setup: deps({ rpcThrows: true }) });

  const snaps: string[] = [];
  for (const c of cases) {
    const res = await handle(c.req, ENV, c.setup.deps);
    snaps.push(await snap(res));
    for (const call of c.setup.rpcCalls) {
      assertFalse(String(call.fn).includes('resend'), c.name);
    }
  }
  for (let i = 1; i < snaps.length; i++) assertEquals(snaps[i], snaps[0], cases[i]!.name);
});

Deno.test('AC-N1-32 body over 2048 -> 413', async () => {
  const handle = await load();
  const f = deps();
  const pad = 'x'.repeat(2030);
  const res = await handle(jsonPost({ email: pad, turnstile: 't', source: 'sheet' }), ENV, f.deps);
  assertEquals(res.status, 413);
  assertEquals(f.rpcCalls.length, 0);
});

Deno.test('AC-N1-32 Turnstile hostname or action mismatch -> no RPC', async () => {
  const handle = await load();
  for (const turnstile of [
    { hostname: 'evil.test', action: 'subscribe' },
    { hostname: 'truckeevibes.com', action: 'remind' },
  ] as const) {
    const f = deps({ turnstile: { ...turnstile, success: true } });
    await handle(jsonPost({ email: 'a@example.test', turnstile: 't', source: 'sheet' }), ENV, f.deps);
    assertEquals(f.rpcCalls.length, 0, turnstile.hostname);
  }
});

Deno.test('AC-N1-33 confirm hash round trip', async () => {
  const handle = await load();
  const secret = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const f = deps({
    secret,
    rpc: { act: 'confirm', outbox: '00000000-0000-4000-8000-000000000099', masked: 'a•••@example.test', intent: { prefs: { weekly: true, monthly: false } } },
  });
  await handle(jsonPost({ email: 'a@example.test', turnstile: 'tok', source: 'sheet' }), ENV, f.deps);
  const sub = f.rpcCalls.find((c) => c.fn === 'subscribe');
  assert(sub);
  const hash = sub!.args.p_secret_hash as Uint8Array;
  const dig = new Uint8Array(await crypto.subtle.digest('SHA-256', secret));
  assertEquals([...hash], [...dig]);
  assert(f.fills.length >= 1);
  let b64 = '';
  for (const b of secret) b64 += String.fromCharCode(b);
  b64 = btoa(b64).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  assert(f.fills[0]!.includes(`#c=${b64}`));
});

Deno.test('AC-N1-32 wiring svc_nl_subscribe argument names', async () => {
  const prior = new Map<string, string>();
  for (const k of ['SUPABASE_SERVICE_ROLE_KEY', 'TURNSTILE_SECRET_KEY', 'NL_HMAC_KEYS']) {
    prior.set(k, Deno.env.get(k) ?? '');
  }
  const k2 = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 64 + i)));
  Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'fixture-service-key');
  Deno.env.set('TURNSTILE_SECRET_KEY', 'ts_fixture');
  Deno.env.set('NL_HMAC_KEYS', JSON.stringify({ current: 'k2', keys: { k2 } }));
  try {
    const rpcLog: { fn: string; args: Record<string, unknown> }[] = [];
    const sb = {
      rpc: (fn: string, args: Record<string, unknown>) => {
        rpcLog.push({ fn, args });
        return Promise.resolve({ data: { act: 'none' }, error: null });
      },
    };
    const { buildSubscribeProd } = await import('./index.ts');
    const built = buildSubscribeProd(sb as never);
    assert(built);
    const hash = new Uint8Array(32);
    await built!.deps.db.subscribe('a@example.test', {}, 'sheet', null, hash);
    assertEquals(rpcLog[0]!.fn, 'svc_nl_subscribe');
    assertEquals(Object.keys(rpcLog[0]!.args).sort(), ['p_email', 'p_ip_key', 'p_prefs', 'p_secret_hash', 'p_source']);
  } finally {
    for (const [k, v] of prior) (v ? Deno.env.set(k, v) : Deno.env.delete(k));
  }
});

Deno.test('AC-X-04 subscribe logs match regex', async () => {
  const handle = await load();
  const f = deps();
  await handle(jsonPost({ email: 'a@example.test', turnstile: 'tok', source: 'sheet' }), ENV, f.deps);
  for (const l of f.logs) assert(LINE_RE.test(l), l);
});
// ---- N1b-3: remaining AC-N1-32 cases.
Deno.test('AC-N1-32 eight cases + wrong content-type: identical 202 {"ok":true}, no Resend call', async () => {
  const handle = await load();
  const base = { email: 'a@example.test', turnstile: 'tok', source: 'sheet' };
  const mk = (rpc?: unknown, o: Parameters<typeof deps>[0] = {}) => deps({ rpc, ...o });
  const cases: { name: string; req: () => Request; f: ReturnType<typeof deps>; rpcs: number }[] = [
    { name: 'new', req: () => jsonPost(base), f: mk({ act: 'confirm', outbox: '00000000-0000-4000-8000-000000000099', masked: 'a•••@example.test', intent: { prefs: { weekly: true, monthly: true } } }), rpcs: 1 },
    { name: 'pending', req: () => jsonPost(base), f: mk({ act: 'none' }), rpcs: 1 },
    { name: 'active', req: () => jsonPost(base), f: mk({ act: 'already', outbox: '00000000-0000-4000-8000-000000000088', public_id: '00000000-0000-4000-8000-000000000001', version: 1, masked: 'a•••@example.test' }), rpcs: 1 },
    { name: 'suppressed', req: () => jsonPost(base), f: mk({ act: 'none' }), rpcs: 1 },
    { name: 'rate-limited', req: () => jsonPost(base), f: mk({ act: 'none' }), rpcs: 1 },
    { name: 'closed-enrollment', req: () => jsonPost(base), f: mk({ act: 'none' }), rpcs: 1 },
    { name: 'turnstile-fail', req: () => jsonPost(base), f: mk(undefined, { turnstile: { success: false } }), rpcs: 0 },
    { name: 'rpc-error', req: () => jsonPost(base), f: mk(undefined, { rpcThrows: true }), rpcs: 1 },
    { name: 'content-type text/plain', req: () => jsonPost(base, SITE, { 'Content-Type': 'text/plain' }), f: mk({ act: 'confirm' }), rpcs: 0 },
    { name: 'no content-type', req: () => new Request(`${SITE}/functions/v1/newsletter-subscribe`, { method: 'POST', headers: { Origin: SITE }, body: new Blob([JSON.stringify(base)]) }), f: mk({ act: 'confirm' }), rpcs: 0 },
  ];
  const snaps: string[] = [];
  for (const c of cases) {
    const res = await handle(c.req(), ENV, c.f.deps);
    if (c.name === 'new') {
      assertEquals(res.status, 202);
      assertEquals(await res.clone().text(), '{"ok":true}');
      assertEquals(res.headers.get('Cache-Control'), 'no-store');
      assertEquals(res.headers.get('Access-Control-Allow-Origin'), SITE);
      assertEquals(res.headers.get('Vary'), 'Origin');
    }
    snaps.push(await snap(res));
    assertEquals(c.f.rpcCalls.filter((x) => x.fn === 'subscribe').length, c.rpcs, c.name);
    assertEquals(c.f.fetchUrls.filter((u) => !u.startsWith('https://challenges.cloudflare.com/')), [], `${c.name} no Resend`);
    if (c.rpcs === 0 && c.name.includes('content-type')) assertEquals(c.f.fetchUrls, [], `${c.name} no Turnstile`);
  }
  for (let i = 1; i < snaps.length; i++) assertEquals(snaps[i], snaps[0], cases[i]!.name);
});

Deno.test('AC-N1-32 OPTIONS: every listed CORS header from SITE_URL, none from another origin', async () => {
  const handle = await load();
  const f = deps();
  const ok = await handle(new Request(`${SITE}/functions/v1/newsletter-subscribe`, { method: 'OPTIONS', headers: { Origin: SITE } }), ENV, f.deps);
  assertEquals(ok.status, 204);
  assertEquals(ok.headers.get('Access-Control-Allow-Origin'), SITE);
  assertEquals(ok.headers.get('Access-Control-Allow-Methods'), 'POST');
  assertEquals(ok.headers.get('Access-Control-Allow-Headers'), 'content-type');
  assertEquals(ok.headers.get('Access-Control-Max-Age'), '600');
  assertEquals(ok.headers.get('Vary'), 'Origin');
  const bad = await handle(new Request(`${SITE}/functions/v1/newsletter-subscribe`, { method: 'OPTIONS', headers: { Origin: 'https://evil.test' } }), ENV, f.deps);
  assertEquals(bad.status, 204);
  assertEquals([...bad.headers.keys()].filter((k) => k.startsWith('access-control-')), []);
  assertEquals(f.rpcCalls.length + f.fetchUrls.length, 0);
});

Deno.test('AC-N1-32 Turnstile mismatch -> 202 {"ok":true} and no RPC', async () => {
  const handle = await load();
  for (const t of [{ hostname: 'evil.test', action: 'subscribe' }, { hostname: 'truckeevibes.com', action: 'remind' }]) {
    const f = deps({ turnstile: { ...t, success: true } });
    const res = await handle(jsonPost({ email: 'a@example.test', turnstile: 't', source: 'sheet' }), ENV, f.deps);
    assertEquals(res.status, 202);
    assertEquals(await res.text(), '{"ok":true}');
    assertEquals(f.rpcCalls.length, 0);
  }
});
