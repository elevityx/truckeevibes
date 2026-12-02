// Spec_Newsletter AC-N1-05, -16, -17, -23, -24 (concurrency halves). Committed fixtures, multiple pg clients, barrier via sleep.
// Run with `npm run db:test:concurrency` (node:test). The `.dbtest.mjs` suffix keeps it out of vitest's `scripts/**/*.test.mjs` include.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

export const DEFAULT_DB_URL = 'postgresql://postgres@127.0.0.1:55422/postgres';
const DB_URL = process.env.DB_URL ?? DEFAULT_DB_URL;
const sfx = randomBytes(4).toString('hex');
const WORKER = '00000000-0000-4000-8000-00000000c001';

const mk = () => {
  const u = new URL(DB_URL);
  return new pg.Client({
    host: u.hostname, port: Number(u.port), database: u.pathname.slice(1) || 'postgres',
    user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) || 'postgres', connectionTimeoutMillis: 5000,
  });
};
const obs = mk();
const A = mk();
const B = mk();
const q = (c, text, params) => c.query(text, params);
const start = (c, text, params) => c.query(text, params).then((r) => ({ ok: true, rows: r.rows, row: r.rows[0] }), (err) => ({ err }));

before(async () => {
  for (const c of [obs, A, B]) {
    try {
      await c.connect();
      await c.query('select 1');
    } catch {
      throw new Error(`db_unreachable ${new URL(DB_URL).host}`);
    }
  }
  await q(obs, 'update private.nl_settings set enroll_open = true, trust_xff = false, limit_day = 100, other_senders_day = 5, confirm_cap_day = 15 where id = 1');
  await q(obs, 'delete from private.nl_abuse_counters');
});
after(async () => {
  for (const c of [obs, A, B]) await c.end().catch(() => {});
});

async function enrollOpen() {
  await q(obs, 'update private.nl_settings set enroll_open = true where id = 1');
}

async function publicIdOf(email) {
  const { rows } = await q(obs, 'select public_id::text as id from private.nl_subscribers where email = $1', [email]);
  assert.ok(rows[0]?.id, `no subscriber ${email}`);
  return rows[0].id;
}

