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
// ---- N1b-3: remaining item-13 cases and the §16.6 item 2 response contract.
const NOW_S = nowS();

async function verifyTok(tok: unknown, purpose: string) {
  const { verifyNl } = await import('../_shared/nlToken.ts');
  assert(typeof tok === 'string', `${purpose} token string`);
  const v = await verifyNl(RING, tok, NOW_S);
  assert(v.ok, `${purpose} token verifies`);
  assertEquals(v.c.purpose, purpose);
  assertEquals(v.c.publicId, PID);
  return v.c;
}

Deno.test('AC-N1-31 forbidden pairs -> 403 forbidden body and zero RPC calls of any kind', async () => {
  const handle = await load();
  for (const cred of CREDS) {
    for (const op of OPS) {
      if (op !== 'peek' && ALLOWED[cred].has(op)) continue;
      const f = makeDeps();
      const res = await handle(postJson(op, await credAuth(cred)), ENV, f.deps);
      assertEquals(res.status, 403, `${cred}/${op}`);
      assertEquals(await res.json(), { ok: false, code: 'forbidden' }, `${cred}/${op}`);
      assertEquals(f.calls, [], `${cred}/${op}`);
    }
  }
});

Deno.test('AC-N1-31 allowed ops answer the item-2 response contract', async () => {
  const handle = await load();
  const prefsShape = (p: { weekly: boolean; monthly: boolean }, paused: string | null) => ({
    ok: true, purpose: 'prefs', masked: 'a•••@example.test', status: 'active', prefs: p, paused_until: paused,
  });
  const run = async (cred: typeof CREDS[number], op: string, extra: Record<string, unknown> = {}) => {
    const f = makeDeps();
    const res = await handle(postJson(op, await credAuth(cred), extra), ENV, f.deps);
    assertEquals(res.status, 200, `${cred}/${op}`);
    assertEquals(res.headers.get('Cache-Control'), 'no-store');
    assertEquals(res.headers.get('Referrer-Policy'), 'no-referrer');
    return await res.json() as Record<string, unknown>;
  };
  const conf = await run('challenge', 'confirm');
  assertEquals(Object.keys(conf).sort(), ['ok', 'prefs_token']);
  const cc = await verifyTok(conf.prefs_token, 'prefs');
  assertEquals(cc.exp, NOW_S + 60 * 86400);
  assertEquals(await run('prefs', 'get_prefs'), prefsShape({ weekly: true, monthly: true }, null));
  assertEquals(await run('prefs', 'set_prefs', { prefs: { weekly: false, monthly: true } }), prefsShape({ weekly: false, monthly: true }, null));
  assertEquals(await run('prefs', 'pause'), prefsShape({ weekly: true, monthly: true }, '2026-12-30'));
  assertEquals(await run('prefs', 'delete'), { ok: true });
  for (const cred of ['prefs', 'unsub'] as const) {
    const u = await run(cred, 'unsubscribe');
    assertEquals(Object.keys(u).sort(), ['ok', 'undo_token']);
    const uc = await verifyTok(u.undo_token, 'undo');
    assertEquals(uc.nonce, NONCE);
    assertEquals(uc.exp, Math.floor(Date.parse('2027-01-01T12:00:00Z') / 1000));
    assertEquals(await run(cred, 'fresh_link'), { ok: true });
  }
  const und = await run('undo', 'undo');
  assertEquals(Object.keys(und).sort(), ['ok', 'prefs_token']);
  await verifyTok(und.prefs_token, 'prefs');
});

Deno.test('AC-N1-31 GET peek answers per credential', async () => {
  const handle = await load();
  const expect: Record<string, unknown> = {
    challenge: { ok: true, masked: 'a•••@example.test', intent: { prefs: { weekly: true, monthly: true } } },
    prefs: { ok: true, purpose: 'prefs', masked: 'a•••@example.test', status: 'active', prefs: { weekly: true, monthly: true }, paused_until: null },
    unsub: { ok: true, purpose: 'unsub', masked: 'a•••@example.test', status: 'active' },
    undo: { ok: true, purpose: 'undo' },
  };
  for (const cred of CREDS) {
    const f = makeDeps();
    const res = await handle(new Request(`${SITE}/functions/v1/newsletter-manage?op=peek`, {
      method: 'GET', headers: { Origin: SITE, Authorization: await credAuth(cred) },
    }), ENV, f.deps);
    assertEquals(res.status, 200, cred);
    assertEquals(await res.json(), expect[cred], cred);
  }
});

