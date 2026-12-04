// Duplicate Guard (#170) busy behavior against a running local Supabase stack (spec 4 S1 / 2.7, AC-S1-10; S2 adds the sweep and
// deadlock cases). Run with `node --test scripts/dedupe-busy.dbtest.mjs` (NOT in package.json yet; S2 appends it to db:test:concurrency).
// pgTAP cannot do this: separate sessions cannot see another session's uncommitted transaction, so fixtures here are COMMITTED
// (random suffix per run; reruns on one local DB never collide, and no test asserts a global count).
//
// Admin variant only: while another session holds the cluster drain lock 7311046001, an admin Merge and an admin Not the same
// (admin_decide_card on a possible_duplicate card) must answer `busy` (P0001) within ~5 s (their 5 s lock_timeout), never hang
// or deadlock. Contexts: an aal2 password+totp admin (fixture auth.users + public.admins row), as in db-concurrency.dbtest.mjs.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';

export const DEFAULT_DB_URL = 'postgresql://postgres@127.0.0.1:55422/postgres';  // the local stack password is added in mk()
const DB_URL = process.env.DB_URL ?? DEFAULT_DB_URL;
const DRAIN_LOCK = 7311046001;
const BUSY_BUDGET_MS = 6500;  // lock_timeout is 5 s; the call must come back inside this

const sfx = randomBytes(4).toString('hex');
const mk = () => {
  const u = new URL(DB_URL);
  return new pg.Client({
    host: u.hostname, port: Number(u.port), database: u.pathname.slice(1) || 'postgres',
    user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) || 'postgres', connectionTimeoutMillis: 5000,
  });
};
const A = mk();    // holds the drain lock (stands in for the sweep / an ingest drain)
const B = mk();    // the admin
const obs = mk();  // committed fixtures and checks
const clients = [A, B, obs];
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
  for (const c of [A, B]) await q(c, 'rollback').catch(() => {});
  for (const c of clients) await c.end().catch(() => {});
});

// ----------------------------------------------------------------------------------------------------------------------
// fixtures
// ----------------------------------------------------------------------------------------------------------------------
const adminId = randomUUID();
const nowS = () => Math.floor(Date.now() / 1000);
const claims = () => JSON.stringify({
  sub: adminId, role: 'authenticated', is_anonymous: false, aal: 'aal2',
  amr: [{ method: 'totp', timestamp: nowS() }, { method: 'password', timestamp: nowS() - 1 }],
});
async function ensureAdmin() {
  await q(obs, `insert into auth.users (id, aud, role, email) values ($1, 'authenticated', 'authenticated', $2) on conflict do nothing`, [adminId, `busy-${sfx}@example.test`]);
  await q(obs, `insert into public.admins (user_id, note) values ($1, 'dedupe busy test') on conflict do nothing`, [adminId]);
}
async function beginAdmin(c) {
  await q(c, 'begin');
  await q(c, `select set_config('request.jwt.claims', $1, true)`, [claims()]);
  await q(c, 'set local role authenticated');
}
/** A committed event with no sources: enough for admin_merge_events / a dup card; titles differ so nothing else touches them. */
async function mkEvent(tag, i) {
  const day = 20 + Math.floor(Math.random() * 40);
  const { rows } = await q(obs, `insert into public.events (region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, status)
      values (private.region_id(), $1, $2, lower($2), 'Busy test fixture event for the duplicate guard.',
              now() + make_interval(days => $3, hours => $4), true, ((now() + make_interval(days => $3, hours => $4)) at time zone 'America/Los_Angeles')::date, 'published')
      returning id`,
  [`busy-${tag}-${i}-${sfx}`.slice(0, 53) + '-' + randomBytes(3).toString('hex'), `Busy ${tag} ${i} ${randomBytes(4).toString('hex')} Fixture`, day, 3 + i]);
  return rows[0].id;
}
async function mkPair(tag) {
  const older = await mkEvent(tag, 0);
  await q(obs, `update public.events set created_at = now() - interval '2 days' where id = $1`, [older]);
  const newer = await mkEvent(tag, 1);
  const { rows } = await q(obs, `insert into public.review_cards (kind, event_id, other_event_id) values ('possible_duplicate', $1, $2) returning id`, [newer, older]);
  return { older, newer, card: rows[0].id };
}
const state = async (p) => (await q(obs, `select
    (select merged_into from public.events where id = $1) as newer_merged,
    (select status from public.review_cards where id = $2) as card_status,
    (select count(*)::int from private.not_duplicates where event_lo = least($3::uuid, $1::uuid) and event_hi = greatest($3::uuid, $1::uuid)) as remembered`,
  [p.newer, p.card, p.older])).rows[0];