async function execService(run) {
  const c = mk();
  await c.connect();
  try {
    await c.query('begin');
    await c.query('set local role service_role');
    const out = await run(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
}

function sec(n) {
  return createHash('sha256').update(`nl-challenge-secret-${n}-${sfx}`).digest();
}

async function subscribeCommitted(email, n, clock = '2026-12-02 10:00:00+00') {
  return execService(async (c) => {
    await c.query(`select set_config('nl.now', $1, true)`, [clock]);
    const r = await c.query(`select public.svc_nl_subscribe($1, '{"weekly":true,"monthly":true}'::jsonb, 'sheet', null, $2) as r`, [email, sec(n)]);
    return r.rows[0].r;
  });
}

// ----------------------------------------------------------------------------------------------------------------------
// AC-N1-05
// ----------------------------------------------------------------------------------------------------------------------
test('AC-N1-05(a) two concurrent subscribe calls for one new address → one challenge, one confirm outbox', { timeout: 30_000 }, async () => {
  await enrollOpen();
  const email = `race-${sfx}@example.test`;
  const race = async (n) => {
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2026-12-02 10:00:00+00', true)`);
      await sleep(8);
      const r = await q(c, `select public.svc_nl_subscribe($1, '{"weekly":true,"monthly":true}'::jsonb, 'sheet', null, $2) as r`, [email, sec(n)]);
      await q(c, 'commit');
      return r.rows[0].r.act;
    } catch (e) {
      await q(c, 'rollback').catch(() => {});
      throw e;
    } finally {
      await c.end();
    }
  };
  const acts = await Promise.all([race(5001), race(5002)]);
  assert.equal(acts.filter((a) => a === 'confirm').length, 1, `acts: ${acts.join(',')}`);
  assert.ok(acts.includes('none'), 'one call must be refused');
  const ch = await q(obs, `select count(*)::int n from private.nl_challenges c
      join private.nl_subscribers s on s.email_hash = c.email_hash where s.email = $1`, [email]);
  const ob = await q(obs, `select count(*)::int n from private.nl_outbox o
      join private.nl_subscribers s on s.id = o.subscriber_id where s.email = $1 and o.kind = 'confirm'`, [email]);
  assert.equal(ch.rows[0].n, 1);
  assert.equal(ob.rows[0].n, 1);
});

test('AC-N1-05(b) 60 concurrent distinct addresses → exactly 50 confirm', { timeout: 120_000 }, async () => {
  await enrollOpen();
  await q(obs, `update private.nl_settings set trust_xff = false where id = 1`);
  await q(obs, 'delete from private.nl_abuse_counters');
  const tag = `g${sfx}`;
  const clock = `2030-08-${String(1 + (parseInt(sfx.slice(0, 2), 16) % 27)).padStart(2, '0')} 12:00:00+00`;
  const clients = Array.from({ length: 60 }, () => mk());
  await Promise.all(clients.map((c) => c.connect()));
  try {
    await sleep(30);
    const jobs = clients.map((c, i) => (async () => {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', $1, true)`, [clock]);
      const email = `${tag}-${i}@example.test`;
      const r = await q(c, `select public.svc_nl_subscribe($1, '{"weekly":true,"monthly":true}'::jsonb, 'sheet', null, $2) as r`, [email, sec(6000 + i)]);
      await q(c, 'commit');
      return r.rows[0].r?.act;
    })());
    const acts = await Promise.all(jobs);
    assert.equal(acts.filter((a) => a === 'confirm').length, 50);
    const subs = await q(obs, `select count(*)::int n from private.nl_subscribers where email like $1`, [`${tag}-%@example.test`]);
    assert.equal(subs.rows[0].n, 50);
  } finally {
    await Promise.all(clients.map((c) => c.end().catch(() => {})));
  }
});

// ----------------------------------------------------------------------------------------------------------------------
// AC-N1-16 prepare vs unsubscribe (ordered outcomes)
// ----------------------------------------------------------------------------------------------------------------------
async function mkQueuedAlready(email) {
  await q(obs, 'update private.nl_settings set enroll_open = true, trust_xff = false where id = 1');
  await q(obs, 'delete from private.nl_abuse_counters');
  await q(obs, `delete from private.nl_outbox where subscriber_id in (select id from private.nl_subscribers where email = $1)
      or challenge_id in (select id from private.nl_challenges where email_hash = extensions.digest($1, 'sha256'))`, [email]);
  await q(obs, `delete from private.nl_challenges where email_hash = extensions.digest($1, 'sha256')`, [email]);
  await q(obs, 'delete from private.nl_subscribers where email = $1', [email]);
  const t0 = '2032-09-01 10:00:00+00';
  const t11 = '2032-09-01 10:11:00+00';
  const t12 = '2032-09-01 10:12:00+00';
  const seedA = `16001-${email}`;
  const seedB = `16002-${email}`;
  const sub = await subscribeCommitted(email, seedA, t0);
  assert.equal(sub.act, 'confirm');
  await execService(async (c) => {
    await c.query(`select set_config('nl.now', $1, true)`, [t0]);
    await c.query(`select public.svc_nl_confirm($1)`, [sec(seedA)]);
  });
  const already = await subscribeCommitted(email, seedB, t11);
  assert.equal(already.act, 'already');
  await execService(async (c) => {
    await c.query(`select set_config('nl.now', $1, true)`, [t11]);
    await c.query(`select public.svc_nl_outbox_fill($1::uuid, '{"to":"x"}')`, [already.outbox]);
  });
  const { public_id } = (await q(obs, `select public_id from private.nl_subscribers where email = $1`, [email])).rows[0];
  return { email, public_id, outbox: already.outbox };
}

test('AC-N1-16 unsubscribe before prepare → fenced row not sendable (pgTAP 16c)', { timeout: 60_000 }, async () => {
  const email = `u16-${randomBytes(6).toString('hex')}@example.test`;
  const { public_id, outbox } = await mkQueuedAlready(email);
  await execService(async (c) => {
    await c.query(`select set_config('nl.now', '2032-09-01 10:12:00+00', true)`);
    await c.query(`select public.svc_nl_unsubscribe($1::uuid, 1, null, false)`, [public_id]);
  });
  const prep = await execService(async (c) => {
    await c.query(`select set_config('nl.now', '2032-09-01 10:13:00+00', true)`);
    await c.query(`select public.svc_nl_worker_begin($1::uuid)`, [WORKER]);
    const r = await c.query(`select public.svc_nl_prepare($1, $2::uuid) as r`, [`ob:${outbox}`, WORKER]);
    return r.rows[0].r;
  });
  assert.equal(prep.go, false);
  const row = (await q(obs, `select state, payload_text from private.nl_outbox where id = $1`, [outbox])).rows[0];
  assert.equal(row.state, 'skipped_revoked');
  assert.equal(row.payload_text, null);
});

// ----------------------------------------------------------------------------------------------------------------------
// AC-N1-17 two concurrent undo → one ok
// ----------------------------------------------------------------------------------------------------------------------
test('AC-N1-17 two concurrent undo calls → exactly one ok', { timeout: 30_000 }, async () => {
  const email = `u17-${sfx}@example.test`;
  await enrollOpen();
  await subscribeCommitted(email, 17001, '2026-12-02 12:00:00+00');
  await execService(async (c) => {
    await c.query(`select set_config('nl.now', '2026-12-02 12:00:00+00', true)`);
    await c.query(`select public.svc_nl_confirm($1)`, [sec(17001)]);
  });
  const pid = await publicIdOf(email);
  const unr = await execService(async (c) => {
    await c.query(`select set_config('nl.now', '2026-12-02 13:00:00+00', true)`);
    const r = await c.query(`select public.svc_nl_unsubscribe($1::uuid, 1, null, true) as r`, [pid]);
    return r.rows[0];
  });
  assert.equal(unr.r.ok, true);
  const nonce = unr.r.undo_nonce;
  const undoOnce = async () => {
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2026-12-02 13:01:00+00', true)`);
      await sleep(8);
      const r = await q(c, `select public.svc_nl_undo($1::uuid, 1, $2::uuid) as r`, [pid, nonce]);
      await q(c, 'commit');
      return r.rows[0].r.ok ? 'ok' : r.rows[0].r.code;
    } catch (e) {
      await q(c, 'rollback').catch(() => {});
      throw e;
    } finally {
      await c.end();
    }
  };
  const codes = await Promise.all([undoOnce(), undoOnce()]);
  assert.equal(codes.filter((x) => x === 'ok').length, 1);
  assert.ok(codes.includes('used'));
  assert.equal((await q(obs, `select status from private.nl_subscribers where email = $1`, [email])).rows[0].status, 'active');
});

