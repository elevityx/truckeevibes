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
const PID = '00000000-0000-4000-8000-000000000001';
const NONCE = '00000000-0000-4000-8000-000000000099';
const RING = {
  current: 'k2',
  keys: {
    k2: Uint8Array.from({ length: 32 }, (_, i) => 64 + i),
  },
};
const ENV = {
  siteUrl: SITE,
  ring: RING,
  nlFrom: 'TruckeeVibes <picks@mail.truckeevibes.com>',
  nlReplyTo: 'hello@truckeevibes.com',
  ipKey: null,
};

const ALLOWED: Record<string, Set<string>> = {
  challenge: new Set(['peek', 'confirm']),
  prefs: new Set(['peek', 'get_prefs', 'set_prefs', 'pause', 'delete', 'unsubscribe', 'fresh_link']),
  unsub: new Set(['peek', 'unsubscribe', 'fresh_link']),
  undo: new Set(['peek', 'undo']),
};

const MUTATING = new Set(['confirm', 'setPrefs', 'pause', 'unsubscribe', 'undo', 'delete', 'freshLink', 'outboxFill']);

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function nowS() {
  return Math.floor(new Date('2026-12-02T10:00:00Z').getTime() / 1000);
}

async function credAuth(kind: typeof CREDS[number]): Promise<string> {
  const { signNl } = await import('../_shared/nlToken.ts');
  const exp = nowS() + 86400;
  if (kind === 'challenge') {
    const raw = b64url(crypto.getRandomValues(new Uint8Array(32)));
    return `Nl c=${raw}`;
  }
  if (kind === 'prefs') {
    const t = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp });
    return `Nl t=${t}`;
  }
  if (kind === 'unsub') {
    const t = await signNl(RING, { publicId: PID, version: 1, purpose: 'unsub', kid: 'k2', exp: 0 });
    return `Nl t=${t}`;
  }
  const t = await signNl(RING, { publicId: PID, version: 1, purpose: 'undo', kid: 'k2', exp, nonce: NONCE });
  return `Nl t=${t}`;
}

function makeDeps() {
  const calls: string[] = [];
  const logs: string[] = [];
  const unsubArgs: unknown[][] = [];
  const fills: string[] = [];
  return {
    calls,
    logs,
    unsubArgs,
    fills,
    deps: {
      now: () => new Date('2026-12-02T10:00:00Z'),
      log: (c: string, n?: Record<string, number>) => logs.push(n ? `${c} ${JSON.stringify(n)}` : c),
      db: {
        challengePeek: () => { calls.push('challengePeek'); return Promise.resolve({ ok: true, masked: 'a•••@example.test', intent: { prefs: { weekly: true, monthly: true } } }); },
        confirm: () => { calls.push('confirm'); return Promise.resolve({ ok: true, public_id: PID, version: 1 }); },
        getPrefs: () => { calls.push('getPrefs'); return Promise.resolve({ ok: true, masked: 'a•••@example.test', status: 'active', prefs: { weekly: true, monthly: true }, paused_until: null }); },
        peekUnsub: () => { calls.push('peekUnsub'); return Promise.resolve({ ok: true, masked: 'a•••@example.test', status: 'active' }); },
        setPrefs: () => { calls.push('setPrefs'); return Promise.resolve({ ok: true, masked: 'a•••@example.test', status: 'active', prefs: { weekly: false, monthly: true }, paused_until: null }); },
        pause: () => { calls.push('pause'); return Promise.resolve({ ok: true, masked: 'a•••@example.test', status: 'active', prefs: { weekly: true, monthly: true }, paused_until: '2026-12-30' }); },
        unsubscribe: (...a: unknown[]) => { calls.push('unsubscribe'); unsubArgs.push(a); return Promise.resolve({ ok: true, undo_nonce: NONCE, undo_expires_at: '2027-01-01T12:00:00Z' }); },
        undo: () => { calls.push('undo'); return Promise.resolve({ ok: true, public_id: PID, version: 1 }); },
        delete: () => { calls.push('delete'); return Promise.resolve({ ok: true }); },
        freshLink: () => {
          calls.push('freshLink');
          return Promise.resolve({
            act: 'fresh_link' as const,
            outbox: '00000000-0000-4000-8000-000000000088',
            public_id: PID,
            version: 1,
            masked: 'a•••@example.test',
            email: 'a@example.test',
          });
        },
        outboxFill: (_o: string, text: string) => { calls.push('outboxFill'); fills.push(text); return Promise.resolve(true); },
      },
    },
  };
}

const postJson = (op: string, auth: string, extra: Record<string, unknown> = {}) =>
  new Request(`${SITE}/functions/v1/newsletter-manage`, {
    method: 'POST',
    headers: { Origin: SITE, Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ op, ...extra }),
  });

Deno.test('AC-N1-31 forbidden pairs -> 403 zero mutating RPCs', async () => {
  const handle = await load();
  for (const cred of CREDS) {
    for (const op of OPS) {
      if (op === 'peek') { /* POST peek is never allowed */ }
      else if (ALLOWED[cred].has(op)) continue;
      const f = makeDeps();
      const res = await handle(postJson(op, await credAuth(cred)), ENV, f.deps);
      assertEquals(res.status, 403, `${cred}/${op}`);
      assertEquals(f.calls.filter((x) => MUTATING.has(x)).length, 0, `${cred}/${op}`);
    }
  }
});

