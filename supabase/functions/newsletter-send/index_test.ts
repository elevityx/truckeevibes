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
// ---- Step-clock model of the §3.2 worker RPCs (mirrors svc_nl_worker_begin / outbox_claim / release / prepare / mark).
// Time only moves when a fake step says so, so each AC-N1-38 boundary is hit exactly.
type MRow = {
  id: string; payload: string; state: 'queued' | 'attempting' | 'sent' | 'failed' | 'ambiguous' | 'skipped_revoked';
  worker: string | null; leaseUntil: number | null; notBefore: number; revoked: boolean;
};

const T0 = Date.parse('2026-12-02T10:00:00Z');
const rid = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const payloadFor = (id: string) => PAYLOAD.replace(OB_ID, id);

function model(n: number, opts: {
  rate?: number;
  onClaim?: (m: ReturnType<typeof model>, claimNo: number) => void;
  onPrepare?: (m: ReturnType<typeof model>, ref: string) => void;
  fetchMs?: number;
  fetchResult?: () => Promise<Response>;
  beginFalseOn?: number;
} = {}) {
  const m = {
    t: T0,
    rows: Array.from({ length: n }, (_, i): MRow => ({
      id: rid(i), payload: payloadFor(rid(i)), state: 'queued', worker: null, leaseUntil: null, notBefore: 0, revoked: false,
    })),
    wl: { worker: null as string | null, until: 0 },
    begins: 0,
    claims: 0,
    reservations: [] as string[],
    fetches: [] as { at: number; key: string; body: string }[],
    sleeps: [] as number[],
    releases: [] as { worker: string; n: number; at: number }[],
    marks: [] as unknown[][],
    logs: [] as string[],
    deps(workerId = WORKER) {
      return {
        now: () => new Date(m.t),
        workerId,
        stopAfterPrepare: false,
        sendRatePerS: opts.rate,
        log: (c: string, k?: Record<string, number>) => m.logs.push(k ? `${c} ${JSON.stringify(k)}` : c),
        fetch: async (_u: string, init?: RequestInit) => {
          m.fetches.push({ at: m.t - T0, key: String(new Headers(init?.headers).get('Idempotency-Key')), body: String(init?.body) });
          m.t += opts.fetchMs ?? 0;
          return opts.fetchResult ? await opts.fetchResult() : new Response(JSON.stringify({ id: 're_1' }), { status: 200 });
        },
        sleep: (ms: number) => { m.sleeps.push(ms); m.t += ms; return Promise.resolve(); },
        db: {
          workerBegin: (w: string) => {
            m.begins++;
            if (opts.beginFalseOn === m.begins) return Promise.resolve(false);
            if (m.wl.worker === null || m.wl.until <= m.t || m.wl.worker === w) {
              m.wl = { worker: w, until: m.t + 60_000 };
              return Promise.resolve(true);
            }
            return Promise.resolve(false);
          },
          outboxClaim: (w: string, limit: number) => {
            m.claims++;
            const out: { id: string; payload_text: string }[] = [];
            for (const r of m.rows) {
              if (out.length >= limit) break;
              const free = (r.state === 'queued' && r.notBefore <= m.t && (r.worker === null || r.worker === w || (r.leaseUntil ?? 0) < m.t)) ||
                (r.state === 'attempting' && (r.leaseUntil ?? 0) < m.t);
              if (!free) continue;
              r.worker = w; r.leaseUntil = m.t + 90_000;
              out.push({ id: r.id, payload_text: r.payload });
            }
            opts.onClaim?.(m, m.claims);
            return Promise.resolve(out);
          },
          release: (w: string) => {
            let k = 0;
            for (const r of m.rows) if (r.worker === w && r.state === 'queued') { r.worker = null; r.leaseUntil = null; k++; }
            m.releases.push({ worker: w, n: k, at: m.t - T0 });
            return Promise.resolve(k);
          },
          prepare: (ref: string, w: string) => {
            opts.onPrepare?.(m, ref);
            const r = m.rows.find((x) => `ob:${x.id}` === ref);
            if (!r || r.worker !== w || (r.leaseUntil ?? 0) <= m.t || !['queued', 'attempting'].includes(r.state)) {
              return Promise.resolve({ go: false, code: 'lease' });
            }
            if (r.revoked) { r.state = 'skipped_revoked'; return Promise.resolve({ go: false, code: 'revoked' }); }
            if (!m.reservations.includes(ref)) m.reservations.push(ref);
            r.state = 'attempting';
            return Promise.resolve({ go: true });
          },
          mark: (ref: string, w: string, result: string, pid: string | null, err: string | null, ra?: number) => {
            m.marks.push([ref, result, pid, err, ra, m.t - T0]);
            const r = m.rows.find((x) => `ob:${x.id}` === ref);
            if (!r || r.worker !== w) return Promise.resolve();
            if (result === 'rate_limited') {
              r.state = 'queued'; r.notBefore = m.t + (ra ?? 2) * 1000; r.worker = null; r.leaseUntil = null;
            } else {
              r.state = result as MRow['state'];
            }
            return Promise.resolve();
          },
        },
      };
    },
  };
  return m;
}