// ----------------------------------------------------------------------------------------------------------------------
// AC-N1-23 20 concurrent budget reserves, 5 units left → 5 true
// ----------------------------------------------------------------------------------------------------------------------
test('AC-N1-23 twenty concurrent budget reserves with five units left → exactly five true', { timeout: 60_000 }, async () => {
  await q(obs, `update private.nl_settings set limit_day = 10, other_senders_day = 5, enroll_open = true where id = 1`);
  await q(obs, 'delete from private.nl_mail_budget; delete from private.nl_mail_reservations');
  const clock = `2031-03-15 10:00:00+00`;
  const clients = Array.from({ length: 20 }, () => mk());
  await Promise.all(clients.map((c) => c.connect()));
  try {
    const tag = `rp:k${sfx}`;
    await sleep(20);
    const jobs = clients.map((c, i) => (async () => {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', $1, true)`, [clock]);
      const r = await q(c, `select public.svc_nl_budget_reserve('report', $1) as ok`, [`${tag}-${i}`]);
      await q(c, 'commit');
      return r.rows[0].ok;
    })());
    const oks = await Promise.all(jobs);
    assert.equal(oks.filter(Boolean).length, 5);
  } finally {
    await Promise.all(clients.map((c) => c.end().catch(() => {})));
  }
});

// ----------------------------------------------------------------------------------------------------------------------
// AC-N1-24 duplicate provider event svix_id concurrent → one new, one dup
// ----------------------------------------------------------------------------------------------------------------------
test('AC-N1-24 concurrent duplicate svc_nl_provider_event → one new and one dup', { timeout: 30_000 }, async () => {
  const svix = `ev-dup-${sfx}`;
  const email = `d24-${sfx}@example.test`;
  const pe = async (delay) => {
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2031-05-01 10:00:00+00', true)`);
      await sleep(delay);
      const r = await q(c, `select public.svc_nl_provider_event($1, 'email.delivered', null,
        array[extensions.digest($2, 'sha256')], null, null) as r`, [svix, email]);
      await q(c, 'commit');
      return r.rows[0].r;
    } catch (e) {
      await q(c, 'rollback').catch(() => {});
      throw e;
    } finally {
      await c.end();
    }
  };
  const tags = await Promise.all([pe(5), pe(15)]);
  assert.deepEqual([...tags].sort(), ['dup', 'new']);
  const n = await q(obs, `select count(*)::int n from private.nl_provider_events where svix_id = $1`, [svix]);
  assert.equal(n.rows[0].n, 1);
});