Deno.test('AC-N1-31 allowed POST ops through real parseCred', async () => {
  const handle = await load();
  const postCases: [typeof CREDS[number], string, string][] = [
    ['challenge', 'confirm', 'confirm'],
    ['prefs', 'get_prefs', 'getPrefs'],
    ['prefs', 'set_prefs', 'setPrefs'],
    ['prefs', 'pause', 'pause'],
    ['prefs', 'delete', 'delete'],
    ['prefs', 'unsubscribe', 'unsubscribe'],
    ['prefs', 'fresh_link', 'freshLink'],
    ['unsub', 'unsubscribe', 'unsubscribe'],
    ['unsub', 'fresh_link', 'freshLink'],
    ['undo', 'undo', 'undo'],
  ];
  for (const [cred, op, rpc] of postCases) {
    const f = makeDeps();
    const body = op === 'set_prefs' ? { op, prefs: { weekly: false, monthly: true } } : { op };
    const res = await handle(new Request(`${SITE}/functions/v1/newsletter-manage`, {
      method: 'POST',
      headers: { Origin: SITE, Authorization: await credAuth(cred), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }), ENV, f.deps);
    assertEquals(res.status, 200, `${cred}/${op}`);
    assert(f.calls.includes(rpc), `${cred}/${op} -> ${rpc}`);
  }
});

Deno.test('AC-N1-31 GET peek per credential through parseCred', async () => {
  const handle = await load();
  const peekRpc: Record<string, string> = {
    challenge: 'challengePeek',
    prefs: 'getPrefs',
    unsub: 'peekUnsub',
    undo: '',
  };
  for (const cred of CREDS) {
    const f = makeDeps();
    await handle(new Request(`${SITE}/functions/v1/newsletter-manage?op=peek`, {
      method: 'GET',
      headers: { Origin: SITE, Authorization: await credAuth(cred) },
    }), ENV, f.deps);
    const expect = peekRpc[cred];
    if (expect) assertEquals(f.calls[0], expect, cred);
    else assertEquals(f.calls.length, 0, cred);
    assertEquals(f.calls.filter((x) => MUTATING.has(x)).length, 0);
  }
});

Deno.test('AC-N1-35 one-click POST urlencoded and multipart', async () => {
  const handle = await load();
  const { signNl } = await import('../_shared/nlToken.ts');
  const tok = await signNl(RING, { publicId: PID, version: 1, purpose: 'unsub', kid: 'k2', exp: 0 });
  for (const [label, req] of [
    ['urlencoded', new Request(`${SITE}/functions/v1/newsletter-manage?t=${encodeURIComponent(tok)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    })],
    ['multipart', (() => {
      const fd = new FormData();
      fd.set('List-Unsubscribe', 'One-Click');
      return new Request(`${SITE}/functions/v1/newsletter-manage?t=${encodeURIComponent(tok)}`, { method: 'POST', body: fd });
    })()],
  ] as const) {
    const f = makeDeps();
    const res = await handle(req, ENV, f.deps);
    assertEquals(res.status, 200, label);
    assertEquals(await res.text(), '', label);
    assertFalse(res.headers.has('Location'), label);
    assertEquals(f.unsubArgs.length, 1, label);
    assertEquals(f.unsubArgs[0]![2], null, `${label} p_exp`);
    assertEquals(f.unsubArgs[0]![3], false, `${label} p_issue_undo`);
  }
});

Deno.test('AC-N1-35 bad body, expired prefs token, same token twice', async () => {
  const handle = await load();
  const { signNl } = await import('../_shared/nlToken.ts');
  const expired = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp: nowS() - 10 });
  const f = makeDeps();
  let res = await handle(new Request(`${SITE}/functions/v1/newsletter-manage?t=${encodeURIComponent(expired)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'foo=bar',
  }), ENV, f.deps);
  assertEquals(res.status, 400);

  const f2 = makeDeps();
  res = await handle(new Request(`${SITE}/functions/v1/newsletter-manage?t=${encodeURIComponent(expired)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'List-Unsubscribe=One-Click',
  }), ENV, f2.deps);
  assertEquals(res.status, 200);
  assertEquals(f2.unsubArgs[0]![2], null);

  const f3 = makeDeps();
  for (let i = 0; i < 2; i++) {
    res = await handle(new Request(`${SITE}/functions/v1/newsletter-manage?t=${encodeURIComponent(expired)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    }), ENV, f3.deps);
    assertEquals(res.status, 200);
  }
  assertEquals(f3.unsubArgs.length, 2);
});

Deno.test('AC-N1-36 fresh_link expired prefs and unsub; tampered; unsub cannot get_prefs', async () => {
  const handle = await load();
  const { signNl } = await import('../_shared/nlToken.ts');
  const expired = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp: nowS() - 10 });
  const f = makeDeps();
  const res = await handle(postJson('fresh_link', `Nl t=${expired}`), ENV, f.deps);
  assertEquals(res.status, 200);
  assert(f.calls.includes('freshLink'));
  assert(f.fills.length > 0);
  assertStringIncludesPrefsToken(f.fills[0]!);

  const tampered = `${expired}x`;
  const f2 = makeDeps();
  assertEquals((await handle(postJson('fresh_link', `Nl t=${tampered}`), ENV, f2.deps)).status, 403);
  assertEquals(f2.calls.filter((x) => MUTATING.has(x)).length, 0);

  const unsub = await signNl(RING, { publicId: PID, version: 1, purpose: 'unsub', kid: 'k2', exp: 0 });
  const f3 = makeDeps();
  await handle(postJson('fresh_link', `Nl t=${unsub}`), ENV, f3.deps);
  assert(f3.calls.includes('freshLink'));

  const f4 = makeDeps();
  assertEquals((await handle(postJson('get_prefs', `Nl t=${unsub}`), ENV, f4.deps)).status, 403);
  assertEquals(f4.calls.length, 0);
});

