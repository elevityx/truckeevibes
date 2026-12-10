// Newsletter N3 issue sender loop (Spec §7.3; AC-N3-02, -03, -04, -05, -06, -09, -15, AC-X-04) against a step-clock model of the
// §7.2 RPCs (issue_due, materialize, issue_claim, store_payload, prepare, mark, issue_skip, issue_finalize, release).
import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { loadRing, verifyNl } from '../_shared/nlToken.ts';
import type { IssueView } from '../_shared/nlEmail.ts';

type Handle = (req: Request, env: unknown, deps: unknown) => Promise<Response>;
const load = async () => (await import('./index.ts')).handle as Handle;
const { readSendEnv } = await import('./index.ts');

const LINE_RE = /^[a-z0-9_]{1,40}( \{("[a-z0-9_]+":[0-9]+,?)*\})?$/;
const CRON = 'cron_fixture_secret_value______';
const WORKER = '00000000-0000-4000-8000-000000000088';
const ISSUE = '00000000-0000-4000-8000-0000000000e1';
const T0 = Date.parse('2026-12-07T02:00:30Z');
const KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 100 + i)));
const RING = loadRing(JSON.stringify({ current: 'k1', keys: { k1: KEY } }))!;
const VIEW: IssueView = JSON.parse(Deno.readTextFileSync(new URL('../../tests/fixtures/nl_view_weekly.json', import.meta.url)));
const SITE = 'https://truckeevibes.com';
const FN = 'fixture-project.supabase.test';
const ENV = {
  cronSecret: CRON, resendKey: 'rk',
  issue: { ring: RING, siteUrl: SITE, fnHost: FN, nlFrom: 'TruckeeVibes <picks@mail.truckeevibes.com>', nlReplyTo: 'hello@truckeevibes.com' },
};
const rid = (n: number) => `00000000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`;
const pid = (n: number) => `00000000-0000-4000-8000-0000000003${String(n).padStart(2, '0')}`;
const enc = new TextEncoder();
async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

type Row = {
  id: string; publicId: string; version: number; email: string; payload: string | null; hash: string | null;
  state: 'queued' | 'attempting' | 'sent' | 'failed' | 'ambiguous' | 'skipped_revoked' | 'skipped_cap' | 'skipped_late';
  worker: string | null; leaseUntil: number; notBefore: number;
  revoked?: boolean; sendOff?: boolean;
};

interface MState { t: number; rows: Row[]; eventsTable: { title: string } }