const ENV = { cronSecret: CRON, resendKey: 'rk' };

Deno.test('AC-N1-38 guard 1: 33.1 s elapsed -> no provider call, release, rows claimable at once', async () => {
  const handle = await load();
  const m = model(2, { onClaim: (mm, k) => { if (k === 1) mm.t = T0 + 33_100; } });
  const res = await handle(post(), ENV, m.deps());
  assertEquals(res.status, 200);
  assertEquals(m.fetches.length, 0);
  assertEquals(m.releases.length, 1);
  assertEquals(m.releases[0]!.worker, WORKER);
  assertEquals(m.releases[0]!.n, 2);
  assertEquals(m.rows.map((r) => [r.state, r.worker]), [['queued', null], ['queued', null]]);
  // A different worker (after this one's nl_worker lease ends) claims both rows at once.
  m.t += 60_000;
  await handle(post(), ENV, m.deps('00000000-0000-4000-8000-000000000077'));
  assertEquals(m.fetches.map((f) => f.key), [`ob:${rid(0)}`, `ob:${rid(1)}`]);
});

Deno.test('AC-N1-38 guard 2: go at 34.5 s -> no HTTP call; resent later from stored payload, same key', async () => {
  const handle = await load();
  let first = true;
  const m = model(1, { onPrepare: (mm) => { if (first) { first = false; mm.t = T0 + 34_500; } } });
  await handle(post(), ENV, m.deps());
  assertEquals(m.fetches.length, 0);
  assertEquals(m.rows[0]!.state, 'attempting');
  assert(m.logs.includes('send_too_late'));
  assertEquals(m.releases.length, 1);
  m.t += 90_001; // attempting lease expires
  await handle(post(), ENV, m.deps());
  assertEquals(m.fetches.length, 1);
  assertEquals(m.fetches[0]!.body, payloadFor(rid(0)));
  assertEquals(m.fetches[0]!.key, `ob:${rid(0)}`);
  assertEquals(m.reservations, [`ob:${rid(0)}`]);
});

Deno.test('AC-N1-38 pacing: 1000/rate ms between provider calls', async () => {
  const handle = await load();
  const m = model(3, { fetchMs: 100 });
  await handle(post(), ENV, m.deps());
  assertEquals(m.fetches.length, 3);
  for (let i = 1; i < m.fetches.length; i++) assert(m.fetches[i]!.at - m.fetches[i - 1]!.at >= 500, `gap ${i}`);
  assert(m.sleeps.length >= 2 && m.sleeps.every((s) => s === 500), JSON.stringify(m.sleeps));
});

Deno.test('AC-N1-38 pacing: no further call fits -> no wait, no new batch, release and exit', async () => {
  const handle = await load();
  // After the first call 12.3 s remain: more than the 12 s guard, less than 12 s + 500 ms pacing.
  const m = model(5, { fetchResult: () => Promise.resolve(new Response('{"id":"re_1"}', { status: 200 })) });
  const d = m.deps();
  const f0 = d.fetch;
  d.fetch = async (u: string, i?: RequestInit) => { const r = await f0(u, i); if (m.fetches.length === 1) m.t = T0 + 32_700; return r; };
  await handle(post(), ENV, d);
  assertEquals(m.fetches.map((f) => f.at), [0]);
  assertEquals(m.sleeps, []);
  assertEquals(m.claims, 1);
  assertEquals(m.releases.length, 1);
  assertEquals(m.releases[0]!.n, 4);
});

