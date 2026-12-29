import { assertEquals } from '@std/assert';

type Handle = (req: Request, env: unknown, deps: unknown) => Promise<Response>;
async function load(): Promise<Handle> {
  return (await import('./index.ts')).handle as Handle;
}

const SITE = 'https://staging.truckeevibes.com';
const ENV = {
  turnstileSecret: 'ts',
  ipKey: new TextEncoder().encode('ip_fixture_key________32bytes!!'),
  termsVersion: 'submission-2026-12-28',
  allowed: new Set([SITE]),
  turnstileHosts: new Set(['staging.truckeevibes.com']),
};

const ID = '22222222-2222-4222-8222-222222222222';

function deps(opts: { create?: unknown; sign?: boolean } = {}) {
  const calls: Record<string, unknown>[] = [];
  return {
    calls,
    deps: {
      log: () => {},
      fetch: (url: string | URL) => {
        if (String(url).includes('turnstile')) {
          return Promise.resolve(new Response(JSON.stringify({ success: true, hostname: 'staging.truckeevibes.com', action: 'submit' })));
        }
        return Promise.resolve(new Response('', { status: 404 }));
      },
      db: {
        create: (p: Record<string, unknown>) => { calls.push(p); return Promise.resolve(opts.create ?? { ok: true, submission_id: ID, status: 'pending' }); },
      },
      storage: {
        from: () => ({
          createSignedUploadUrl: () => Promise.resolve(
            opts.sign === false ? { data: null, error: { message: 'x' } } : { data: { token: 'signed' }, error: null },
          ),
        }),
      },
    },
  };
}

const post = (body: unknown, origin = SITE) =>
  new Request(`${SITE}/functions/v1/organizer-submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'x-forwarded-for': '203.0.113.1' },
    body: JSON.stringify(body),
  });

// F1: these are the names the live project already holds (newsletter-subscribe reads the same two). Pinned so a rename cannot
// turn every submission into a 503 again.
Deno.test('readEnv works with only the secret names production has', async () => {
  const { readEnv } = await import('./index.ts');
  const names = ['TURNSTILE_SECRET', 'TURNSTILE_SECRET_KEY', 'SUPABASE_AUTH_CAPTCHA_SECRET', 'SUBMISSION_IP_KEY_HMAC', 'NL_IP_KEY_HMAC', 'NL_IP_KEY'];
  const before = names.map((n) => [n, Deno.env.get(n)] as const);
  try {
    for (const n of names) Deno.env.delete(n);
    assertEquals(readEnv(), null);
    Deno.env.set('TURNSTILE_SECRET_KEY', 'fixture-turnstile');
    Deno.env.set('NL_IP_KEY', btoa('ip_fixture_key________32_bytes!!'));
    const env = readEnv();
    assertEquals(env?.turnstileSecret, 'fixture-turnstile');
    assertEquals(env?.ipKey?.byteLength, 32);
    Deno.env.set('TURNSTILE_SECRET', '');
    assertEquals(readEnv()?.turnstileSecret, 'fixture-turnstile', 'an empty override does not hide the real one');
    Deno.env.set('TURNSTILE_SECRET', 'staging-override');
    assertEquals(readEnv()?.turnstileSecret, 'staging-override');
  } finally {
    for (const [n, v] of before) if (v === undefined) Deno.env.delete(n); else Deno.env.set(n, v);
  }
});

Deno.test('organizer-submit forbids foreign Origin', async () => {
  const handle = await load();
  const r = await handle(post({ client_request_id: ID, turnstile_token: 't', kind: 'event' }, 'https://evil.test'), ENV, deps().deps);
  assertEquals(r.status, 403);
});

Deno.test('organizer-submit passes ip_key hex on create', async () => {
  const handle = await load();
  const d = deps();
  await handle(post({ client_request_id: ID, turnstile_token: 't', kind: 'event', title: 'Show' }), ENV, d.deps);
  assertEquals(typeof d.calls[0]?.ip_key, 'string');
  assertEquals((d.calls[0]?.ip_key as string).length, 64);
});

Deno.test('signed upload uses the bucket-relative key at both ends', async () => {
  const handle = await load();
  const d = deps({ create: { ok: true, submission_id: ID, status: 'uploading', finalize_token: 'fixture',
    uploads: [{ slot: 1, path: 'submission-uploads/' + ID + '/1' }] } });
  const response = await handle(post({client_request_id:ID,turnstile_token:'t',kind:'event',title:'Show'}), ENV, d.deps);
  assertEquals((await response.json()).uploads, [{path: ID + '/1', token:'signed'}]);
});
