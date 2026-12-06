// Takedown autopilot T2 (#193, Spec_Takedown_Autopilot §I3 / §P-3, AC-T2-21): the four mutators answer `busy` (P0001) within about 5 s
// while another session holds the cluster drain lock 7311046001, and change nothing. pgTAP cannot do this (one session cannot see another's
// open transaction), so this runs against a live local stack: `node --test scripts/takedown-busy.dbtest.mjs` (also in `npm run db:test:concurrency`).
// Written FIRST (TDD): every case fails until supabase/migrations/20261207000200_takedown_act.sql exists. Each call uses an unknown request id,
// which is enough: the locks are taken before the request row is read, so a free lock answers `no_request` and a held one answers `busy`.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

export const DEFAULT_DB_URL = 'postgresql://postgres@127.0.0.1:55422/postgres';  // the local stack password is added in mk()
const DB_URL = process.env.DB_URL ?? DEFAULT_DB_URL;
const DRAIN_LOCK = 7311046001;
const BUSY_BUDGET_MS = 6500;  // lock_timeout is 5 s; the call must come back inside this
const NO_REQUEST = 999999999;

const mk = () => {
  const u = new URL(DB_URL);
  return new pg.Client({
    host: u.hostname, port: Number(u.port), database: u.pathname.slice(1) || 'postgres',
    user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) || 'postgres', connectionTimeoutMillis: 5000,
  });
};
const A = mk();  // holds the drain lock (stands in for an ingest drain or the duplicate sweep)
const B = mk();  // calls the mutator
const clients = [A, B];
const q = (c, text, params) => c.query(text, params);

before(async () => {
  for (const c of clients) {
    try {
      await c.connect();
      await c.query('select 1');
    } catch {
      const u = new URL(DB_URL);
      throw new Error(`db_unreachable ${u.hostname}:${u.port}`);
    }
  }
});
after(async () => {
  await q(A, 'rollback').catch(() => {});
  for (const c of clients) await c.end().catch(() => {});
});

const CALLS = {
  takedown_hide: ['select private.takedown_hide($1, array[gen_random_uuid()], $2) as r', [NO_REQUEST, 'owner']],
  takedown_stop_source: ['select private.takedown_stop_source($1, gen_random_uuid(), $2) as r', [NO_REQUEST, 'owner']],
  takedown_fix: ['select private.takedown_fix($1, gen_random_uuid(), $2::jsonb, null, $3) as r', [NO_REQUEST, '{"price_min": 1}', 'owner']],
  takedown_undo: ['select private.takedown_undo($1, $2) as r', [NO_REQUEST, 'owner']],
};

/** Run one call in session B (inside a transaction that is always rolled back) and report { rows | err, ms }. */
async function call(sql, params) {
  await q(B, 'begin');
  const t0 = Date.now();
  try {
    const r = await q(B, sql, params);
    return { rows: r.rows, ms: Date.now() - t0 };
  } catch (err) {
    return { err, ms: Date.now() - t0 };
  } finally {
    await q(B, 'rollback').catch(() => {});
  }
}

for (const [name, [sql, params]] of Object.entries(CALLS)) {
  test(`AC-T2-21 ${name} answers busy within the lock timeout while the drain lock is held`, async () => {
    await q(A, 'begin');
    await q(A, 'select pg_advisory_xact_lock($1)', [DRAIN_LOCK]);
    let res;
    try {
      res = await call(sql, params);
    } finally {
      await q(A, 'rollback').catch(() => {});
    }
    assert.ok(res.err, `${name} must fail with busy while the drain lock is held (it returned ${JSON.stringify(res.rows)} after ${res.ms} ms)`);
    assert.equal(res.err.message, 'busy', `message was ${res.err.message} (code ${res.err.code})`);
    assert.equal(res.err.code, 'P0001', 'busy is P0001, not a deadlock (40P01) or a timeout (57014/55P03)');
    assert.ok(res.ms < BUSY_BUDGET_MS, `busy must come back within ~5 s, took ${res.ms} ms`);
  });

  test(`AC-T2-21 control: ${name} with the drain lock free answers at once (no error; no_request where the spec defines it)`, async () => {
    const t0 = Date.now();
    const res = await call(sql, params);
    assert.ok(!res.err, `${name} with a free lock failed: ${res.err?.message}`);
    // the spec gives takedown_undo no `no_request` answer (§P-5 returns only {reverted, conflicts, recomputed, issues}): only "no error" is pinned for it
    if (name !== 'takedown_undo') assert.equal(res.rows[0].r.result, 'no_request', `${name} answered ${JSON.stringify(res.rows[0].r)}`);
    assert.ok(Date.now() - t0 < BUSY_BUDGET_MS, 'a free lock never waits');
  });
}
