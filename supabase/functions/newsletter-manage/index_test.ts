// AC-N1-31 matrix, AC-N1-34, AC-N1-35, AC-N1-36, AC-X-04.
import { assert, assertEquals, assertFalse } from '@std/assert';

const LINE_RE = /^[a-z0-9_]{1,40}( \{("[a-z0-9_]+":[0-9]+,?)*\})?$/;
const OPS = ['peek', 'confirm', 'get_prefs', 'set_prefs', 'pause', 'delete', 'unsubscribe', 'undo', 'fresh_link'] as const;
const CREDS = ['challenge', 'prefs', 'unsub', 'undo'] as const;

type Handle = (req: Request, env: unknown, deps: unknown) => Promise<Response>;
async function load(): Promise<Handle> {
  return (await import('./index.ts')).handle as Handle;
}

const SITE = 'https://truckeevibes.com';
const RING = {
  current: 'k2',
  keys: {
    k2: Uint8Array.from({ length: 32 }, (_, i) => 64 + i),
  },
};
const ENV = { siteUrl: SITE, ring: RING };

const ALLOWED: Record<string, Set<string>> = {
  challenge: new Set(['peek', 'confirm']),
  prefs: new Set(['peek', 'get_prefs', 'set_prefs', 'pause', 'delete', 'unsubscribe', 'fresh_link']),
  unsub: new Set(['peek', 'unsubscribe', 'fresh_link']),
  undo: new Set(['peek', 'undo']),
};

function makeDeps() {
  const mutating: string[] = [];
  const logs: string[] = [];
  return {
    mutating,
    logs,
    deps: {
      now: () => new Date('2026-12-02T10:00:00Z'),
      log: (c: string, n?: Record<string, number>) => logs.push(n ? `${c} ${JSON.stringify(n)}` : c),
      db: new Proxy({} as Record<string, () => Promise<unknown>>, {
        get(_t, op) {
          return () => { mutating.push(String(op)); return Promise.resolve({ ok: true }); };
        },
      }),
      verifyCred: () => Promise.resolve({ kind: 'prefs' as const, raw: 't', claims: { publicId: '00000000-0000-4000-8000-000000000001', version: 1, purpose: 'prefs' as const, kid: 'k2', exp: 9999999999 } }),
    },
  };
}

Deno.test('AC-N1-31 forbidden pairs -> 403 zero mutating RPCs', async () => {
  const handle = await load();
  for (const cred of CREDS) {
    for (const op of OPS) {
      if (op === 'peek') continue;
      if (ALLOWED[cred].has(op)) continue;
      const f = makeDeps();
      // deno-lint-ignore no-explicit-any
      (f.deps as any).verifyCred = () => Promise.resolve({ kind: cred, raw: 't', claims: {} as never });
      const res = await handle(new Request(`${SITE}/functions/v1/newsletter-manage`, {
        method: 'POST',
        headers: { Origin: SITE, Authorization: 'Nl t=tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ op }),
      }), ENV, f.deps);
      assertEquals(res.status, 403, `${cred}/${op}`);
      assertEquals(f.mutating.length, 0);
    }
  }
});

Deno.test('AC-N1-35 one-click POST -> 200 empty', async () => {
  const handle = await load();
  const { signNl } = await import('../_shared/nlToken.ts');
  const tok = await signNl(RING, { publicId: '00000000-0000-4000-8000-000000000001', version: 1, purpose: 'unsub', kid: 'k2', exp: 0 });
  const f = makeDeps();
  const res = await handle(new Request(`${SITE}/functions/v1/newsletter-manage?t=${encodeURIComponent(tok)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'List-Unsubscribe=One-Click',
  }), ENV, f.deps);
  assertEquals(res.status, 200);
  assertEquals(await res.text(), '');
  assertFalse(res.headers.has('Location'));
});

Deno.test('AC-N1-34 GET peek never mutates', async () => {
  const handle = await load();
  const f = makeDeps();
  await handle(new Request(`${SITE}/functions/v1/newsletter-manage?op=peek`, { method: 'GET', headers: { Origin: SITE, Authorization: 'Nl t=t' } }), ENV, f.deps);
  assertEquals(f.mutating.filter((x) => x !== 'challengePeek' && x !== 'getPrefs' && x !== 'peekUnsub').length, 0);
});

Deno.test('AC-X-04 manage logs', async () => {
  const handle = await load();
  const f = makeDeps();
  await handle(new Request(`${SITE}/functions/v1/newsletter-manage`, { method: 'OPTIONS', headers: { Origin: SITE } }), ENV, f.deps);
  for (const l of f.logs) assert(LINE_RE.test(l), l);
});