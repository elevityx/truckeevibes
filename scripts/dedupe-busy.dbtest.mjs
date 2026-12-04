// Duplicate Guard (#170) busy behavior against a running local Supabase stack (spec 4 S1 / 2.7, AC-S1-10; S2 adds the sweep busy
// case and the two-session deadlock case, AC-S2-09). Run with `node --test scripts/dedupe-busy.dbtest.mjs` (also in `npm run db:test:concurrency`).
// pgTAP cannot do this: separate sessions cannot see another session's uncommitted transaction, so fixtures here are COMMITTED
// (random suffix per run; reruns on one local DB never collide, and no test asserts a global count).
//
// A4 (Spec_Duplicate_Guard Amendment A4) adds: an event-card approval racing private.merge_events (no 40P01), an approval while the drain lock
// is held (busy), a held card row with the drain lock free (busy, not 55P03), the same for autopilot_undo, and the migration preamble
// (a held drain lock makes the migration fail fast with 55P03 instead of waiting behind a table lock).
//
// Admin variant (S1): while another session holds the cluster drain lock 7311046001, an admin Merge and an admin Not the same
// (admin_decide_card on a possible_duplicate card) must answer `busy` (P0001) within ~5 s (their 5 s lock_timeout), never hang
// or deadlock. Contexts: an aal2 password+totp admin (fixture auth.users + public.admins row), as in db-concurrency.dbtest.mjs.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
const S = mk();    // S2: runs the sweep
const C = mk();    // S2: the second session of the deadlock case
const E = mk();    // S2 A8-1: an admin edit holding a loser row while the sweep waits on it
const clients = [A, B, obs, S, C, E];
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
  for (const c of [A, B, S, C, E]) await q(c, 'rollback').catch(() => {});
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
async function mkEvent(tag, i, status = 'published') {
  const day = 20 + Math.floor(Math.random() * 40);
  const { rows } = await q(obs, `insert into public.events (region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day, status)
      values (private.region_id(), $1, $2, lower($2), 'Busy test fixture event for the duplicate guard.',
              now() + make_interval(days => $3, hours => $4), true, ((now() + make_interval(days => $3, hours => $4)) at time zone 'America/Los_Angeles')::date, $5)
      returning id`,
  [`busy-${tag}-${i}-${sfx}`.slice(0, 53) + '-' + randomBytes(3).toString('hex'), `Busy ${tag} ${i} ${randomBytes(4).toString('hex')} Fixture`, day, 3 + i, status]);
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

// ----------------------------------------------------------------------------------------------------------------------
// A4-1: every card kind takes the drain lock first. Event-card approval vs private.merge_events on the same event.
// ----------------------------------------------------------------------------------------------------------------------
/** A pending event (the loser, newer) with an open `event` card, and an older published event to merge it into. */
async function mkEventCardPair(tag) {
  const older = await mkEvent(tag, 0);
  await q(obs, `update public.events set created_at = now() - interval '2 days' where id = $1`, [older]);
  const loser = await mkEvent(tag, 1, 'pending');
  const { rows } = await q(obs, `insert into public.review_cards (kind, event_id) values ('event', $1) returning id`, [loser]);
  return { older, loser, card: rows[0].id };
}

test('A4-1 event-card approval vs private.merge_events on the same event: one waits for the other, no deadlock (40P01)', async () => {
  const p = await mkEventCardPair('evrace');
  // A stands in for the sweep: drain lock, then the events by id (merge_events's own order), then the merge itself.
  await q(A, 'begin');
  await q(A, 'select pg_advisory_xact_lock($1)', [DRAIN_LOCK]);
  await q(A, 'select 1 from public.events where id in ($1, $2) order by id for update', [p.older, p.loser]);
  // B approves the event card while A holds the drain lock and both events. Old order: B locks the card, then waits for the event, and A's
  // merge (which closes the card) waits for B => deadlock. New order: B waits at the drain lock, holding nothing.
  await ensureAdmin();
  await beginAdmin(B);
  const bRun = (async () => {
    try {
      await q(B, `select public.admin_decide_card($1, 'approve', 'race test', 5)`, [p.card]);
      return { ok: true };
    } catch (err) {
      return { err };
    } finally {
      await q(B, 'rollback').catch(() => {});
    }
  })();
  await new Promise((r) => setTimeout(r, 700));   // let B reach its wait (and, in the old order, take the card lock)
  let mergeErr = null;
  try {
    await q(A, `select private.merge_events($1, $2, 'rule:dedupe_guard', 'a4 race')`, [p.loser, p.older]);
    await q(A, 'commit');
  } catch (err) {
    mergeErr = err;
    await q(A, 'rollback').catch(() => {});
  }
  const b = await bRun;
  assert.equal(mergeErr?.code, undefined, `the merge must not fail (it ${mergeErr ? `failed ${mergeErr.code} ${mergeErr.message}` : 'succeeded'})`);
  assert.notEqual(b.err?.code, '40P01', 'no deadlock for the approval');
  // The merge closed the card, so the approval that waited behind it finds it closed: not_pending, never a deadlock or a timeout.
  assert.ok(b.err, 'the approval waited for the merge and then found the card already closed');
  assert.equal(b.err.message, 'not_pending', `message was ${b.err.message}`);
  assert.equal(b.err.code, 'P0001');
  const { rows } = await q(obs, `select (select merged_into from public.events where id = $1) as merged_into, (select status from public.review_cards where id = $2) as card_status`, [p.loser, p.card]);
  assert.equal(rows[0].merged_into, p.older, 'the merge committed');
  assert.equal(rows[0].card_status, 'closed', 'the merge closed the card');
});

test('A4-1 an admin event-card approval answers busy within the lock timeout while the drain lock is held; nothing changes', async () => {
  const p = await mkEventCardPair('evbusy');
  await holdDrainLock();
  let res;
  try {
    res = await asAdmin(() => q(B, `select public.admin_decide_card($1, 'approve', 'busy test', 5)`, [p.card]));
  } finally {
    await q(A, 'rollback').catch(() => {});
  }
  assert.ok(res.err, `an event-card approval must fail with busy while the drain lock is held (it returned after ${res.ms} ms)`);
  assert.equal(res.err.message, 'busy', `message was ${res.err.message}`);
  assert.equal(res.err.code, 'P0001');
  assert.ok(res.ms < BUSY_BUDGET_MS, `busy must come back within ~5 s, took ${res.ms} ms`);
  const { rows } = await q(obs, `select (select status from public.events where id = $1) as ev, (select status from public.review_cards where id = $2) as card`, [p.loser, p.card]);
  assert.equal(rows[0].ev, 'pending', 'the busy approval left the event pending');
  assert.equal(rows[0].card, 'open', 'the card is still open');
});

// ----------------------------------------------------------------------------------------------------------------------
// A4-5: busy covers the whole operation: a held ROW lock (drain lock free) is `busy`, not a raw 55P03
// ----------------------------------------------------------------------------------------------------------------------
test('A4-5 admin_decide_card on a card whose row is locked by another session (drain lock free) answers busy, not 55P03', async () => {
  const p = await mkPair('rowbusy');
  await q(A, 'begin');
  await q(A, 'select 1 from public.review_cards where id = $1 for update', [p.card]);
  let res;
  try {
    res = await asAdmin(() => q(B, `select public.admin_decide_card($1, 'distinct', 'busy test', 5)`, [p.card]));
  } finally {
    await q(A, 'rollback').catch(() => {});
  }
  assert.ok(res.err, `admin_decide_card must fail with busy while the card row is held (it returned after ${res.ms} ms)`);
  assert.equal(res.err.message, 'busy', `message was ${res.err.message} (code ${res.err.code})`);
  assert.equal(res.err.code, 'P0001', 'busy is P0001, not a raw lock timeout (55P03)');
  assert.ok(res.ms < BUSY_BUDGET_MS, `busy must come back within ~5 s, took ${res.ms} ms`);
  const s = await state(p);
  assert.equal(s.card_status, 'open', 'the busy decision left the card open');
  assert.equal(s.remembered, 0, 'nothing was remembered');
});

test('A4-5 private.autopilot_undo with a card row held by another session (drain lock free) answers busy, not 55P03; nothing is undone', async () => {
  const p = await mkPair('undobusy');
  // a card the autopilot closed (dismiss/dup) plus its ok log row, on a day no other run uses
  await q(obs, `update public.review_cards set status = 'closed', decision = 'autopilot_dup', decided_at = now() where id = $1`, [p.card]);
  const day = (await q(obs, `select (date '2000-01-01' + $1::int)::text as d`, [Math.floor(Math.random() * 3000)])).rows[0].d;
  const log = (await q(obs, `insert into private.autopilot_log (day, target, target_id, action, rule, result) values ($1::date, 'card', $2, 'dismiss', 'dup', 'ok') returning id`, [day, p.card])).rows[0].id;
  await q(A, 'begin');
  await q(A, 'select 1 from public.review_cards where id = $1 for update', [p.card]);
  const t0 = Date.now();
  let err = null;
  try {
    await q(B, 'begin');
    await q(B, 'select private.autopilot_undo($1::date)', [day]);
  } catch (e) {
    err = e;
  } finally {
    await q(B, 'rollback').catch(() => {});
    await q(A, 'rollback').catch(() => {});
  }
  const ms = Date.now() - t0;
  assert.ok(err, 'autopilot_undo must fail with busy while a card row is held');
  assert.equal(err.message, 'busy', `message was ${err.message} (code ${err.code})`);
  assert.equal(err.code, 'P0001', 'busy is P0001, not a raw lock timeout (55P03)');
  assert.ok(ms < BUSY_BUDGET_MS, `busy must come back within ~5 s, took ${ms} ms`);
  const { rows } = await q(obs, `select (select status from public.review_cards where id = $1) as card, (select undone_at is null from private.autopilot_log where id = $2) as log_open`, [p.card, log]);
  assert.equal(rows[0].card, 'closed', 'nothing was reopened');
  assert.equal(rows[0].log_open, true, 'the log row was not marked undone (the busy run rolled back)');
});

// ----------------------------------------------------------------------------------------------------------------------
// A4-2: the migration preamble takes the drain lock before the first ALTER TABLE
// ----------------------------------------------------------------------------------------------------------------------
test('A4-2 the migration fails fast (55P03 after ~10 s) while the drain lock is held, before taking any review_cards table lock', async () => {
  const sql = readFileSync(new URL('../supabase/migrations/20261203000500_duplicate_guard_core.sql', import.meta.url), 'utf8');
  const firstAlter = sql.search(/^alter table/im);
  const preamble = sql.indexOf('pg_advisory_xact_lock(7311046001)');
  assert.ok(preamble > -1 && firstAlter > -1 && preamble < firstAlter, 'the drain lock is requested before the first ALTER TABLE in the file');
  assert.ok(sql.slice(0, firstAlter).includes("set_config('lock_timeout', '10s', true)"), 'the preamble bounds the wait to 10 s');
  await holdDrainLock();
  const t0 = Date.now();
  let err = null;
  let tableLockSeen = null;
  try {
    await q(B, 'begin');
    const run = q(B, sql).catch((e) => { err = e; });
    await new Promise((r) => setTimeout(r, 1500));   // B is now waiting on the drain lock; it must hold nothing on review_cards yet
    tableLockSeen = (await q(obs, `select count(*)::int as n from pg_locks l join pg_class c on c.oid = l.relation
        where c.relname = 'review_cards' and l.mode = 'AccessExclusiveLock' and l.granted`)).rows[0].n;
    await run;
  } finally {
    await q(B, 'rollback').catch(() => {});
    await q(A, 'rollback').catch(() => {});
  }
  const ms = Date.now() - t0;
  assert.equal(tableLockSeen, 0, 'while waiting for the drain lock the migration holds no ACCESS EXCLUSIVE lock on review_cards');
  assert.ok(err, 'the migration must fail while the drain lock is held');
  assert.equal(err.code, '55P03', `expected lock_not_available, got ${err.code} ${err.message}`);
  assert.ok(ms >= 9000 && ms < 14000, `fail fast around the 10 s lock_timeout, took ${ms} ms`);
});

// ----------------------------------------------------------------------------------------------------------------------
// S2 (AC-S2-09): the sweep answers {busy:true} and leaves last_run_at alone, for a held drain lock and for the two-session deadlock
// ----------------------------------------------------------------------------------------------------------------------
const SENTINEL = '2001-02-03 04:05:06+00';
async function controlSnapshot() {
  const { rows } = await q(obs, `select mode, last_run_at, last_result from private.dedupe_control where id`);
  return rows[0];
}
async function setControl(mode, lastRunAt, lastResult = null) {
  await q(obs, `update private.dedupe_control set mode = $1, last_run_at = $2, last_result = $3::jsonb`, [mode, lastRunAt, lastResult === null ? null : JSON.stringify(lastResult)]);
}
const lastRun = async () => (await q(obs, `select to_char(last_run_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as t from private.dedupe_control where id`)).rows[0].t;

test('AC-S2-09 sweep: while another session holds the drain lock the sweep answers {busy:true} at once and last_run_at is unchanged', async () => {
  const before = await controlSnapshot();
  await setControl('flag_only', SENTINEL);
  try {
    await holdDrainLock();
    let res;
    const t0 = Date.now();
    try {
      res = await q(S, 'select private.dedupe_sweep() as r');
    } finally {
      await q(A, 'rollback').catch(() => {});
    }
    assert.deepEqual(res.rows[0].r, { busy: true }, `the sweep must return {"busy": true}, got ${JSON.stringify(res.rows[0].r)}`);
    assert.ok(Date.now() - t0 < BUSY_BUDGET_MS, 'a busy sweep never waits for the lock (pg_try_advisory_xact_lock)');
    assert.equal(await lastRun(), '2001-02-03 04:05:06', 'a busy run leaves last_run_at untouched (the next hour retries)');
  } finally {
    await setControl(before.mode, before.last_run_at, before.last_result);
  }
});

test('AC-S2-09 sweep control: with the drain lock free the sweep runs and records last_run_at', async () => {
  const before = await controlSnapshot();
  await setControl('flag_only', SENTINEL);
  try {
    const res = await q(S, 'select private.dedupe_sweep() as r');
    assert.ok(!res.rows[0].r.busy, `a free lock must not report busy: ${JSON.stringify(res.rows[0].r)}`);
    assert.equal(res.rows[0].r.mode, 'flag_only');
    assert.notEqual(await lastRun(), '2001-02-03 04:05:06', 'a completed run records last_run_at');
  } finally {
    await setControl(before.mode, before.last_run_at, before.last_result);
  }
});

let aPairSeq = 0;
/** A committed A pair (same title, venue and exact start; the newer copy split into its own event) in mode `on`'s reach. */
async function mkAPair(tag) {
  // Fixtures share one set of coordinates, so two pairs on the same day with similar titles would join at ingest (sim >= 0.6) and the pair under test
  // would not exist. Each pair gets a day of its own (never reused in this run) and four random words (a rerun on a used DB cannot collide either).
  const day = 10 + (aPairSeq++ * 7 + Math.floor(Math.random() * 7)) % 45;
  const w = () => `x${randomBytes(4).toString('hex')}`;
  const title = `${w()} ${w()} ${w()} ${w()}`;
  const venue = `Busy Sweep Venue ${tag} ${sfx} ${w()}`;
  const start = (await q(obs, `select to_char((((now() at time zone 'America/Los_Angeles')::date + $1::int + time '19:00') at time zone 'America/Los_Angeles') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as t`, [day])).rows[0].t;
  const end = (await q(obs, `select to_char(($1::timestamptz + interval '2 hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as t`, [start])).rows[0].t;
  const item = (key) => ({ external_key: key, facts: {
    address: '10069 Bridge St, Truckee, CA 96161', age: 'unknown', all_day: false, cancelled: false, categories: [], end_date: null, ends_at: end,
    lat: 39.3291704, lng: -120.1843897, price_kind: 'unknown', price_max: null, price_min: null, start_date: null, starts_at: start,
    ticket_url: null, time_known: true, title, town: null, url: `https://example.org/${randomBytes(6).toString('hex')}`, venue_name: venue } });
  const keys = [`busy-${tag}-${sfx}-a`, `busy-${tag}-${sfx}-b`];
  await q(obs, `select private.apply_items(s, gen_random_uuid(), 'test', $1::jsonb) from public.sources s where s.slug = 'truckee-chamber'`, [JSON.stringify(keys.map(item))]);
  await q(obs, `select private.cluster_and_publish(500)`);
  const ev = async (key) => (await q(obs, `select se.cluster_id as id from public.source_events se join public.sources s on s.id = se.source_id where s.slug = 'truckee-chamber' and se.external_key = $1`, [key])).rows[0].id;
  const older = await ev(keys[0]);
  assert.equal(await ev(keys[1]), older, 'fixture: ingest joins the two copies into one event (they are split next)');
  // split the second copy into its own pending event, the first stays the older (what an older rule left behind)
  await q(obs, `update public.events set created_at = now() - interval '2 days' where id = $1`, [older]);
  const { rows } = await q(obs, `with se as (select x.* from public.source_events x join public.sources s on s.id = x.source_id where s.slug = 'truckee-chamber' and x.external_key = $1),
      ne as (insert into public.events (region_id, title, summary, starts_at, ends_at, all_day, start_date, end_date, time_known, venue_id, area, price_kind, price_min, price_max, age, organizer_url, ticket_url, series_id, status, origin)
        select private.region_id(), se.title, 'Details on the organizer''s site.', se.starts_at, se.ends_at, se.all_day, se.start_date, se.end_date, se.time_known, se.venue_id,
               (select v.area from public.venues v where v.id = se.venue_id), se.price_kind, se.price_min, se.price_max, se.age, se.url, se.ticket_url, se.series_id, 'pending', 'ingest' from se
        returning id),
      up as (update public.source_events x set cluster_id = (select id from ne) from se where x.id = se.id returning x.id)
      select (select id from ne) as id from up`, [keys[1]]);
  const newer = rows[0].id;
  await q(obs, `select private.recompute_event($1)`, [older]);
  await q(obs, `select private.recompute_event($1)`, [newer]);
  return { older, newer };
}

test('AC-S2-09 A2 deadlock: session C holds the loser row then asks for the drain lock while the sweep (holding it) waits for that row -> {busy:true}, last_run_at unchanged', async () => {
  const before = await controlSnapshot();
  const p = await mkAPair('deadlock');
  await setControl('on', SENTINEL);
  try {
    // control: the pair really is an A pair the sweep would merge (mode on, nothing held)
    await q(C, 'begin');
    await q(C, 'select id from public.events where id = $1 for update', [p.newer]);   // C holds the loser row
    const sPid = (await q(S, 'select pg_backend_pid() as pid')).rows[0].pid;
    let settled = false;
    const sweep = q(S, 'select private.dedupe_sweep() as r').then((r) => ({ ok: true, r: r.rows[0].r }), (err) => ({ err })).finally(() => { settled = true; });   // S: drain lock, then blocks on the loser row
    let waiting = false;
    for (let i = 0; i < 60 && !waiting && !settled; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const { rows } = await q(obs, `select wait_event_type from pg_stat_activity where pid = $1`, [sPid]);
      waiting = rows[0]?.wait_event_type === 'Lock';
    }
    // C now asks for the drain lock: a lock cycle (C: row -> drain lock; S: drain lock -> row)
    const cLock = q(C, 'select pg_advisory_xact_lock($1)', [DRAIN_LOCK]).then(() => ({ ok: true }), (err) => ({ err }));
    const t0 = Date.now();
    const sOut = await sweep;
    const ms = Date.now() - t0;
    assert.ok(!sOut.err, `the sweep must not raise (deadlock_detected / lock_not_available are caught): ${sOut.err?.code} ${sOut.err?.message}`);
    assert.deepEqual(sOut.r, { busy: true }, `the sweep must answer {"busy": true}, got ${JSON.stringify(sOut.r)} (waiting on the loser row: ${waiting})`);
    assert.ok(waiting, 'the sweep must have been blocked on the loser row held by C (drain lock first, then the row)');
    assert.ok(ms < 8000, `the sweep gives up within the lock timeout / deadlock detection, took ${ms} ms`);
    assert.equal(await lastRun(), '2001-02-03 04:05:06', 'a busy run leaves last_run_at untouched');
    const merged = (await q(obs, `select merged_into from public.events where id = $1`, [p.newer])).rows[0].merged_into;
    assert.equal(merged, null, 'the sweep rolled back: the loser is not merged');
    await cLock;   // C gets the lock once the sweep's transaction is gone (or was the victim); either way no hang
  } finally {
    await q(C, 'rollback').catch(() => {});
    await q(S, 'rollback').catch(() => {});
    await setControl(before.mode, before.last_run_at, before.last_result);
  }
});

test('AC-S2-09 A2 control: with no competing session the same A pair is merged by a mode-on sweep', async () => {
  const before = await controlSnapshot();
  const p = await mkAPair('control');
  await setControl('on', SENTINEL);
  try {
    const res = await q(S, 'select private.dedupe_sweep() as r');
    assert.ok(!res.rows[0].r.busy, `a free lock must not report busy: ${JSON.stringify(res.rows[0].r)}`);
    const merged = (await q(obs, `select merged_into from public.events where id = $1`, [p.newer])).rows[0].merged_into;
    assert.equal(merged, p.older, 'the newer copy is merged into the older (rule:dedupe_guard)');
    assert.notEqual(await lastRun(), '2001-02-03 04:05:06', 'a completed run records last_run_at');
  } finally {
    await setControl(before.mode, before.last_run_at, before.last_result);
  }
});

// ----------------------------------------------------------------------------------------------------------------------
// A8-1: a tier A pair is re-validated under row locks before the sweep auto-merges it. An admin edit that commits while the sweep waits
// on the loser row (title locked, or the loser hidden) must win: the sweep acts on the refreshed pair, never on the pair it read earlier.
// ----------------------------------------------------------------------------------------------------------------------
/** Run a mode-on sweep in S that blocks on the loser's row (held by E, which applies `editSql` first), then E commits within 2 s. */
async function sweepBehindAdminEdit(tag, editSql) {
  await setControl('on', SENTINEL);
  await q(S, 'select private.dedupe_sweep()');   // flush every pair a previous test left behind, so this run's counts are about p alone
  const p = await mkAPair(tag);
  await setControl('on', SENTINEL);
  await q(E, 'begin');
  await q(E, editSql, [p.newer]);   // E holds the loser row (uncommitted)
  const sPid = (await q(S, 'select pg_backend_pid() as pid')).rows[0].pid;
  let settled = false;
  const sweep = q(S, 'select private.dedupe_sweep() as r').then((r) => ({ ok: true, r: r.rows[0].r }), (err) => ({ err })).finally(() => { settled = true; });
  let waiting = false;
  for (let i = 0; i < 60 && !waiting && !settled; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const { rows } = await q(obs, `select wait_event_type from pg_stat_activity where pid = $1`, [sPid]);
    waiting = rows[0]?.wait_event_type === 'Lock';
  }
  assert.ok(waiting, `fixture: the sweep must be blocked on the loser row held by E (it got there first and waits); it ${settled ? `already returned ${JSON.stringify(await sweep)}` : 'is still running'}`);
  await q(E, 'commit');   // the admin's edit lands inside the sweep's 5 s lock wait
  const out = await sweep;
  assert.ok(!out.err, `the sweep must not raise: ${out.err?.code} ${out.err?.message}`);
  return { p, out };
}
const pairCards = async (p) => (await q(obs, `select match, status from public.review_cards where kind = 'possible_duplicate'
    and least(event_id, other_event_id) = least($1::uuid, $2::uuid) and greatest(event_id, other_event_id) = greatest($1::uuid, $2::uuid)`, [p.older, p.newer])).rows;
const mergedInto = async (id) => (await q(obs, `select merged_into from public.events where id = $1`, [id])).rows[0].merged_into;

test('A8-1 the loser gets its title locked while the sweep waits on its row: no merge, an F3 "title locked" card', async () => {
  const before = await controlSnapshot();
  try {
    const { p, out } = await sweepBehindAdminEdit('a8lock',
      `update public.events set title = title, locked_fields = array_append(locked_fields, 'title') where id = $1`);
    assert.ok(!out.r.busy, `a 2 s row wait is not busy: ${JSON.stringify(out.r)}`);
    assert.equal(out.r.merged, 0, `the sweep must not merge a pair whose loser got its title locked meanwhile: ${JSON.stringify(out.r)}`);
    assert.equal(await mergedInto(p.newer), null, 'the loser is not merged');
    assert.equal(await mergedInto(p.older), null, 'the survivor is not merged');
    const cards = await pairCards(p);
    assert.equal(cards.length, 1, `exactly one card on the pair, got ${JSON.stringify(cards)}`);
    assert.equal(cards[0].status, 'open');
    assert.equal(cards[0].match, 'same title and time \u00b7 title locked', `the card carries the refreshed tier F3 note, got ${cards[0].match}`);
  } finally {
    await q(E, 'rollback').catch(() => {});
    await setControl(before.mode, before.last_run_at, before.last_result);
  }
});

test('A8-1 the loser is hidden while the sweep waits on its row: no merge and no card', async () => {
  const before = await controlSnapshot();
  try {
    const { p, out } = await sweepBehindAdminEdit('a8hide',
      `update public.events set status = 'hidden', status_by_admin = true where id = $1`);
    assert.ok(!out.r.busy, `a 2 s row wait is not busy: ${JSON.stringify(out.r)}`);
    assert.equal(out.r.merged, 0, `the sweep must not merge a hidden loser: ${JSON.stringify(out.r)}`);
    assert.equal(await mergedInto(p.newer), null, 'the hidden loser is not merged');
    assert.equal(await mergedInto(p.older), null, 'the survivor is not merged');
    assert.deepEqual(await pairCards(p), [], 'no card for a pair that is no longer a pair');
    const st = (await q(obs, `select status from public.events where id = $1`, [p.newer])).rows[0].status;
    assert.equal(st, 'hidden', 'the admin\'s hide stands');
  } finally {
    await q(E, 'rollback').catch(() => {});
    await setControl(before.mode, before.last_run_at, before.last_result);
  }
});