function assertStringIncludesPrefsToken(payload: string) {
  const j = JSON.parse(payload) as { html?: string; text?: string };
  assert(/v1\.[0-9a-f-]+\.[1-9]\d*\.prefs\.k2\.\d{10}\./.test(j.html ?? j.text ?? ''), 'prefs token in outbox');
}

Deno.test('AC-N1-34 GET peek never mutates', async () => {
  const handle = await load();
  const f = makeDeps();
  await handle(new Request(`${SITE}/functions/v1/newsletter-manage?op=peek`, { method: 'GET', headers: { Origin: SITE, Authorization: await credAuth('prefs') } }), ENV, f.deps);
  assertEquals(f.calls.filter((x) => MUTATING.has(x)).length, 0);
});

Deno.test('AC-X-04 manage POST logs', async () => {
  const handle = await load();
  const f = makeDeps();
  await handle(postJson('get_prefs', await credAuth('prefs')), ENV, f.deps);
  for (const l of f.logs) assert(LINE_RE.test(l), l);
});

Deno.test('manage expired answer', async () => {
  const handle = await load();
  const { signNl } = await import('../_shared/nlToken.ts');
  const expPast = nowS() - 60;
  const expiredPrefs = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp: expPast });
  const expiredUndo = await signNl(RING, { publicId: PID, version: 1, purpose: 'undo', kid: 'k2', exp: expPast, nonce: NONCE });
  const authPrefs = `Nl t=${expiredPrefs}`;
  const authUndo = `Nl t=${expiredUndo}`;

  const expectExpired = async (res: Response, label: string) => {
    assertEquals(res.status, 200, label);
    assertEquals(await res.json(), { ok: false, code: 'expired' }, label);
  };
  const expectForbidden = async (res: Response, label: string) => {
    assertEquals(res.status, 403, label);
    assertEquals(await res.json(), { ok: false, code: 'forbidden' }, label);
  };

  for (const op of ['get_prefs', 'set_prefs', 'pause', 'delete', 'unsubscribe'] as const) {
    const f = makeDeps();
    const extra = op === 'set_prefs' ? { prefs: { weekly: true, monthly: true } } : {};
    const res = await handle(postJson(op, authPrefs, extra), ENV, f.deps);
    await expectExpired(res, `POST ${op}`);
    assertEquals(f.calls.length, 0, `POST ${op} no RPC`);
  }

  const fUndo = makeDeps();
  await expectExpired(await handle(postJson('undo', authUndo), ENV, fUndo.deps), 'POST undo');
  assertEquals(fUndo.calls.length, 0);

  const fPeek = makeDeps();
  await expectExpired(await handle(new Request(`${SITE}/functions/v1/newsletter-manage?op=peek`, {
    method: 'GET',
    headers: { Origin: SITE, Authorization: authPrefs },
  }), ENV, fPeek.deps), 'GET peek');
  assertEquals(fPeek.calls.length, 0);

  const fFresh = makeDeps();
  const freshRes = await handle(postJson('fresh_link', authPrefs), ENV, fFresh.deps);
  assertEquals(freshRes.status, 200);
  assertEquals(await freshRes.json(), { ok: true });
  assert(fFresh.calls.includes('freshLink'), 'fresh_link allows expired');

  const tampered = `${expiredPrefs}x`;
  const fTam = makeDeps();
  await expectForbidden(await handle(postJson('get_prefs', `Nl t=${tampered}`), ENV, fTam.deps), 'tampered');
  assertEquals(fTam.calls.length, 0);

  const bogusKid = await signNl(
    { current: 'k9', keys: { k9: RING.keys.k2 } },
    { publicId: PID, version: 1, purpose: 'prefs', kid: 'k9', exp: nowS() + 3600 },
  );
  const fKid = makeDeps();
  await expectForbidden(await handle(postJson('get_prefs', `Nl t=${bogusKid}`), ENV, fKid.deps), 'unknown kid');
  assertEquals(fKid.calls.length, 0);
});