function model(n: number, opts: {
  status?: 'locked' | 'sending'; pastCutoff?: boolean; view?: IssueView; materializeRows?: number;
  storeFalseFor?: number[]; fetch?: (body: string) => Response | Promise<Response>; fetchMs?: number;
  onPrepare?: (m: MState, ref: string) => void; stopAfterPrepare?: boolean;
} = {}) {
  const m = {
    t: T0,
    status: opts.status ?? 'locked',
    view: opts.view ?? VIEW,
    rows: Array.from({ length: n }, (_, i): Row => ({
      id: rid(i), publicId: pid(i), version: 1, email: `r${i}@example.test`, payload: null, hash: null, state: 'queued',
      worker: null, leaseUntil: 0, notBefore: 0,
    })),
    calls: [] as string[],
    fetches: [] as { key: string; body: string; at: number; callIdx: number }[],
    stores: [] as { ref: string; text: string; hashHex: string; callIdx: number }[],
    skips: [] as string[],
    sites: [] as string[],
    finalizes: 0,
    logs: [] as string[],
    eventsTable: { title: 'Wooten Brothers live' },   // a live row the worker must never read
  };
  const row = (ref: string) => m.rows.find((r) => `nl:${r.id}` === ref);
  const db = {
    workerBegin: () => { m.calls.push('workerBegin'); return Promise.resolve(true); },
    outboxClaim: () => { m.calls.push('outboxClaim'); return Promise.resolve([]); },
    release: (w: string) => {
      m.calls.push('release');
      let k = 0;
      for (const r of m.rows) if (r.worker === w && r.state === 'queued') { r.worker = null; r.leaseUntil = 0; k++; }
      return Promise.resolve(k);
    },
    issueDue: () => {
      m.calls.push('issueDue');
      if (m.status !== 'locked' && m.status !== 'sending') return Promise.resolve([]);
      return Promise.resolve([{ issue_id: ISSUE, code: m.view.code, status: m.status, rehearsal: false, past_cutoff: opts.pastCutoff ?? false,
        view: m.status === 'sending' ? m.view : null }]);
    },
    materialize: (id: string, site: string) => {
      m.calls.push('materialize');
      m.sites.push(site);
      assertEquals(id, ISSUE);
      if (m.status !== 'locked') return Promise.resolve({ rows: 0, view: null });
      m.status = 'sending';
      const rows = opts.materializeRows ?? m.rows.length;
      return Promise.resolve(rows ? { rows, view: m.view } : { rows: 0, view: null });
    },
    issueClaim: (id: string, w: string, limit: number) => {
      m.calls.push('issueClaim');
      assertEquals(id, ISSUE);
      const out = [];
      for (const r of m.rows) {
        if (out.length >= limit) break;
        const free = (r.state === 'queued' && r.notBefore <= m.t) || (r.state === 'attempting' && r.leaseUntil < m.t);
        if (!free) continue;
        r.worker = w; r.leaseUntil = m.t + 90_000;
        out.push({ id: r.id, public_id: r.publicId, version: r.version, masked: `${r.email[0]}•••@example.test`, email: r.email, payload_text: r.payload });
      }
      return Promise.resolve(out);
    },
    storePayload: async (ref: string, w: string, text: string, hash: Uint8Array) => {
      m.calls.push('storePayload');
      const r = row(ref)!;
      const idx = m.rows.indexOf(r);
      if (opts.storeFalseFor?.includes(idx)) return false;
      if (r.worker !== w || r.leaseUntil <= m.t || r.payload !== null) return false;
      if (hex(await sha256(text)) !== hex(hash)) return false;
      r.payload = text; r.hash = hex(hash);
      m.stores.push({ ref, text, hashHex: hex(hash), callIdx: m.calls.length });
      return true;
    },
    prepare: async (ref: string, w: string) => {
      m.calls.push('prepare');
      opts.onPrepare?.(m, ref);
      const r = row(ref);
      if (!r || r.worker !== w || r.leaseUntil <= m.t || !['queued', 'attempting'].includes(r.state)) return { go: false, code: 'lease' };
      if (r.sendOff) return { go: false, code: 'send_off' };
      if (r.revoked) { r.state = 'skipped_revoked'; r.payload = null; r.hash = null; return { go: false, code: 'revoked' }; }
      if (r.payload === null) return { go: false, code: 'lease' };
      if (hex(await sha256(r.payload)) !== r.hash) { r.state = 'skipped_revoked'; return { go: false, code: 'gate' }; }
      r.state = 'attempting';
      return { go: true };
    },
    mark: (ref: string, w: string, result: string, _pid: string | null, _err: string | null, ra?: number) => {
      m.calls.push('mark');
      const r = row(ref);
      if (!r || r.worker !== w || r.state !== 'attempting') return Promise.resolve();
      if (result === 'rate_limited') { r.state = 'queued'; r.notBefore = m.t + (ra ?? 2) * 1000; r.worker = null; }
      else r.state = result as Row['state'];
      return Promise.resolve();
    },
    issueSkip: (id: string, reason: string) => {
      m.calls.push('issueSkip');
      m.skips.push(`${id}:${reason}`);
      for (const r of m.rows) if (r.state === 'queued') r.state = 'skipped_revoked';
      return Promise.resolve();
    },
    issueFinalize: (id: string) => {
      m.calls.push('issueFinalize');
      assertEquals(id, ISSUE);
      m.finalizes++;
      return Promise.resolve({ ok: true });
    },
  };
  const deps = {
    now: () => new Date(m.t),
    workerId: WORKER,
    stopAfterPrepare: opts.stopAfterPrepare ?? false,
    log: (c: string, k?: Record<string, number>) => m.logs.push(k ? `${c} ${JSON.stringify(k)}` : c),
    fetch: async (_u: string, init?: RequestInit) => {
      const body = String(init?.body);
      m.fetches.push({ key: String(new Headers(init?.headers).get('Idempotency-Key')), body, at: m.t - T0, callIdx: m.calls.length });
      m.t += opts.fetchMs ?? 50;
      return opts.fetch ? await opts.fetch(body) : new Response('{"id":"re_1"}', { status: 200 });
    },
    sleep: (ms: number) => { m.t += ms; return Promise.resolve(); },
    db,
  };
  return { m, deps };
}

const post = () => new Request('https://fn.test/send', { method: 'POST', headers: { Authorization: `Bearer ${CRON}` } });

