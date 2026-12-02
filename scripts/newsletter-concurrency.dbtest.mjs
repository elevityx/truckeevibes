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
});
after(async () => {
  for (const c of [obs, A, B]) await c.end().catch(() => {});
});

async function enrollOpen() {
  await q(obs, 'update private.nl_settings set enroll_open = true where id = 1');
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
    const r = await c.query(`select public.svc_nl_subscribe($1, '{}'::jsonb, 'sheet', null, $2) as r`, [email, sec(n)]);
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
      const r = await q(c, `select public.svc_nl_subscribe($1, '{}'::jsonb, 'sheet', null, $2) as r`, [email, sec(n)]);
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
  const tag = `g${sfx}`;
  const clients = Array.from({ length: 60 }, () => mk());
  await Promise.all(clients.map((c) => c.connect()));
  try {
  const jobs = clients.map((c, i) => (async () => {
    await q(c, 'begin');
    await q(c, 'set local role service_role');
    await q(c, `select set_config('nl.now', '2026-12-05 10:00:00+00', true)`);
    await sleep(10);
    const email = `${tag}-${i}@example.test`;
    const r = await q(c, `select public.svc_nl_subscribe($1, '{}'::jsonb, 'sheet', null, $2) as r`, [email, sec(6000 + i)]);
    await q(c, 'commit');
    return r.rows[0].r.act;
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
  await enrollOpen();
  const sub = await subscribeCommitted(email, 16001, '2026-12-02 10:00:00+00');
  assert.equal(sub.act, 'confirm');
  await execService(async (c) => {
    await c.query(`select set_config('nl.now', '2026-12-02 10:00:00+00', true)`);
    await c.query(`select public.svc_nl_confirm($1)`, [sec(16001)]);
  });
  const already = await subscribeCommitted(email, 16002, '2026-12-02 10:11:00+00');
  assert.equal(already.act, 'already');
  await execService(async (c) => {
    await c.query(`select set_config('nl.now', '2026-12-02 10:11:00+00', true)`);
    await c.query(`select public.svc_nl_outbox_fill($1::uuid, '{"to":"x"}')`, [already.outbox]);
  });
  const { public_id } = (await q(obs, `select public_id from private.nl_subscribers where email = $1`, [email])).rows[0];
  return { email, public_id, outbox: already.outbox };
}

test('AC-N1-16 concurrent prepare and unsubscribe → exactly one prepare go:true and one valid fence outcome', { timeout: 45_000 }, async () => {
  const email = `u16c-${sfx}@example.test`;
  const { public_id, outbox } = await mkQueuedAlready(email);
  await execService(async (c) => {
    await c.query(`select set_config('nl.now', '2026-12-02 10:12:00+00', true)`);
    await c.query(`select public.svc_nl_worker_begin($1::uuid)`, [WORKER]);
    await c.query(`select count(*) from public.svc_nl_outbox_claim($1::uuid, 500)`, [WORKER]);
  });

  let pA; let pB;
  try {
    await q(A, 'begin');
    await q(A, 'set local role service_role');
    await q(A, `select set_config('nl.now', '2026-12-02 10:12:00+00', true)`);
    await q(B, 'begin');
    await q(B, 'set local role service_role');
    await q(B, `select set_config('nl.now', '2026-12-02 10:12:00+00', true)`);
    pA = start(A, `select public.svc_nl_prepare($1, $2::uuid) as r`, [`ob:${outbox}`, WORKER]);
    await sleep(30);
    pB = start(B, `select public.svc_nl_unsubscribe($1::uuid, 1, null, false) as r`, [public_id]);
    const [ra, rb] = await Promise.all([pA, pB]);
    assert.ok(ra.ok && rb.ok);
    await q(A, 'commit');
    await q(B, 'commit');
    const prep = ra.row.r;
    const unsub = rb.row.r;
    const st = (await q(obs, `select state from private.nl_outbox where id = $1`, [outbox])).rows[0].state;
    const unsubOk = unsub.ok === true;
    assert.ok(unsubOk);
    if (prep.go === true) {
      assert.equal(st, 'attempting', 'prepare-first leaves attempting until a later fence');
    } else {
      assert.equal(prep.code, 'revoked', 'unsubscribe-first yields revoked');
      assert.equal(st, 'skipped_revoked');
      assert.equal((await q(obs, `select payload_text is null as n from private.nl_outbox where id = $1`, [outbox])).rows[0].n, true);
    }
  } finally {
    await q(A, 'rollback').catch(() => {});
    await q(B, 'rollback').catch(() => {});
  }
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
  const unr = await execService(async (c) => {
    await c.query(`select set_config('nl.now', '2026-12-02 13:00:00+00', true)`);
    const r = await c.query(`select public.svc_nl_unsubscribe((select public_id from private.nl_subscribers where email = $1), 1, null, true) as r`, [email]);
    return r.rows[0];
  });
  assert.equal(unr.r.ok, true);
  const nonce = unr.r.undo_nonce;
  const pid = (await q(obs, `select public_id from private.nl_subscribers where email = $1`, [email])).rows[0].public_id;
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
  await execService(async (c) => {
    await c.query(`select set_config('nl.now', '2026-12-11 10:00:00+00', true)`);
    await c.query(`select public.svc_nl_budget_reserve('report', 'rp:preface')`);
  });
  const clients = Array.from({ length: 20 }, () => mk());
  await Promise.all(clients.map((c) => c.connect()));
  try {
    const tag = `rp:k${sfx}`;
    const jobs = clients.map((c, i) => (async () => {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2026-12-11 10:00:00+00', true)`);
      await sleep(5);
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
  const pe = async () => {
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2026-12-09 10:00:00+00', true)`);
      await sleep(8);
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
  const tags = await Promise.all([pe(), pe()]);
  assert.deepEqual([...tags].sort(), ['dup', 'new']);
  const n = await q(obs, `select count(*)::int n from private.nl_provider_events where svix_id = $1`, [svix]);
  assert.equal(n.rows[0].n, 1);
});