/** Hold the drain lock in session A. */
async function holdDrainLock() {
  await q(A, 'begin');
  await q(A, 'select pg_advisory_xact_lock($1)', [DRAIN_LOCK]);
}
/** Run `fn` as the admin in session B and report { ok | err, ms }. Always rolls B back. */
async function asAdmin(fn) {
  await ensureAdmin();
  await beginAdmin(B);
  const t0 = Date.now();
  try {
    const r = await fn();
    return { ok: true, rows: r.rows, ms: Date.now() - t0 };
  } catch (err) {
    return { err, ms: Date.now() - t0 };
  } finally {
    await q(B, 'rollback').catch(() => {});
  }
}

// ----------------------------------------------------------------------------------------------------------------------
// AC-S1-10: an admin Merge and an admin Not the same come back `busy` within ~5 s while the drain lock is held
// ----------------------------------------------------------------------------------------------------------------------
test('AC-S1-10 admin Merge answers busy within the lock timeout while the drain lock is held; nothing is merged', async () => {
  const p = await mkPair('merge');
  await holdDrainLock();
  let res;
  try {
    res = await asAdmin(() => q(B, 'select public.admin_merge_events($1, $2) as r', [p.newer, p.older]));
  } finally {
    await q(A, 'rollback').catch(() => {});
  }
  assert.ok(res.err, `admin_merge_events must fail with busy while the drain lock is held (it returned ${JSON.stringify(res.rows)} after ${res.ms} ms)`);
  assert.equal(res.err.message, 'busy', `message was ${res.err.message}`);
  assert.equal(res.err.code, 'P0001', 'busy is P0001, not a deadlock (40P01) or a timeout (57014/55P03)');
  assert.ok(res.ms < BUSY_BUDGET_MS, `busy must come back within ~5 s, took ${res.ms} ms`);
  const s = await state(p);
  assert.equal(s.newer_merged, null, 'the busy merge changed nothing');
  assert.equal(s.card_status, 'open', 'the card is still open');
});

test('AC-S1-10 admin Not the same answers busy within the lock timeout while the drain lock is held; nothing is remembered', async () => {
  const p = await mkPair('distinct');
  await holdDrainLock();
  let res;
  try {
    res = await asAdmin(() => q(B, `select public.admin_decide_card($1, 'distinct', 'busy test', 5)`, [p.card]));
  } finally {
    await q(A, 'rollback').catch(() => {});
  }
  assert.ok(res.err, `admin_decide_card(distinct) on a duplicate card must fail with busy while the drain lock is held (it returned after ${res.ms} ms)`);
  assert.equal(res.err.message, 'busy', `message was ${res.err.message}`);
  assert.equal(res.err.code, 'P0001', 'busy is P0001, not a deadlock (40P01) or a timeout (57014/55P03)');
  assert.ok(res.ms < BUSY_BUDGET_MS, `busy must come back within ~5 s, took ${res.ms} ms`);
  const s = await state(p);
  assert.equal(s.card_status, 'open', 'the busy decision left the card open');
  assert.equal(s.remembered, 0, 'nothing was remembered');
});

test('AC-S1-10 control: the same admin calls succeed at once when the drain lock is free', async () => {
  const p = await mkPair('control');
  const t0 = Date.now();
  const merged = await asAdmin(() => q(B, 'select public.admin_merge_events($1, $2) as r', [p.newer, p.older]));
  assert.ok(!merged.err, `admin_merge_events with a free lock failed: ${merged.err?.message}`);
  assert.ok(Date.now() - t0 < BUSY_BUDGET_MS, 'a free lock never waits');
  // asAdmin rolls back, so the control leaves nothing behind; the pair is still intact for the decide call
  const d = await asAdmin(() => q(B, `select public.admin_decide_card($1, 'distinct', 'busy test', 5)`, [p.card]));
  assert.ok(!d.err, `admin_decide_card(distinct) with a free lock failed: ${d.err?.message}`);
});