Deno.test('AC-N3-02 one Resend request per row, Idempotency-Key nl:<id>, tag nl_ref; no batch endpoint anywhere', async () => {
  const handle = await load();
  const { m, deps } = model(3);
  await handle(post(), ENV, deps);
  assertEquals(m.fetches.map((f) => f.key), [`nl:${rid(0)}`, `nl:${rid(1)}`, `nl:${rid(2)}`]);
  for (const [i, f] of m.fetches.entries()) {
    assertEquals(JSON.parse(f.body).tags, [{ name: 'nl_ref', value: `nl_${rid(i)}` }]); // Resend tag rule: no ':' (owner rehearsal 422)
    assertEquals(JSON.parse(f.body).to, `r${i}@example.test`);
  }
  assertEquals(m.rows.map((r) => r.state), ['sent', 'sent', 'sent']);
  assertEquals(m.finalizes, 1, 'finalize after the batch');
  const hits: string[] = [];
  const walk = (dir: URL) => {
    for (const e of Deno.readDirSync(dir)) {
      const u = new URL(e.name + (e.isDirectory ? '/' : ''), dir);
      if (e.isDirectory) walk(u);
      else if (/\.(ts|js|json|sql)$/.test(e.name) && !e.name.endsWith('_test.ts') && Deno.readTextFileSync(u).includes('emails/batch')) hits.push(u.pathname);
    }
  };
  walk(new URL('../', import.meta.url));
  walk(new URL('../../migrations/', import.meta.url));
  assertEquals(hits, []);
});

Deno.test('AC-N3-03 first attempt: payload stored before the call; body bytes equal the stored text; sha256(body) = gate hash', async () => {
  const handle = await load();
  const { m, deps } = model(2);
  await handle(post(), ENV, deps);
  assertEquals(m.fetches.length, 2);
  for (const [i, f] of m.fetches.entries()) {
    const s = m.stores.find((x) => x.ref === `nl:${rid(i)}`)!;
    assert(s.callIdx < f.callIdx, 'stored before the provider call');
    assertEquals(enc.encode(f.body), enc.encode(m.rows[i]!.payload!), 'HTTP body bytes = stored payload_text bytes');
    assertEquals(hex(await sha256(f.body)), m.rows[i]!.hash, 'sha256(body) = gate_ok_hash');
    assertEquals(s.text, f.body);
  }
});

Deno.test('AC-N3-03 a store that returns false -> no provider call for that row', async () => {
  const handle = await load();
  const { m, deps } = model(3, { storeFalseFor: [1] });
  await handle(post(), ENV, deps);
  assertEquals(m.fetches.map((f) => f.key), [`nl:${rid(0)}`, `nl:${rid(2)}`]);
  assertEquals(m.rows[1]!.state, 'queued');
});

Deno.test('AC-N3-03 crash after attempting: the next wake resends identical bytes with the same key and stores nothing new', async () => {
  const handle = await load();
  const { m, deps } = model(1, { stopAfterPrepare: true });
  await handle(post(), ENV, deps);
  assertEquals(m.fetches.length, 0);
  assertEquals(m.rows[0]!.state, 'attempting');
  const stored = m.rows[0]!.payload!;
  const storesBefore = m.stores.length;
  m.t += 91_000;
  m.status = 'sending';
  await handle(post(), ENV, { ...deps, stopAfterPrepare: false });
  assertEquals(m.fetches.length, 1);
  assertEquals(enc.encode(m.fetches[0]!.body), enc.encode(stored));
  assertEquals(m.fetches[0]!.key, `nl:${rid(0)}`);
  assertEquals(m.stores.length, storesBefore, 'a stored payload is never re-rendered');
});

Deno.test('AC-N3-04 5xx -> ambiguous and never re-attempted', async () => {
  const handle = await load();
  const { m, deps } = model(1, { fetch: () => new Response('', { status: 502 }) });
  await handle(post(), ENV, deps);
  assertEquals(m.rows[0]!.state, 'ambiguous');
  m.t += 600_000;
  await handle(post(), ENV, deps);
  assertEquals(m.fetches.length, 1);
});

Deno.test('AC-N3-05 a revoked row (unsubscribe/pause/suppression before prepare) gets no provider call', async () => {
  const handle = await load();
  const { m, deps } = model(3);
  m.rows[1]!.revoked = true;
  await handle(post(), ENV, deps);
  assertEquals(m.fetches.map((f) => f.key), [`nl:${rid(0)}`, `nl:${rid(2)}`]);
  assertEquals(m.rows[1]!.state, 'skipped_revoked');
  assertEquals(m.rows[1]!.payload, null);
});