Deno.test('AC-N1-38 rate 1: guard at 32.9 s, go at 33.5 s -> call made, ends by 43.5 s, no pacing wait', async () => {
  const handle = await load();
  const m = model(2, {
    rate: 1,
    fetchMs: 10_000,
    fetchResult: () => Promise.reject(new DOMException('timeout', 'TimeoutError')),
    onClaim: (mm, k) => { if (k === 1) mm.t = T0 + 32_900; },
    onPrepare: (mm) => { if (mm.t - T0 < 33_500) mm.t = T0 + 33_500; },
  });
  await handle(post(), ENV, m.deps());
  assertEquals(m.fetches.map((f) => f.at), [33_500]);
  assertEquals(m.marks.map((x) => [x[1], x[5]]), [['ambiguous', 43_500]]);
  assertEquals(m.sleeps, []);
  assertEquals(m.releases.length, 1);
  assert(m.t - T0 <= 44_000);
});

Deno.test('AC-N1-38 lost lease on renewal -> release and exit', async () => {
  const handle = await load();
  // begin #1 = entry, #2 = first loop renewal, #3 = second renewal (lost).
  const m = model(3, { beginFalseOn: 3 });
  const d = m.deps();
  const claim0 = d.db.outboxClaim;
  d.db.outboxClaim = (w: string, _l: number) => claim0(w, 1);
  await handle(post(), ENV, d);
  assertEquals(m.fetches.length, 1);
  assertEquals(m.claims, 1);
  assertEquals(m.releases.length, 1);
  assertEquals(m.releases[0]!.worker, WORKER);
});

Deno.test('AC-N1-38 429 -> queued with not_before +3 s; retry reuses the reservation', async () => {
  const handle = await load();
  let n429 = 1;
  const m = model(1, {
    fetchResult: () => Promise.resolve(n429-- > 0
      ? new Response('', { status: 429, headers: { 'Retry-After': '3' } })
      : new Response('{"id":"re_2"}', { status: 200 })),
  });
  await handle(post(), ENV, m.deps());
  assertEquals(m.marks[0]!.slice(0, 5), [`ob:${rid(0)}`, 'rate_limited', null, 'http_429', 3]);
  assertEquals(m.rows[0]!.state, 'queued');
  assertEquals(m.rows[0]!.notBefore, T0 + (m.marks[0]![5] as number) + 3000);
  m.t = m.rows[0]!.notBefore;
  await handle(post(), ENV, m.deps());
  assertEquals(m.fetches.length, 2);
  assertEquals(m.fetches[1]!.key, `ob:${rid(0)}`);
  assertEquals(m.fetches[1]!.body, m.fetches[0]!.body);
  assertEquals(m.reservations, [`ob:${rid(0)}`]);
  assertEquals(m.rows[0]!.state, 'sent');
});

Deno.test('AC-N1-38 429 retry after challenge consumed -> revoked, no send', async () => {
  const handle = await load();
  const m = model(1, { fetchResult: () => Promise.resolve(new Response('', { status: 429, headers: { 'Retry-After': '3' } })) });
  await handle(post(), ENV, m.deps());
  assertEquals(m.fetches.length, 1);
  m.rows[0]!.revoked = true;
  m.t += 3000;
  await handle(post(), ENV, m.deps());
  assertEquals(m.fetches.length, 1);
  assertEquals(m.rows[0]!.state, 'skipped_revoked');
});

Deno.test('AC-N1-38 429 retry after the lease was lost -> lease, no send', async () => {
  const handle = await load();
  const m = model(1, { fetchResult: () => Promise.resolve(new Response('', { status: 429, headers: { 'Retry-After': '3' } })) });
  await handle(post(), ENV, m.deps());
  m.t += 3000;
  // Another worker takes the row between claim and prepare.
  const d = m.deps();
  const claim0 = d.db.outboxClaim;
  d.db.outboxClaim = async (w: string, l: number) => { const r = await claim0(w, l); m.rows[0]!.worker = 'other'; return r; };
  await handle(post(), ENV, d);
  assertEquals(m.fetches.length, 1);
  assertEquals(m.marks.length, 1);
});

Deno.test('AC-N1-38 ambiguous is never resent', async () => {
  const handle = await load();
  const m = model(1, { fetchResult: () => Promise.reject(new TypeError('net')) });
  await handle(post(), ENV, m.deps());
  assertEquals(m.rows[0]!.state, 'ambiguous');
  m.t += 120_000;
  await handle(post(), ENV, m.deps());
  assertEquals(m.fetches.length, 1);
});

Deno.test('AC-X-04 send worker logs on guard, pacing and lease paths', async () => {
  const handle = await load();
  const m = model(3, { beginFalseOn: 3, onPrepare: (mm, ref) => { if (ref.endsWith('100')) mm.t = T0 + 34_500; } });
  await handle(post(), ENV, m.deps());
  assert(m.logs.length > 0);
  for (const l of m.logs) assert(LINE_RE.test(l), l);
});