Deno.test('AC-N1-34 HEAD peek: same status and headers as GET, no body, never mutates', async () => {
  const handle = await load();
  for (const cred of CREDS) {
    const auth = await credAuth(cred);
    const fg = makeDeps();
    const g = await handle(new Request(`${SITE}/functions/v1/newsletter-manage?op=peek`, { method: 'GET', headers: { Origin: SITE, Authorization: auth } }), ENV, fg.deps);
    const fh = makeDeps();
    const h = await handle(new Request(`${SITE}/functions/v1/newsletter-manage?op=peek`, { method: 'HEAD', headers: { Origin: SITE, Authorization: auth } }), ENV, fh.deps);
    assertEquals(h.status, g.status, cred);
    assertEquals([...h.headers.entries()].sort(), [...g.headers.entries()].sort(), cred);
    assertEquals(await h.text(), '', cred);
    assertEquals(fh.calls.filter((x) => MUTATING.has(x)), [], cred);
  }
});

Deno.test('AC-N1-34 manage OPTIONS: listed CORS headers from SITE_URL, none from another origin', async () => {
  const handle = await load();
  const f = makeDeps();
  const ok = await handle(new Request(`${SITE}/functions/v1/newsletter-manage`, { method: 'OPTIONS', headers: { Origin: SITE } }), ENV, f.deps);
  assertEquals(ok.status, 204);
  assertEquals(ok.headers.get('Access-Control-Allow-Origin'), SITE);
  assertEquals(ok.headers.get('Access-Control-Allow-Methods'), 'GET, POST');
  assertEquals(ok.headers.get('Access-Control-Allow-Headers'), 'authorization, content-type');
  assertEquals(ok.headers.get('Access-Control-Max-Age'), '600');
  assertEquals(ok.headers.get('Vary'), 'Origin');
  const bad = await handle(new Request(`${SITE}/functions/v1/newsletter-manage`, { method: 'OPTIONS', headers: { Origin: 'https://evil.test' } }), ENV, f.deps);
  assertEquals(bad.status, 204);
  assertEquals([...bad.headers.keys()].filter((k) => k.startsWith('access-control-')), []);
  assertEquals(f.calls, []);
});

Deno.test('AC-N1-36 fresh_link mail carries a new valid prefs token addressed to the RPC email', async () => {
  const handle = await load();
  const { signNl } = await import('../_shared/nlToken.ts');
  const expired = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp: NOW_S - 10 });
  const f = makeDeps();
  const res = await handle(postJson('fresh_link', `Nl t=${expired}`), ENV, f.deps);
  assertEquals(await res.json(), { ok: true });
  assertEquals(f.fills.length, 1);
  const mail = JSON.parse(f.fills[0]!) as { to: string; text: string };
  assertEquals(mail.to, 'a@example.test');
  const tok = /(v1\.[0-9a-f-]{36}\.\d+\.prefs\.k\d+\.\d{10}\.[A-Za-z0-9_-]+)/.exec(mail.text)?.[1];
  const c = await verifyTok(tok, 'prefs');
  assertEquals(c.exp, NOW_S + 60 * 86400);
});

Deno.test('fresh_link answers {ok:true} when the outbox fill fails; logs a code only', async () => {
  const handle = await load();
  const { RpcError } = await import('../_shared/db.ts');
  for (const err of [new RpcError('rpc svc_nl_outbox_fill failed', '40001'), new Error('boom')]) {
    const f = makeDeps();
    f.deps.db.outboxFill = () => Promise.reject(err);
    const res = await handle(postJson('fresh_link', await credAuth('prefs')), ENV, f.deps);
    assertEquals(res.status, 200);
    assertEquals(await res.json(), { ok: true });
    assert(f.logs.includes('manage_fill_fail'), JSON.stringify(f.logs));
    for (const l of f.logs) assert(LINE_RE.test(l), l);
  }
});

Deno.test('AC-UB6-02 confirm already passes already:true with prefs_token', async () => {
  const handle = await load();
  const f = makeDeps();
  f.deps.db.confirm = () => Promise.resolve({ ok: true, public_id: PID, version: 1, already: true });
  const res = await handle(postJson('confirm', await credAuth('challenge')), ENV, f.deps);
  assertEquals(res.status, 200);
  const body = await res.json() as Record<string, unknown>;
  assertEquals(body.ok, true);
  assertEquals(body.already, true);
  assert(typeof body.prefs_token === 'string');
  assertEquals(f.logs, ['manage_ok']);
});

Deno.test('confirm and undo failures answer only {ok:false, code}', async () => {
  const handle = await load();
  const raw = { ok: false, code: 'used', public_id: PID, version: 3, undo_nonce: NONCE, email: 'a@example.test' };
  const fc = makeDeps();
  fc.deps.db.confirm = () => Promise.resolve(raw as never);
  const rc = await handle(postJson('confirm', await credAuth('challenge')), ENV, fc.deps);
  assertEquals(rc.status, 200);
  assertEquals(await rc.json(), { ok: false, code: 'used' });
  const fu = makeDeps();
  fu.deps.db.undo = () => Promise.resolve({ ...raw, code: 'gone' } as never);
  const ru = await handle(postJson('undo', await credAuth('undo')), ENV, fu.deps);
  assertEquals(ru.status, 200);
  assertEquals(await ru.json(), { ok: false, code: 'gone' });
});