Deno.test('AC-N3-06 send_off mid-batch: no call, the row stays queued, the loop does not spin', async () => {
  const handle = await load();
  const { m, deps } = model(3, { onPrepare: (mm, ref) => { if (ref === `nl:${rid(1)}`) { for (const r of mm.rows.slice(1)) r.sendOff = true; } } });
  await handle(post(), ENV, deps);
  assertEquals(m.fetches.map((f) => f.key), [`nl:${rid(0)}`]);
  assertEquals(m.rows.map((r) => r.state), ['sent', 'queued', 'queued']);
  assert(m.calls.filter((c) => c === 'issueClaim').length <= 2, `claims: ${m.calls.filter((c) => c === 'issueClaim').length}`);
});

Deno.test('AC-N3-09 every payload renders from the frozen view only: a live event edit between recipients changes nothing', async () => {
  const handle = await load();
  const { m, deps } = model(2, { onPrepare: (mm, ref) => { if (ref === `nl:${rid(0)}`) mm.eventsTable.title = 'Wooten Brothers moved'; } });
  await handle(post(), ENV, deps);
  const [a, b] = m.fetches.map((f) => JSON.parse(f.body));
  for (const p of [a, b]) {
    assertStringIncludes(p.html, 'Wooten Brothers live');
    assertStringIncludes(p.html, 'href="https://organizer.example.test/show"');
    assertStringIncludes(p.text, 'WED DEC 9 · 8 pm');
    assertStringIncludes(p.text, 'Nl Send Hall · Truckee');
    assert(!p.html.includes('moved'));
  }
  assertEquals(a.html.replaceAll(/#t=[^"]+/g, '#t=X'), b.html.replaceAll(/#t=[^"]+/g, '#t=X'), 'same body apart from the per-recipient tokens');
  const allowed = new Set(['workerBegin', 'outboxClaim', 'release', 'issueDue', 'materialize', 'issueClaim', 'storePayload', 'prepare', 'mark',
    'issueSkip', 'issueFinalize']);
  assertEquals(m.calls.filter((c) => !allowed.has(c)), [], 'only the §7.2 RPCs; no event read');
});

Deno.test('AC-N3-15 payload: one-click header with the row\'s unsub token, prefs link token (60 d), reply_to hello@', async () => {
  const handle = await load();
  const { m, deps } = model(1);
  await handle(post(), ENV, deps);
  const p = JSON.parse(m.fetches[0]!.body);
  assertEquals(p.reply_to, 'hello@truckeevibes.com');
  assertEquals(Object.keys(p.headers).sort(), ['List-Unsubscribe', 'List-Unsubscribe-Post']);
  assertEquals(p.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  const one = /^<https:\/\/fixture-project\.supabase\.test\/functions\/v1\/newsletter-manage\?t=([^>]+)>$/.exec(p.headers['List-Unsubscribe']);
  assert(one, p.headers['List-Unsubscribe']);
  const unsub = await verifyNl(RING, decodeURIComponent(one[1]!), Math.floor(T0 / 1000));
  assert(unsub.ok && unsub.c.purpose === 'unsub' && unsub.c.exp === 0 && unsub.c.publicId === pid(0) && unsub.c.version === 1);
  const prefsTok = /\/newsletter\/manage\/#t=([^"\s]+)/.exec(p.html)![1]!;
  const prefs = await verifyNl(RING, decodeURIComponent(prefsTok), Math.floor(T0 / 1000));
  assert(prefs.ok && prefs.c.purpose === 'prefs' && prefs.c.exp === Math.floor(T0 / 1000) + 60 * 86400);
  assertEquals(p.subject, VIEW.subject);
});

Deno.test('§7.3 content gate refusal -> svc_nl_issue_skip(content_gate), nothing stored or sent, no finalize', async () => {
  const handle = await load();
  const v = structuredClone(VIEW);
  v.picks[0]!.line = 'BIG SALE TODAY ONLY';
  const { m, deps } = model(2, { view: v });
  await handle(post(), ENV, deps);
  assertEquals(m.skips, [`${ISSUE}:content_gate`]);
  assertEquals(m.fetches.length, 0);
  assertEquals(m.stores.length, 0);
  assertEquals(m.finalizes, 0);
  assert(m.logs.includes('send_content_gate'));
});

Deno.test('Amendment N3a-1 #4 materialize gets the configured SITE_URL origin (site-class pick links share it)', async () => {
  const handle = await load();
  const { m, deps } = model(1);
  await handle(post(), ENV, deps);
  const staging = { ...ENV, issue: { ...ENV.issue, siteUrl: 'https://staging.truckeevibes.test' } };
  const b = model(1, { materializeRows: 0 });
  await handle(post(), staging, b.deps);
  assertEquals([...m.sites, ...b.m.sites], [SITE, 'https://staging.truckeevibes.test']);
});

Deno.test('§7.3 past_cutoff -> finalize only; materialize rows 0 -> no claim', async () => {
  const handle = await load();
  const a = model(1, { status: 'sending', pastCutoff: true });
  await handle(post(), ENV, a.deps);
  assertEquals(a.m.calls.filter((c) => ['issueClaim', 'materialize'].includes(c)), []);
  assertEquals(a.m.finalizes, 1);
  const b = model(1, { materializeRows: 0 });
  await handle(post(), ENV, b.deps);
  assertEquals(b.m.calls.filter((c) => c === 'issueClaim'), []);
  assertEquals(b.m.fetches.length, 0);
});

Deno.test('§7.3 time guards: under 12 s left before a row -> release and exit; under 11 s after go -> no call', async () => {
  const handle = await load();
  const a = model(2, { onPrepare: () => {} });
  a.m.t = T0;
  const d = { ...a.deps, now: () => new Date(a.m.t) };
  const claim0 = a.deps.db.issueClaim;
  a.deps.db.issueClaim = async (i: string, w: string, l: number) => { const r = await claim0(i, w, l); a.m.t = T0 + 33_100; return r; };
  await handle(post(), ENV, d);
  assertEquals(a.m.fetches.length, 0);
  assert(a.m.calls.includes('release'));
  const b = model(1, { onPrepare: (mm) => { mm.t = T0 + 34_500; } });
  await handle(post(), ENV, b.deps);
  assertEquals(b.m.fetches.length, 0);
  assertEquals(b.m.rows[0]!.state, 'attempting', 'left for the lease-expiry reclaim');
});

Deno.test('§7.3 without issue config the outbox part still runs and the issue part is skipped', async () => {
  const handle = await load();
  const { m, deps } = model(1);
  await handle(post(), { cronSecret: CRON, resendKey: 'rk' }, deps);
  assertEquals(m.calls.filter((c) => c === 'issueDue'), []);
});

Deno.test('readSendEnv: NL_REPLY_TO defaults to hello@truckeevibes.com; the ring and function host are required', () => {
  const keep = ['NL_CRON_SECRET', 'RESEND_API_KEY', 'NL_HMAC_KEYS', 'SUPABASE_URL', 'NL_REPLY_TO', 'NL_FROM', 'SITE_URL'].map((k) => [k, Deno.env.get(k)] as const);
  try {
    Deno.env.set('NL_CRON_SECRET', CRON);
    Deno.env.set('RESEND_API_KEY', 'rk');
    Deno.env.delete('NL_REPLY_TO');
    Deno.env.delete('NL_HMAC_KEYS');
    Deno.env.set('SUPABASE_URL', 'https://fixture-project.supabase.test');
    assertEquals(readSendEnv(), null, 'no ring -> config');
    Deno.env.set('NL_HMAC_KEYS', JSON.stringify({ current: 'k1', keys: { k1: KEY } }));
    const e = readSendEnv()!;
    assertEquals(e.issue.nlReplyTo, 'hello@truckeevibes.com');
    assertEquals(e.issue.fnHost, 'fixture-project.supabase.test');
    Deno.env.delete('SUPABASE_URL');
    assertEquals(readSendEnv(), null, 'no function host -> config');
  } finally {
    for (const [k, v] of keep) (v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v));
  }
});

Deno.test('AC-X-04 issue sender logs: codes and integer counts only; no address, token, URL or body', async () => {
  const handle = await load();
  const runs = [model(3, { fetch: (b) => (b.includes(rid(1)) ? new Response('', { status: 503 }) : new Response('{"id":"re_1"}', { status: 200 })) }),
    model(1, { storeFalseFor: [0] }), model(2, { view: { ...structuredClone(VIEW), intro: 'Buy now at the door' } })];
  for (const { m, deps } of runs) {
    await handle(post(), ENV, deps);
    assert(m.logs.length > 0);
    for (const l of m.logs) {
      assert(LINE_RE.test(l), l);
      assert(!/@|https?:|v1\.|nl:/.test(l), l);
    }
  }
});
