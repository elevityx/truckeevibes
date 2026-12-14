// Spec_Newsletter AC-N1-05, -16, -17, -23, -24, AC-N2-03, -11, AC-N3-05, Amendment N3a-1 #2 and N3a-2 #1 (concurrency halves). Committed fixtures, multiple pg clients.
// N2 cases use a verified barrier: the first transaction is held open and the second is proven to wait on a lock
// (pg_stat_activity wait_event_type = 'Lock') before the first commits.
// Run with `npm run db:test:concurrency` (node:test). The `.dbtest.mjs` suffix keeps it out of vitest's `scripts/**/*.test.mjs` include.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { assertLocalStack, pgHost } from './lib/local-stack-guard.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_DB_URL = 'postgresql://postgres@127.0.0.1:55422/postgres';
const DB_URL = process.env.DB_URL ?? DEFAULT_DB_URL;
assertLocalStack({ dbUrl: DB_URL });
const sfx = randomBytes(4).toString('hex');
const WORKER = '00000000-0000-4000-8000-00000000c001';

const mk = () => {
  const u = new URL(DB_URL);
  return new pg.Client({
    host: pgHost(u.hostname), port: Number(u.port), database: u.pathname.slice(1) || 'postgres',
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

test('AC-N1-16 concurrent unsubscribe vs prepare on a claimed row → revoked or go:false, never go:true with payload', { timeout: 60_000 }, async () => {
  const email = `u16-race-${randomBytes(6).toString('hex')}@example.test`;
  const { public_id, outbox } = await mkQueuedAlready(email);
  await execService(async (c) => {
    await c.query(`select set_config('nl.now', '2032-09-01 10:12:00+00', true)`);
    await c.query(`select public.svc_nl_worker_begin($1::uuid)`, [WORKER]);
    await c.query(`select public.svc_nl_outbox_claim($1::uuid, 1)`, [WORKER]);
  });
  const prepRace = async () => {
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2032-09-01 10:13:00+00', true)`);
      await sleep(8);
      const r = await q(c, `select public.svc_nl_prepare($1, $2::uuid) as r`, [`ob:${outbox}`, WORKER]);
      await q(c, 'commit');
      return r.rows[0].r;
    } catch (e) {
      await q(c, 'rollback').catch(() => {});
      throw e;
    } finally {
      await c.end();
    }
  };
  const unsubRace = async () => {
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2032-09-01 10:13:00+00', true)`);
      await sleep(8);
      await q(c, `select public.svc_nl_unsubscribe($1::uuid, 1, null, false)`, [public_id]);
      await q(c, 'commit');
      return 'unsub';
    } catch (e) {
      await q(c, 'rollback').catch(() => {});
      throw e;
    } finally {
      await c.end();
    }
  };
  await Promise.all([prepRace(), unsubRace()]);
  const row = (await q(obs, `select state, payload_text from private.nl_outbox where id = $1`, [outbox])).rows[0];
  assert.ok(row.state === 'skipped_revoked' || row.state === 'attempting', `state=${row.state}`);
  if (row.state === 'skipped_revoked') assert.equal(row.payload_text, null);
});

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
test('N1a-1 suppression before subscribe → no subscriber row', { timeout: 30_000 }, async () => {
  await enrollOpen();
  const email = `sup-race-${sfx}@example.test`;
  const h = await q(obs, `select extensions.digest($1, 'sha256') as h`, [email]);
  const suppressRace = async () => {
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2032-10-01 10:00:00+00', true)`);
      await sleep(10);
      await q(c, `select public.svc_nl_suppress($1::bytea, 'manual')`, [h.rows[0].h]);
      await q(c, 'commit');
    } finally {
      await c.end();
    }
  };
  const subRace = async () => {
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2032-10-01 10:00:00+00', true)`);
      await sleep(5);
      const r = await q(c, `select public.svc_nl_subscribe($1, '{}'::jsonb, 'sheet', null, $2) as r`, [email, sec(8101)]);
      await q(c, 'commit');
      return r.rows[0].r.act;
    } finally {
      await c.end();
    }
  };
  await Promise.all([suppressRace(), subRace()]);
  const n = await q(obs, `select count(*)::int n from private.nl_subscribers where email = $1`, [email]);
  assert.ok(n.rows[0].n === 0 || (await q(obs, `select status from private.nl_suppressions z join private.nl_subscribers s on s.email_hash = z.email_hash where s.email = $1`, [email])).rows[0]?.status === 'suppressed');
});

test('N1a-1 retention vs subscribe renewal keeps the subscriber', { timeout: 60_000 }, async () => {
  const email = `ret-race-${sfx}@example.test`;
  await enrollOpen();
  const sub1 = await subscribeCommitted(email, 8201, '2032-11-01 08:00:00+00');
  assert.equal(sub1.act, 'confirm');
  await q(obs, `update private.nl_challenges set expires_at = '2032-10-20 08:00:00+00' where secret_hash = $1`,
    [sec(8201)]);
  const retain = async () => {
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, `select set_config('nl.now', '2032-11-02 12:00:00+00', true)`);
      await sleep(10);
      await q(c, `select private.nl_retention()`);
      await q(c, 'commit');
    } finally {
      await c.end();
    }
  };
  const renew = async () => {
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2032-11-02 11:59:00+00', true)`);
      await sleep(5);
      const r = await q(c, `select public.svc_nl_subscribe($1, '{}'::jsonb, 'sheet', null, $2) as r`, [email, sec(8202)]);
      await q(c, 'commit');
      return r.rows[0].r.act;
    } finally {
      await c.end();
    }
  };
  await Promise.all([retain(), renew()]);
  const row = await q(obs, `select count(*)::int n from private.nl_subscribers where email = $1 and status = 'pending'`, [email]);
  assert.equal(row.rows[0].n, 1);
  const ob = await q(obs, `select count(*)::int n from private.nl_outbox o join private.nl_subscribers s on s.id = o.subscriber_id where s.email = $1 and o.kind = 'confirm'`, [email]);
  assert.ok(ob.rows[0].n >= 1);
});

test('N1a-2 two concurrent confirmations with one held uncommitted → one supabase_pro alert', { timeout: 120_000 }, async () => {
  await enrollOpen();
  await q(obs, 'delete from private.nl_alerts where dedupe_key like $1', ['supabase_pro:%']);
  await q(obs, `delete from private.nl_outbox where subscriber_id in (select id from private.nl_subscribers where email like 'c250-%')`);
  await q(obs, `delete from private.nl_challenges where email_hash in (select email_hash from private.nl_subscribers where email like 'c250-%')`);
  await q(obs, `delete from private.nl_prefs where subscriber_id in (select id from private.nl_subscribers where email like 'c250-%')`);
  await q(obs, `delete from private.nl_subscribers where email like 'c250-%'`);
  await q(obs, `insert into private.nl_subscribers (email, email_hash, status, source, wording_version)
      select 'c250-fill-' || g || '@example.test', extensions.digest('c250-fill-' || g || '@example.test', 'sha256'), 'active', 'sheet', 'privacy-2026-12'
        from generate_series(1, 248) g`);
  const t0 = '2032-12-02 10:00:00+00';
  const emA = `c250-a-${sfx}@example.test`;
  const emB = `c250-b-${sfx}@example.test`;
  await subscribeCommitted(emA, 8391, t0);
  await subscribeCommitted(emB, 8392, t0);
  const holdA = async () => {
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2032-12-02 10:05:00+00', true)`);
      await q(c, `select public.svc_nl_confirm($1)`, [sec(8391)]);
      await sleep(12);
      await q(c, 'commit');
    } catch (e) {
      await q(c, 'rollback').catch(() => {});
      throw e;
    } finally {
      await c.end();
    }
  };
  const confirmB = async () => {
    await sleep(5);
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2032-12-02 10:05:00+00', true)`);
      await q(c, `select public.svc_nl_confirm($1)`, [sec(8392)]);
      await q(c, 'commit');
    } finally {
      await c.end();
    }
  };
  await Promise.all([holdA(), confirmB()]);
  const alerts = await q(obs, `select count(*)::int n from private.nl_alerts where dedupe_key = 'supabase_pro:250'`);
  assert.equal(alerts.rows[0].n, 1);
});

test('N1a-1 two concurrent confirmations crossing 250 active subscribers → one supabase_pro alert', { timeout: 120_000 }, async () => {
  await enrollOpen();
  await q(obs, 'delete from private.nl_alerts where dedupe_key like $1', ['supabase_pro:%']);
  await q(obs, `delete from private.nl_outbox where subscriber_id in (select id from private.nl_subscribers where email like 'c250-%')`);
  await q(obs, `delete from private.nl_challenges where email_hash in (select email_hash from private.nl_subscribers where email like 'c250-%')`);
  await q(obs, `delete from private.nl_prefs where subscriber_id in (select id from private.nl_subscribers where email like 'c250-%')`);
  await q(obs, `delete from private.nl_subscribers where email like 'c250-%'`);
  await q(obs, `insert into private.nl_subscribers (email, email_hash, status, source, wording_version)
      select 'c250-fill-' || g || '@example.test', extensions.digest('c250-fill-' || g || '@example.test', 'sha256'), 'active', 'sheet', 'privacy-2026-12'
        from generate_series(1, 248) g`);
  const t0 = '2032-12-02 10:00:00+00';
  const emA = `c250-a-${sfx}@example.test`;
  const emB = `c250-b-${sfx}@example.test`;
  await subscribeCommitted(emA, 8391, t0);
  await subscribeCommitted(emB, 8392, t0);
  const confirmBoth = async (seedN) => {
    const c = mk();
    await c.connect();
    try {
      await q(c, 'begin');
      await q(c, 'set local role service_role');
      await q(c, `select set_config('nl.now', '2032-12-02 10:05:00+00', true)`);
      await sleep(8);
      await q(c, `select public.svc_nl_confirm($1)`, [sec(seedN)]);
      await q(c, 'commit');
    } finally {
      await c.end();
    }
  };
  await Promise.all([confirmBoth(8391), confirmBoth(8392)]);
  const alerts = await q(obs, `select count(*)::int n from private.nl_alerts where dedupe_key = 'supabase_pro:250'`);
  assert.equal(alerts.rows[0].n, 1);
});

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

// ----------------------------------------------------------------------------------------------------------------------
// N2 (Amendment N2a-1 §16.12 item 7): lock order and edit races with verified barriers. Every case resets the N2 state it
// touches and the suite restores the default schedule afterwards, so later suites see a clean newsletter schedule.
// ----------------------------------------------------------------------------------------------------------------------
const N2_DEFAULTS = `update private.nl_settings set weekly_send_time = '18:00', weekly_lock_lead = '1 hour',
    weekly_draft_lead = '37 hours 30 minutes', weekly_cutoff = '4 hours', weekly_fb_send = '13 hours', weekly_fb_lock_lead = '30 minutes',
    weekly_fb_cutoff = '4 hours', monthly_send_time = '18:00', monthly_draft_lead = '61 hours 30 minutes', monthly_lock_lead = '1 hour',
    monthly_cutoff = '5 hours', monthly_fb_send = '18 hours', monthly_fb_lock_lead = '30 minutes', monthly_fb_cutoff = '4 hours',
    min_spacing = '4 hours' where id = 1`;
const runIds = [];

async function n2Reset(clock) {
  await q(obs, N2_DEFAULTS);
  await q(obs, 'delete from private.nl_issues');
  await q(obs, `select set_config('nl.now', $1, false)`, [clock]);
  await q(obs, 'select private.nl_plan_issues()');
}

async function n2Settings(clock, json) {
  const c = mk();
  await c.connect();
  try {
    await q(c, 'begin');
    await q(c, `select set_config('nl.now', $1, true)`, [clock]);
    const r = await q(c, `select private.nl_set_settings($1::jsonb, 'nl_conc') as r`, [json]);
    await q(c, 'commit');
    return r.rows[0].r;
  } finally {
    await c.end();
  }
}

const openClients = new Set();
/** Close every transaction a failed case left open (closing the connection rolls it back). */
async function closeAll() {
  for (const c of openClients) await c.end().catch(() => {});
  openClients.clear();
}

/** Open a transaction on a fresh client at `clock`; returns { c, pid }. */
async function openTx(clock) {
  const c = mk();
  await c.connect();
  openClients.add(c);
  await q(c, 'begin');
  await q(c, `select set_config('nl.now', $1, true)`, [clock]);
  const pid = (await q(c, 'select pg_backend_pid() as pid')).rows[0].pid;
  return { c, pid };
}

/** Resolves once `pid` is waiting on a heavyweight lock (the barrier); fails after 10 s. */
async function waitBlocked(pid) {
  for (let i = 0; i < 200; i++) {
    const r = await q(obs, `select wait_event_type from pg_stat_activity where pid = $1`, [pid]);
    if (r.rows[0]?.wait_event_type === 'Lock') return;
    await sleep(50);
  }
  assert.fail(`pid ${pid} never waited on a lock`);
}

async function finishTx(tx, sql = 'commit') {
  try { await q(tx.c, sql); } finally { openClients.delete(tx.c); await tx.c.end(); }
}

/** node:test wrapper for N2 cases: always closes held transactions, even when an assertion fails. */
function n2test(name, opts, fn) {
  test(name, opts, async () => {
    try { await fn(); } finally { await closeAll(); }
  });
}

async function issue(code) {
  return (await q(obs, `select id, status, stage, revision, send_at, lock_at, fb_send_at from private.nl_issues where code = $1`, [code])).rows[0];
}

async function settingsRow() {
  return (await q(obs, `select weekly_send_time::text, weekly_fb_send::text, weekly_fb_cutoff::text, monthly_send_time::text
      from private.nl_settings where id = 1`)).rows[0];
}

async function freshRuns(at) {
  const r = await q(obs, `insert into public.source_runs (id, source_id, status, started_at, finished_at)
      select gen_random_uuid(), es, 'ok', $1::timestamptz - interval '10 minutes', $1::timestamptz from private.nl_eligible_sources() es
      returning id`, [at]);
  runIds.push(...r.rows.map((x) => x.id));
}

const COLLIDE = '{"weekly_fb_send":"13 hours","weekly_fb_cutoff":"4 hours","monthly_send_time":"06:00"}';
const WIDE_FB = '{"weekly_fb_send":"48 hours","weekly_fb_cutoff":"12 hours","monthly_send_time":"10:00"}';

n2test('AC-N2-03 settings change waits for a held nl_propose, then sees the proposed issue as retained → collision', { timeout: 60_000 }, async () => {
  const clock = '2026-12-19 13:00:00+00';
  await n2Reset(clock);
  assert.equal((await n2Settings(clock, WIDE_FB)).ok, true);
  const w = await issue('W-2026-12-21');
  const B = await openTx(clock);
  const prop = (await q(B.c, `select private.nl_propose($1::uuid, 'sql', 0, '{}'::jsonb) as r`, [w.id])).rows[0].r;
  assert.equal(prop.ok, true);
  const A = await openTx(clock);
  const aRes = q(A.c, `select private.nl_set_settings($1::jsonb, 'nl_conc') as r`, [COLLIDE]).then((r) => r.rows[0].r, (err) => ({ err }));
  await waitBlocked(A.pid);
  await finishTx(B);
  const r = await aRes;
  await finishTx(A);
  assert.equal(r.err, undefined, String(r.err?.message));
  assert.deepEqual(r, { ok: false, code: 'collision' });
  assert.deepEqual(await settingsRow(), { weekly_send_time: '18:00:00', weekly_fb_send: '48:00:00', weekly_fb_cutoff: '12:00:00', monthly_send_time: '10:00:00' });
  const after = await issue('W-2026-12-21');
  assert.equal(after.status, 'proposed');
  assert.equal(after.id, w.id);
});

n2test('AC-N2-03 nl_propose waits for a held settings change, then finds the issue regenerated (no deadlock)', { timeout: 60_000 }, async () => {
  const clock = '2026-12-19 13:00:00+00';
  await n2Reset(clock);
  assert.equal((await n2Settings(clock, WIDE_FB)).ok, true);
  const w = await issue('W-2026-12-21');
  const A = await openTx(clock);
  const set = (await q(A.c, `select private.nl_set_settings($1::jsonb, 'nl_conc') as r`, [COLLIDE])).rows[0].r;
  assert.equal(set.ok, true);
  const B = await openTx(clock);
  const bRes = q(B.c, `select private.nl_propose($1::uuid, 'sql', 0, '{}'::jsonb) as r`, [w.id]).then((r) => r.rows[0].r, (err) => ({ err }));
  await waitBlocked(B.pid);
  await finishTx(A);
  const r = await bRes;
  await finishTx(B);
  assert.equal(r.err, undefined, String(r.err?.message));
  assert.deepEqual(r, { ok: false, code: 'unknown' });
  const now = await issue('W-2026-12-21');
  assert.notEqual(now.id, w.id);
  assert.equal(now.status, 'planned');
  assert.equal(new Date(now.fb_send_at).toISOString(), '2026-12-21T15:00:00.000Z', 'regenerated with the committed default fallback (Mon 07:00 PST)');
});

n2test('AC-N2-03 run_newsletter locking an issue vs a settings change, both orders: no deadlock, committed schedule wins', { timeout: 90_000 }, async () => {
  const clock = '2026-12-14 01:02:00+00';
  await q(obs, readFileSync(join(repoRoot, 'supabase/tests/fixtures/nl_events.sql'), 'utf8'));
  await freshRuns('2026-12-14 00:55:00+00');
  // order 1: the cron run holds its transaction; the settings change waits, then keeps the locked issue's instants
  await n2Reset(clock);
  const R = await openTx(clock);
  await q(R.c, 'select private.run_newsletter()');
  const S = await openTx(clock);
  const sRes = q(S.c, `select private.nl_set_settings('{"weekly_send_time":"19:00"}'::jsonb, 'nl_conc') as r`).then((r) => r.rows[0].r, (err) => ({ err }));
  await waitBlocked(S.pid);
  await finishTx(R);
  const s1 = await sRes;
  await finishTx(S);
  assert.equal(s1.err, undefined, String(s1.err?.message));
  assert.equal(s1.ok, true);
  const locked = await issue('W-2026-12-14');
  assert.equal(locked.status, 'locked');
  assert.equal(new Date(locked.lock_at).toISOString(), '2026-12-14T01:00:00.000Z', 'locked issue keeps its instants');
  assert.equal(new Date((await issue('W-2026-12-21')).send_at).toISOString(), '2026-12-21T03:00:00.000Z', 'planned issue regenerated at 19:00 PST');
  // order 2: the settings change holds; the cron run waits, then sees the regenerated issue whose lock is still ahead
  await n2Reset(clock);
  const S2 = await openTx(clock);
  assert.equal((await q(S2.c, `select private.nl_set_settings('{"weekly_send_time":"19:00"}'::jsonb, 'nl_conc') as r`)).rows[0].r.ok, true);
  const R2 = await openTx(clock);
  const rRes = q(R2.c, 'select private.run_newsletter()').then(() => ({}), (err) => ({ err }));
  await waitBlocked(R2.pid);
  await finishTx(S2);
  const r2 = await rRes;
  await finishTx(R2);
  assert.equal(r2.err, undefined, String(r2.err?.message));
  const planned = await issue('W-2026-12-14');
  assert.equal(planned.status, 'proposed', 'regenerated issue (lock 02:00Z) is drafted, not locked, at 01:02Z');
  assert.equal(new Date(planned.lock_at).toISOString(), '2026-12-14T02:00:00.000Z');
});

n2test('AC-N2-11 two concurrent nl_edit_picks on revision 3 → one ok (revision 4), one stale with the current list', { timeout: 60_000 }, async () => {
  const clock = '2026-12-05 13:00:00+00';
  await q(obs, readFileSync(join(repoRoot, 'supabase/tests/fixtures/nl_events.sql'), 'utf8'));
  await n2Reset(clock);
  const w = await issue('W-2026-12-14');
  const setup = await openTx(clock);
  await q(setup.c, `select private.nl_propose($1::uuid, 'sql', 0, '{}'::jsonb)`, [w.id]);
  await q(setup.c, `select private.nl_edit_picks('W-2026-12-14', 1, '[{"op":"line","letter":"A","text":"First owner line here."}]'::jsonb)`);
  await q(setup.c, `select private.nl_edit_picks('W-2026-12-14', 2, '[{"op":"line","letter":"B","text":"Second owner line here."}]'::jsonb)`);
  await finishTx(setup);
  assert.equal((await issue('W-2026-12-14')).revision, 3);
  const A = await openTx(clock);
  const a = (await q(A.c, `select private.nl_edit_picks('W-2026-12-14', 3, '[{"op":"line","letter":"C","text":"Edit from connection A."}]'::jsonb) as r`)).rows[0].r;
  assert.deepEqual([a.ok, a.revision], [true, 4]);
  const B = await openTx(clock);
  const bRes = q(B.c, `select private.nl_edit_picks('W-2026-12-14', 3, '[{"op":"line","letter":"D","text":"Edit from connection B."}]'::jsonb) as r`)
    .then((r) => r.rows[0].r, (err) => ({ err }));
  await waitBlocked(B.pid);
  await finishTx(A);
  const b = await bRes;
  await finishTx(B);
  assert.equal(b.err, undefined, String(b.err?.message));
  assert.equal(b.code, 'stale');
  assert.equal(b.revision, 4);
  const committed = await q(obs, `select count(*)::int n from private.nl_picks p join private.nl_issues i on i.id = p.issue_id
      where i.code = 'W-2026-12-14'`);
  assert.equal(b.picks.length, committed.rows[0].n, 'stale carries the full committed list');
  assert.ok(b.picks.some((p) => p.line === 'Edit from connection A.'), 'stale list shows the committed edit');
  const final = await q(obs, `select revision, (select count(*)::int from private.nl_picks p where p.issue_id = i.id and p.line like 'Edit from connection %') n
      from private.nl_issues i where code = 'W-2026-12-14'`);
  assert.deepEqual(final.rows[0], { revision: 4, n: 1 });
});

after(async () => {
  const c = mk();
  await c.connect();
  try {
    await c.query(N2_DEFAULTS);
    await c.query('delete from private.nl_issues');
    if (runIds.length) await c.query('delete from public.source_runs where id = any($1::uuid[])', [runIds]);
  } finally {
    await c.end();
  }
});

// ----------------------------------------------------------------------------------------------------------------------
// Newsletter N3 (Spec §6.2 issue rows, §3.5 fences, §7.2): barrier cases on nl_sends. Committed fixtures under issue codes in
// 2033; every case removes its issue, events and subscribers afterwards.
// ----------------------------------------------------------------------------------------------------------------------
const N3_SEND = '2033-01-03 02:00:00+00';
const N3_NOW = '2033-01-03 02:00:30+00';
const N3W = '00000000-0000-4000-8000-00000000c3a1';

async function n3Setup(tag, nSubs) {
  const s6 = sfx.slice(0, 6);
  const evIds = [];
  for (let n = 1; n <= 3; n++) {
    const r = await q(obs, `insert into public.events (region_id, slug, title, normalized_title, summary, starts_at, time_known, start_day,
        area, status, published_at, organizer_url)
      select r.id, $1, $2, private.normalize_title($2), 'Nl concurrency fixture.', $3::timestamptz, true, ($3::timestamptz at time zone 'America/Los_Angeles')::date,
        'truckee', 'published', now(), 'https://organizer.example.test/c'
        from public.regions r where r.slug = 'truckee' returning id`,
      [`nlconc-${tag}-${n}-${s6}`, `Concurrency fixture ${tag} ${n}`, `2033-01-0${4 + n} 20:00:00+00`]);
    evIds.push(r.rows[0].id);
  }
  await q(obs, `delete from private.nl_issues where code = 'W-2033-01-03'`);
  const iss = await q(obs, `insert into private.nl_issues (kind, code, period_start, period_end, draft_at, lock_at, send_at, cutoff_at,
      fb_lock_at, fb_send_at, fb_cutoff_at, status, revision, locked_at)
    values ('weekly', 'W-2033-01-03', '2033-01-03', '2033-01-10', $1::timestamptz - interval '37 hours', $1::timestamptz - interval '1 hour', $1::timestamptz,
      $1::timestamptz + interval '4 hours', $1::timestamptz + interval '12 hours 30 minutes', $1::timestamptz + interval '13 hours',
      $1::timestamptz + interval '17 hours', 'locked', 2, $1::timestamptz - interval '1 hour') returning id`, [N3_SEND]);
  const issueId = iss.rows[0].id;
  await q(obs, `insert into private.nl_picks (issue_id, event_id, letter, rank, line, chosen_by, content_class, line_by, score, reason)
    select $1, e, chr(64 + o::int), o, 'A concurrency fixture line.', 'sql', 'editorial', 'sql', 10, 'base 10'
      from unnest($2::uuid[]) with ordinality u(e, o)`, [issueId, evIds]);
  await q(obs, `insert into private.nl_lock_snapshots (issue_id, revision, picks, locked_at)
    select $1, 2, jsonb_agg(jsonb_build_object('event_id', p.event_id, 'letter', p.letter, 'rank', p.rank, 'line', p.line, 'headline', false)
      order by p.letter), now() from private.nl_picks p where p.issue_id = $1`, [issueId]);
  const emails = [];
  for (let i = 0; i < nSubs; i++) {
    const email = `n3c-${tag}-${i}-${sfx}@example.test`;
    emails.push(email);
    await q(obs, `with s as (insert into private.nl_subscribers (email, email_hash, status, source, token_version, wording_version, created_at)
        values ($1, extensions.digest($1, 'sha256'), 'active', 'sheet', 1, 'privacy-2026-12', '2000-01-01Z') returning id)
      insert into private.nl_prefs (subscriber_id, weekly, monthly) select id, true, true from s`, [email]);
  }
  await q(obs, 'update private.nl_settings set send_on = true where id = 1');
  return { issueId, evIds, emails };
}

async function restoreBudgetRows(kind, period, rows) {
  if (!rows) return;
  const classes = rows.map((r) => r.class);
  if (classes.length === 0) {
    await q(obs, `delete from private.nl_mail_budget where period_kind = $1 and period = $2::date`, [kind, period]);
    return;
  }
  await q(obs, `delete from private.nl_mail_budget
    where period_kind = $1 and period = $2::date and not (class = any($3::text[]))`, [kind, period, classes]);
  for (const row of rows) {
    await q(obs, `update private.nl_mail_budget set used = $4
      where period_kind = $1 and period = $2::date and class = $3`, [kind, period, row.class, row.used]);
  }
}

async function captureNlSettings() {
  await q(obs, `drop table if exists pg_temp.na23d_settings`);
  await q(obs, `create temp table na23d_settings as select * from private.nl_settings where id = 1`);
}

async function restoreNlSettings() {
  await q(obs, `update private.nl_settings s set
      enroll_open = t.enroll_open, send_on = t.send_on, rehearsal_hashes = t.rehearsal_hashes,
      limit_day = t.limit_day, limit_month = t.limit_month, confirm_cap_day = t.confirm_cap_day,
      other_senders_day = t.other_senders_day, other_senders_month = t.other_senders_month,
      budget_senders_confirmed = t.budget_senders_confirmed, send_rate_per_s = t.send_rate_per_s,
      trust_xff = t.trust_xff, require_owner_ok = t.require_owner_ok, postal_address = t.postal_address,
      commercial_content = t.commercial_content, content_note_accepted_at = t.content_note_accepted_at,
      wording_version = t.wording_version, updated_at = t.updated_at,
      weekly_send_time = t.weekly_send_time, weekly_lock_lead = t.weekly_lock_lead,
      weekly_draft_lead = t.weekly_draft_lead, weekly_cutoff = t.weekly_cutoff,
      weekly_fb_send = t.weekly_fb_send, weekly_fb_lock_lead = t.weekly_fb_lock_lead,
      weekly_fb_cutoff = t.weekly_fb_cutoff, monthly_send_time = t.monthly_send_time,
      monthly_draft_lead = t.monthly_draft_lead, monthly_lock_lead = t.monthly_lock_lead,
      monthly_cutoff = t.monthly_cutoff, monthly_fb_send = t.monthly_fb_send,
      monthly_fb_lock_lead = t.monthly_fb_lock_lead, monthly_fb_cutoff = t.monthly_fb_cutoff,
      min_spacing = t.min_spacing, send_reopened_at = t.send_reopened_at
    from pg_temp.na23d_settings t where s.id = 1`);
  await q(obs, `update private.nl_settings s
      set send_reopened_at = t.send_reopened_at, updated_at = t.updated_at
    from pg_temp.na23d_settings t where s.id = 1`);
}

async function n3Cleanup(fx) {
  if (!fx) return;
  await q(obs, 'update private.nl_settings set send_on = false where id = 1');
  await q(obs, `delete from private.nl_mail_reservations where logical_key in (
    select 'nl:' || x.id::text from private.nl_sends x where x.issue_id = $1)`, [fx.issueId]);
  await q(obs, `delete from private.nl_issues where id = $1`, [fx.issueId]);
  await q(obs, `delete from public.events where id = any($1::uuid[])`, [fx.evIds]);
  await q(obs, `delete from private.nl_subscribers where email = any($1::text[])`, [fx.emails]);
}

/** Materialize, then claim and store one payload for `email` (committed); returns the send row id. */
async function n3Ready(fx, email) {
  return execService(async (c) => {
    await c.query(`select set_config('nl.now', $1, true)`, [N3_NOW]);
    await c.query(`select public.svc_nl_materialize($1::uuid, 'https://truckeevibes.com') as r`, [fx.issueId]);
    const ids = (await c.query(`select x.id, x.email from public.svc_nl_issue_claim($1::uuid, $2::uuid, 500) x`, [fx.issueId, N3W])).rows;
    const rid = ids.find((x) => x.email === email)?.id ?? null;
    assert.ok(rid, 'the fixture subscriber row was claimed');
    return rid;
  });
}

async function n3Store(rowId) {
  const text = `{"to":"x@example.test","tags":[{"name":"nl_ref","value":"nl:${rowId}"}]}`;
  return execService(async (c) => {
    await c.query(`select set_config('nl.now', $1, true)`, [N3_NOW]);
    const r = await c.query(`select public.svc_nl_store_payload($1, $2::uuid, $3, extensions.digest(convert_to($3, 'UTF8'), 'sha256')) as ok`,
      [`nl:${rowId}`, N3W, text]);
    return r.rows[0].ok;
  });
}

async function serviceTx(clock) {
  const tx = await openTx(clock);
  await q(tx.c, 'set local role service_role');
  return tx;
}

async function sendRow(fx, email) {
  return (await q(obs, `select x.id, x.state, x.payload_text, x.gate_ok_hash from private.nl_sends x join private.nl_subscribers s on s.id = x.subscriber_id
      where x.issue_id = $1 and s.email = $2`, [fx.issueId, email])).rows[0];
}

n2test('AC-N3-05 barrier: an unsubscribe holding the subscriber lock commits first -> prepare never goes; the row is revoked with its payload erased',
  { timeout: 60_000 }, async () => {
    let fx;
    try {
      fx = await n3Setup('u1', 2);
      await n3Ready(fx, fx.emails[0]);
      const row = await sendRow(fx, fx.emails[0]);
      assert.equal(await n3Store(row.id), true);
      const pid = (await q(obs, 'select public_id from private.nl_subscribers where email = $1', [fx.emails[0]])).rows[0].public_id;
      const A = await serviceTx(N3_NOW);
      const un = await q(A.c, `select public.svc_nl_unsubscribe($1::uuid, 1, null, false) as r`, [pid]);
      assert.equal(un.rows[0].r.ok, true);
      const B = await serviceTx(N3_NOW);
      const bRes = q(B.c, `select public.svc_nl_prepare($1, $2::uuid) as r`, [`nl:${row.id}`, N3W]).then((r) => r.rows[0].r, (err) => ({ err }));
      await waitBlocked(B.pid);
      await finishTx(A);
      const b = await bRes;
      await finishTx(B);
      assert.equal(b.err, undefined, String(b.err?.message));
      assert.equal(b.go, false);
      const after = await sendRow(fx, fx.emails[0]);
      assert.equal(after.state, 'skipped_revoked');
      assert.equal(after.payload_text, null);
      assert.equal(after.gate_ok_hash, null);
    } finally {
      await closeAll();
      await n3Cleanup(fx);
    }
  });

n2test('AC-N3-05 barrier: a prepare that went first holds the subscriber lock; the unsubscribe waits, commits, and leaves the attempting row',
  { timeout: 60_000 }, async () => {
    let fx;
    try {
      fx = await n3Setup('u2', 1);
      await n3Ready(fx, fx.emails[0]);
      const row = await sendRow(fx, fx.emails[0]);
      assert.equal(await n3Store(row.id), true);
      const pid = (await q(obs, 'select public_id from private.nl_subscribers where email = $1', [fx.emails[0]])).rows[0].public_id;
      const B = await serviceTx(N3_NOW);
      const prep = await q(B.c, `select public.svc_nl_prepare($1, $2::uuid) as r`, [`nl:${row.id}`, N3W]);
      assert.equal(prep.rows[0].r.go, true);
      const A = await serviceTx(N3_NOW);
      const aRes = q(A.c, `select public.svc_nl_unsubscribe($1::uuid, 1, null, false) as r`, [pid]).then((r) => r.rows[0].r, (err) => ({ err }));
      await waitBlocked(A.pid);
      await finishTx(B);
      const a = await aRes;
      await finishTx(A);
      assert.equal(a.err, undefined, String(a.err?.message));
      assert.equal(a.ok, true);
      const after = await sendRow(fx, fx.emails[0]);
      assert.equal(after.state, 'attempting', 'the authorized attempt is left to finish; the fence takes only queued rows');
      const st = await q(obs, 'select status from private.nl_subscribers where email = $1', [fx.emails[0]]);
      assert.equal(st.rows[0].status, 'unsubscribed');
    } finally {
      await closeAll();
      await n3Cleanup(fx);
    }
  });

n2test('§7.2 barrier: finalize waits for a prepare holding the issue row (no deadlock) and then reports pending', { timeout: 60_000 }, async () => {
  let fx;
  try {
    fx = await n3Setup('f1', 2);
    await n3Ready(fx, fx.emails[0]);
    const row = await sendRow(fx, fx.emails[0]);
    assert.equal(await n3Store(row.id), true);
    const B = await serviceTx(N3_NOW);
    const prep = await q(B.c, `select public.svc_nl_prepare($1, $2::uuid) as r`, [`nl:${row.id}`, N3W]);
    assert.equal(prep.rows[0].r.go, true);
    const F = await serviceTx(N3_NOW);
    const fRes = q(F.c, `select public.svc_nl_issue_finalize($1::uuid) as r`, [fx.issueId]).then((r) => r.rows[0].r, (err) => ({ err }));
    await waitBlocked(F.pid);
    await finishTx(B);
    const f = await fRes;
    await finishTx(F);
    assert.equal(f.err, undefined, String(f.err?.message));
    assert.deepEqual(f, { ok: false, code: 'pending' });
  } finally {
    await closeAll();
    await n3Cleanup(fx);
  }
});

n2test('§7.2 barrier: two concurrent materializations -> one audience (the second waits, then changes nothing)', { timeout: 60_000 }, async () => {
  let fx;
  try {
    fx = await n3Setup('m1', 3);
    const A = await serviceTx(N3_NOW);
    const a = await q(A.c, `select public.svc_nl_materialize($1::uuid, 'https://truckeevibes.com') as r`, [fx.issueId]);
    const B = await serviceTx(N3_NOW);
    const bRes = q(B.c, `select public.svc_nl_materialize($1::uuid, 'https://truckeevibes.com') as r`, [fx.issueId]).then((r) => r.rows[0].r, (err) => ({ err }));
    await waitBlocked(B.pid);
    await finishTx(A);
    const b = await bRes;
    await finishTx(B);
    assert.ok(a.rows[0].r.rows >= 3, `first materialize rows ${a.rows[0].r.rows}`);
    assert.deepEqual(b, { rows: 0, view: null });
    const n = await q(obs, 'select count(*)::int n from private.nl_sends where issue_id = $1', [fx.issueId]);
    assert.equal(n.rows[0].n, a.rows[0].r.rows);
  } finally {
    await closeAll();
    await n3Cleanup(fx);
  }
});

// ----------------------------------------------------------------------------------------------------------------------
// Amendment N3a-1 #2: one global lock order (settings -> subscriber -> send row). Each case first recreates the interleaving that
// deadlocked before (proved with waitBlocked), then requires both sides to commit without an error.
// ----------------------------------------------------------------------------------------------------------------------
const N3_EXP = '2034-01-01 00:00:00+00';

/** Materialize, claim, store and prepare (go) the row of `email`; returns the row id (state attempting under worker N3W). */
async function n3Attempting(fx, email) {
  await n3Ready(fx, email);
  const row = await sendRow(fx, email);
  assert.equal(await n3Store(row.id), true);
  const go = await execService(async (c) => {
    await c.query(`select set_config('nl.now', $1, true)`, [N3_NOW]);
    return (await c.query(`select public.svc_nl_prepare($1, $2::uuid) as r`, [`nl:${row.id}`, N3W])).rows[0].r;
  });
  assert.deepEqual(go, { go: true });
  return row.id;
}

/** Delete's first step (nl_gate takes the subscriber row for update), held open; the caller then runs svc_nl_delete in it. */
async function deleteHoldingSubscriber(publicId) {
  const D = await openTx(N3_NOW);
  const g = await q(D.c, `select private.nl_gate($1::uuid, 1, $2::timestamptz, true) as code`, [publicId, N3_EXP]);
  assert.equal(g.rows[0].code, null);
  await q(D.c, 'set local role service_role');
  return D;
}

n2test('Amendment N3a-1 #2 barrier: delete holds the subscriber while svc_nl_mark(sent) runs -> no deadlock; delete commits, the row is sent and erased',
  { timeout: 60_000 }, async () => {
    let fx;
    try {
      fx = await n3Setup('dm', 1);
      const rowId = await n3Attempting(fx, fx.emails[0]);
      const pid = await publicIdOf(fx.emails[0]);
      const D = await deleteHoldingSubscriber(pid);
      const M = await serviceTx(N3_NOW);
      const mRes = q(M.c, `select public.svc_nl_mark($1, $2::uuid, 'sent', 're-dm', null, null)`, [`nl:${rowId}`, N3W])
        .then(() => ({}), (err) => ({ err }));
      await waitBlocked(M.pid);
      const dRes = await q(D.c, `select public.svc_nl_delete($1::uuid, 1, $2::timestamptz) as r`, [pid, N3_EXP])
        .then((r) => r.rows[0].r, (err) => ({ err }));
      await finishTx(D, dRes.err ? 'rollback' : 'commit');
      const m = await mRes;
      await finishTx(M, m.err ? 'rollback' : 'commit');
      assert.equal(dRes.err, undefined, `delete: ${dRes.err?.message}`);
      assert.equal(m.err, undefined, `mark: ${m.err?.message}`);
      assert.deepEqual(dRes, { ok: true });
      const r = (await q(obs, 'select state, subscriber_id, payload_text, gate_ok_hash from private.nl_sends where id = $1', [rowId])).rows[0];
      assert.deepEqual(r, { state: 'sent', subscriber_id: null, payload_text: null, gate_ok_hash: null });
      assert.equal((await q(obs, 'select count(*)::int n from private.nl_subscribers where email = $1', [fx.emails[0]])).rows[0].n, 0);
    } finally {
      await closeAll();
      await n3Cleanup(fx);
    }
  });

n2test('Amendment N3a-1 #2 barrier: delete holds the subscriber while an email.sent webhook reconciles its ambiguous row -> no deadlock; both apply',
  { timeout: 60_000 }, async () => {
    let fx;
    const svix = `dm-rec-${sfx}`;
    try {
      fx = await n3Setup('dr', 1);
      const rowId = await n3Attempting(fx, fx.emails[0]);
      await execService(async (c) => {
        await c.query(`select set_config('nl.now', $1, true)`, [N3_NOW]);
        await c.query(`select public.svc_nl_mark($1, $2::uuid, 'ambiguous', null, 'timeout', null)`, [`nl:${rowId}`, N3W]);
      });
      assert.equal((await q(obs, 'select state from private.nl_sends where id = $1', [rowId])).rows[0].state, 'ambiguous');
      const pid = await publicIdOf(fx.emails[0]);
      const D = await deleteHoldingSubscriber(pid);
      const E = await serviceTx(N3_NOW);
      const eRes = q(E.c, `select public.svc_nl_provider_event($1, 'email.sent', null, '{}'::bytea[], 'prov-dr-1', $2) as r`, [svix, `nl:${rowId}`])
        .then((r) => r.rows[0].r, (err) => ({ err }));
      await waitBlocked(E.pid);
      const dRes = await q(D.c, `select public.svc_nl_delete($1::uuid, 1, $2::timestamptz) as r`, [pid, N3_EXP])
        .then((r) => r.rows[0].r, (err) => ({ err }));
      await finishTx(D, dRes.err ? 'rollback' : 'commit');
      const e = await eRes;
      await finishTx(E, e.err ? 'rollback' : 'commit');
      assert.equal(dRes.err, undefined, `delete: ${dRes.err?.message}`);
      assert.equal(e.err, undefined, `webhook: ${e.err?.message}`);
      assert.equal(e, 'new');
      const ev = (await q(obs, 'select applied_at is not null as applied, apply_error from private.nl_provider_events where svix_id = $1', [svix])).rows[0];
      assert.deepEqual(ev, { applied: true, apply_error: null }, 'the event applied (not rolled back as apply_failed)');
      const r = (await q(obs, 'select state, subscriber_id, payload_text from private.nl_sends where id = $1', [rowId])).rows[0];
      assert.deepEqual(r, { state: 'sent', subscriber_id: null, payload_text: null });
    } finally {
      await closeAll();
      await q(obs, 'delete from private.nl_provider_events where svix_id = $1', [svix]);
      await n3Cleanup(fx);
    }
  });

n2test('Amendment N3a-1 #2 barrier: a complaint crossing the stop threshold vs a prepare holding settings -> no deadlock; suppression and stop both commit',
  { timeout: 90_000 }, async () => {
    let fx;
    let filler;
    const svix = `cmp-th-${sfx}`;
    try {
      fx = await n3Setup('ct', 1);
      await q(obs, `delete from private.nl_alerts where dedupe_key like 'complaints_%'`);
      await q(obs, `delete from private.nl_issues where code = 'W-2032-12-27'`);
      filler = (await q(obs, `insert into private.nl_issues (kind, code, period_start, period_end, draft_at, lock_at, send_at, cutoff_at,
          fb_lock_at, fb_send_at, fb_cutoff_at, status)
        values ('weekly', 'W-2032-12-27', '2032-12-27', '2033-01-03', '2032-12-24Z', '2032-12-26Z', '2032-12-27 02:00Z', '2032-12-27 06:00Z',
          '2032-12-27 14:30Z', '2032-12-27 15:00Z', '2032-12-27 19:00Z', 'sent') returning id`)).rows[0].id;
      await q(obs, `insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, done_at)
        select $1, null, 1, 'sent', g, '2033-01-02 03:00Z' from generate_series(1, 300) g`, [filler]);
      await n3Ready(fx, fx.emails[0]);
      const row = await sendRow(fx, fx.emails[0]);
      assert.equal(await n3Store(row.id), true);
      const hash = (await q(obs, 'select email_hash from private.nl_subscribers where email = $1', [fx.emails[0]])).rows[0].email_hash;
      // prepare's first step: the settings row for share (held open), then the complaint for the same subscriber
      const P = await openTx(N3_NOW);
      await q(P.c, 'select 1 from private.nl_settings where id = 1 for share');
      await q(P.c, 'set local role service_role');
      const C = await serviceTx(N3_NOW);
      const cRes = q(C.c, `select public.svc_nl_provider_event($1, 'email.complained', null, array[$2::bytea], null, null) as r`, [svix, hash])
        .then((r) => r.rows[0].r, (err) => ({ err }));
      await waitBlocked(C.pid);
      const pRes = await q(P.c, `select public.svc_nl_prepare($1, $2::uuid) as r`, [`nl:${row.id}`, N3W])
        .then((r) => r.rows[0].r, (err) => ({ err }));
      await finishTx(P, pRes.err ? 'rollback' : 'commit');
      const c = await cRes;
      await finishTx(C, c.err ? 'rollback' : 'commit');
      assert.equal(pRes.err, undefined, `prepare: ${pRes.err?.message}`);
      assert.equal(c.err, undefined, `complaint: ${c.err?.message}`);
      assert.deepEqual(pRes, { go: true }, 'the prepare linearized first (the complaint was not committed yet)');
      const ev = (await q(obs, 'select applied_at is not null as applied, apply_error from private.nl_provider_events where svix_id = $1', [svix])).rows[0];
      assert.deepEqual(ev, { applied: true, apply_error: null }, 'the complaint applied (suppression not rolled back)');
      assert.equal((await q(obs, 'select status from private.nl_subscribers where email = $1', [fx.emails[0]])).rows[0].status, 'suppressed');
      assert.equal((await q(obs, 'select send_on from private.nl_settings where id = 1')).rows[0].send_on, false, '1/300 -> send_on off');
      const al = await q(obs, `select dedupe_key from private.nl_alerts where dedupe_key = 'complaints_stop:2033-01-03'`);
      assert.equal(al.rows.length, 1);
    } finally {
      await closeAll();
      await q(obs, 'delete from private.nl_provider_events where svix_id = $1', [svix]);
      await q(obs, `delete from private.nl_alerts where dedupe_key like 'complaints_%:2033%'`);
      if (filler) await q(obs, 'delete from private.nl_issues where id = $1', [filler]);
      if (fx) {
        await q(obs, `delete from private.nl_suppressions where email_hash in (select email_hash from private.nl_subscribers where email = any($1::text[]))`, [fx.emails]);
      }
      await n3Cleanup(fx);
    }
  });

// Amendment N3a-4 #1 (Bugbot @ c0bd4e7): prepare takes the settings row for share and then the issue row; a finalize whose complaint
// check turns send_on off must take the settings row before the issue row, or the two deadlock and the stop can roll back.
n2test('Amendment N3a-4 #1 barrier: prepare holding settings vs a finalize that turns send_on off -> no deadlock; the stop commits',
  { timeout: 90_000 }, async () => {
    let fx;
    let filler;
    const svix = `cmp-fin-${sfx}`;
    try {
      fx = await n3Setup('pf', 1);
      await q(obs, `delete from private.nl_alerts where dedupe_key like 'complaints_%'`);
      await q(obs, `delete from private.nl_issues where code = 'W-2032-12-27'`);
      filler = (await q(obs, `insert into private.nl_issues (kind, code, period_start, period_end, draft_at, lock_at, send_at, cutoff_at,
          fb_lock_at, fb_send_at, fb_cutoff_at, status)
        values ('weekly', 'W-2032-12-27', '2032-12-27', '2033-01-03', '2032-12-24Z', '2032-12-26Z', '2032-12-27 02:00Z', '2032-12-27 06:00Z',
          '2032-12-27 14:30Z', '2032-12-27 15:00Z', '2032-12-27 19:00Z', 'sent') returning id`)).rows[0].id;
      await q(obs, `insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, done_at)
        select $1, null, 1, 'sent', g, '2033-01-02 03:00Z' from generate_series(1, 300) g`, [filler]);
      await n3Ready(fx, fx.emails[0]);
      const row = await sendRow(fx, fx.emails[0]);
      assert.equal(await n3Store(row.id), true);
      // one complaint in 30 days against 300 sends: at the threshold, so finalize's complaint check turns send_on off
      await q(obs, `insert into private.nl_provider_events (svix_id, type, email_hashes, received_at, applied_at)
        values ($1, 'email.complained', '{}'::bytea[], '2033-01-02 12:00Z', '2033-01-02 12:00Z')`, [svix]);
      // prepare's first step: the settings row for share (held open)
      const P = await openTx(N3_NOW);
      await q(P.c, 'select 1 from private.nl_settings where id = 1 for share');
      await q(P.c, 'set local role service_role');
      const F = await serviceTx(N3_NOW);
      const fRes = q(F.c, `select public.svc_nl_issue_finalize($1::uuid) as r`, [fx.issueId]).then((r) => r.rows[0].r, (err) => ({ err }));
      await waitBlocked(F.pid);
      // prepare's next step takes the issue row: it must not be held by the waiting finalize
      const pRes = await q(P.c, `select public.svc_nl_prepare($1, $2::uuid) as r`, [`nl:${row.id}`, N3W])
        .then((r) => r.rows[0].r, (err) => ({ err }));
      await finishTx(P, pRes.err ? 'rollback' : 'commit');
      const f = await fRes;
      await finishTx(F, f.err ? 'rollback' : 'commit');
      assert.equal(pRes.err, undefined, `prepare: ${pRes.err?.message}`);
      assert.equal(f.err, undefined, `finalize: ${f.err?.message}`);
      assert.deepEqual(pRes, { go: false, code: 'send_off' }, 'the prepare saw the stop and did not authorize the send');
      assert.deepEqual(f, { ok: false, code: 'pending' }, 'the queued row is still within the cutoff');
      assert.equal((await q(obs, 'select send_on from private.nl_settings where id = 1')).rows[0].send_on, false, 'the stop committed');
      const al = await q(obs, `select dedupe_key from private.nl_alerts where dedupe_key = 'complaints_stop:2033-01-03'`);
      assert.equal(al.rows.length, 1);
    } finally {
      await closeAll();
      await q(obs, 'delete from private.nl_provider_events where svix_id = $1', [svix]);
      await q(obs, `delete from private.nl_alerts where dedupe_key like 'complaints_%:2033%'`);
      if (filler) await q(obs, 'delete from private.nl_issues where id = $1', [filler]);
      await n3Cleanup(fx);
    }
  });

// ----------------------------------------------------------------------------------------------------------------------
// Amendment N3a-2 #1: provider-event replay (run_newsletter_send) applies many events in one transaction. Every outbox and send-row
// reconciliation takes the subscriber before the row, and no later event waits on a lock while the transaction holds an earlier
// event's rows (it is left unapplied and uncounted for the next tick). Backlog events are dated 1999 so the replay takes them first;
// today's retention is marked done so the tick does not run it.
// ----------------------------------------------------------------------------------------------------------------------
async function replayPrep(events) {
  const day = (await q(obs, `select ($1::timestamptz at time zone 'America/Los_Angeles')::date::text as d`, [N3_NOW])).rows[0].d;
  const prev = (await q(obs, 'select retention_day::text as d from private.nl_worker where id = 1')).rows[0]?.d ?? null;
  await q(obs, `insert into private.nl_worker (id, retention_day) values (1, $1::date)
    on conflict (id) do update set retention_day = excluded.retention_day`, [day]);
  for (const [i, e] of events.entries()) {
    await q(obs, `insert into private.nl_provider_events (svix_id, type, email_hashes, send_ref, received_at)
      values ($1, $2, $3::bytea[], $4, '1999-01-01Z'::timestamptz + make_interval(secs => $5))`, [e.svix, e.type, e.hashes ?? [], e.ref ?? null, i]);
  }
  return prev;
}

async function replayCleanup(svixIds, prevDay, hashes) {
  await q(obs, 'delete from private.nl_provider_events where svix_id = any($1::text[])', [svixIds]);
  await q(obs, 'delete from private.nl_suppressions where email_hash = any($1::bytea[])', [hashes]);
  await q(obs, `delete from private.nl_alerts where dedupe_key like 'provider_backlog:2033%' or dedupe_key like 'send_config:2033%'`);
  await q(obs, 'update private.nl_worker set retention_day = $1::date where id = 1', [prevDay]);
}

async function eventState(svix) {
  return (await q(obs, `select applied_at is not null as applied, apply_error, apply_attempts from private.nl_provider_events where svix_id = $1`,
    [svix])).rows[0];
}

n2test('Amendment N3a-2 #1 barrier: replay of email.sent (outbox row of S) then a complaint for S, racing delete of S -> no deadlock, no apply_failed',
  { timeout: 60_000 }, async () => {
    let fx;
    let prev = null;
    const ids = [`rd-sent-${sfx}`, `rd-cmp-${sfx}`];
    let hash = null;
    try {
      fx = await n3Setup('rd', 1);
      const sub = (await q(obs, 'select id, email_hash from private.nl_subscribers where email = $1', [fx.emails[0]])).rows[0];
      hash = sub.email_hash;
      const ob = (await q(obs, `insert into private.nl_outbox (kind, subscriber_id, state, sub_version, done_at)
        values ('fresh_link', $1, 'sent', 1, now()) returning id`, [sub.id])).rows[0].id;
      prev = await replayPrep([{ svix: ids[0], type: 'email.sent', ref: `ob:${ob}` }, { svix: ids[1], type: 'email.complained', hashes: [hash] }]);
      const pid = await publicIdOf(fx.emails[0]);
      const D = await deleteHoldingSubscriber(pid);
      const R = await openTx(N3_NOW);
      const rRes = q(R.c, 'select private.run_newsletter_send()').then(() => ({}), (err) => ({ err }));
      await waitBlocked(R.pid);
      const dP = q(D.c, `select public.svc_nl_delete($1::uuid, 1, $2::timestamptz) as r`, [pid, N3_EXP])
        .then((r) => r.rows[0].r, (err) => ({ err }));
      // whichever side returns first ends its transaction, so the other can finish (a deadlock victim returns first)
      let dRes;
      let r;
      if ((await Promise.race([dP.then(() => 'D'), rRes.then(() => 'R')])) === 'D') {
        dRes = await dP;
        await finishTx(D, dRes.err ? 'rollback' : 'commit');
        r = await rRes;
        await finishTx(R, r.err ? 'rollback' : 'commit');
      } else {
        r = await rRes;
        await finishTx(R, r.err ? 'rollback' : 'commit');
        dRes = await dP;
        await finishTx(D, dRes.err ? 'rollback' : 'commit');
      }
      assert.equal(dRes.err, undefined, `delete: ${dRes.err?.message}`);
      assert.equal(r.err, undefined, `replay: ${r.err?.message}`);
      assert.deepEqual(dRes, { ok: true });
      assert.deepEqual(await eventState(ids[0]), { applied: true, apply_error: null, apply_attempts: 0 }, 'email.sent applied');
      assert.deepEqual(await eventState(ids[1]), { applied: true, apply_error: null, apply_attempts: 0 }, 'the complaint applied (no apply_failed)');
      assert.equal((await q(obs, 'select count(*)::int n from private.nl_subscribers where email = $1', [fx.emails[0]])).rows[0].n, 0);
      assert.equal((await q(obs, 'select count(*)::int n from private.nl_outbox where id = $1', [ob])).rows[0].n, 0);
      assert.equal((await q(obs, `select count(*)::int n from private.nl_suppressions where email_hash = $1 and reason = 'complaint'`, [hash])).rows[0].n, 1);
    } finally {
      await closeAll();
      await replayCleanup(ids, prev, hash ? [hash] : []);
      await n3Cleanup(fx);
    }
  });

n2test('Amendment N3a-2 #1: a later replay event never waits while the replay holds an earlier event\'s locks -> left for the next tick, uncounted',
  { timeout: 60_000 }, async () => {
    let fx;
    let prev = null;
    const ids = [`rw-c1-${sfx}`, `rw-c2-${sfx}`];
    let hashes = [];
    try {
      fx = await n3Setup('rw', 2);
      hashes = (await q(obs, 'select email_hash from private.nl_subscribers where email = any($1::text[]) order by email', [fx.emails])).rows
        .map((x) => x.email_hash);
      prev = await replayPrep([{ svix: ids[0], type: 'email.complained', hashes: [hashes[0]] },
        { svix: ids[1], type: 'email.complained', hashes: [hashes[1]] }]);
      const H = await openTx(N3_NOW);
      await q(H.c, 'select 1 from private.nl_subscribers where email = $1 for update', [fx.emails[1]]);
      const R = await openTx(N3_NOW);
      const rRes = q(R.c, 'select private.run_newsletter_send()').then(() => ({}), (err) => ({ err }));
      const raced = await Promise.race([rRes.then(() => 'done'), sleep(5000).then(() => 'waiting')]);
      if (raced !== 'done') await finishTx(H, 'rollback');
      const r = await rRes;
      await finishTx(R, r.err ? 'rollback' : 'commit');
      assert.equal(raced, 'done', 'the replay returned while another transaction still held the second event\'s subscriber');
      await finishTx(H, 'commit');
      assert.equal(r.err, undefined, `replay: ${r.err?.message}`);
      assert.deepEqual(await eventState(ids[0]), { applied: true, apply_error: null, apply_attempts: 0 }, 'the first event applied');
      assert.deepEqual(await eventState(ids[1]), { applied: false, apply_error: null, apply_attempts: 0 }, 'the second is left, not counted');
      const R2 = await openTx(N3_NOW);
      await q(R2.c, 'select private.run_newsletter_send()');
      await finishTx(R2, 'commit');
      assert.deepEqual(await eventState(ids[1]), { applied: true, apply_error: null, apply_attempts: 0 }, 'the next tick applies it');
    } finally {
      await closeAll();
      await replayCleanup(ids, prev, hashes);
      await n3Cleanup(fx);
    }
  });

// ----------------------------------------------------------------------------------------------------------------------
// AC-NA-23 (#255): staff Remove versus the reader's own delete, a version bump, and a held prepare.
// ----------------------------------------------------------------------------------------------------------------------
const NA_ADMIN = 'e1590000-0000-4000-a000-000000000001';
const NA_PWTOTP = JSON.stringify({
  sub: NA_ADMIN, role: 'authenticated', is_anonymous: false, aal: 'aal2',
  amr: [{ method: 'totp', timestamp: 1791564301 }, { method: 'password', timestamp: 1791564300 }],
});

async function requireRemoveFn() {
  const r = await q(obs, `select to_regprocedure('public.admin_nl_remove(uuid)')::text as p`);
  assert.equal(r.rows[0].p, 'admin_nl_remove(uuid)', 'missing function public.admin_nl_remove(uuid)');
}

async function naAdminUp() {
  await q(obs, `insert into auth.users (id, aud, role, email) values ($1, 'authenticated', 'authenticated', 'na-conc-admin@example.test') on conflict (id) do nothing`, [NA_ADMIN]);
  await q(obs, `insert into public.admins (user_id, note) values ($1, 'na concurrency') on conflict (user_id) do nothing`, [NA_ADMIN]);
}

async function naAdminDown() {
  await q(obs, `delete from public.admins where user_id = $1`, [NA_ADMIN]);
  await q(obs, `delete from auth.users where id = $1`, [NA_ADMIN]);
}

async function adminTx(clock) {
  const tx = await openTx(clock);
  await q(tx.c, `select set_config('request.jwt.claims', $1, true)`, [NA_PWTOTP]);
  await q(tx.c, `set local role authenticated`);
  return tx;
}

async function naActive(tag, status = 'active') {
  const email = `na-conc-${tag}-${sfx}@example.test`;
  await q(obs, `insert into private.nl_subscribers (email, email_hash, status, source, token_version, wording_version)
      values ($1, extensions.digest($1, 'sha256'), $2, 'sheet', 1, 'privacy-2026-12')`, [email, status]);
  return { email, pid: await publicIdOf(email) };
}

async function naForget(email) {
  if (!email) return;
  await q(obs, `delete from private.nl_sends where subscriber_id in (select id from private.nl_subscribers where email = $1)`, [email]);
  await q(obs, `delete from private.nl_outbox where subscriber_id in (select id from private.nl_subscribers where email = $1)
      or challenge_id in (select id from private.nl_challenges where email_hash = extensions.digest($1, 'sha256'))`, [email]);
  await q(obs, `delete from private.nl_challenges where email_hash = extensions.digest($1, 'sha256')`, [email]);
  await q(obs, `delete from private.nl_subscribers where email = $1`, [email]);
  const c = mk();
  await c.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('nl.retention', 'on', true)`);
    await c.query(`delete from private.nl_consent_log where email_hash = extensions.digest($1, 'sha256')`, [email]);
    await c.query('commit');
  } finally {
    await c.end();
  }
}

function consentDeletes(email) {
  return q(obs, `select count(*)::int n from private.nl_consent_log where email_hash = extensions.digest($1, 'sha256') and action = 'delete'`, [email]);
}

n2test('AC-NA-23 (a) self-delete holds, staff waits', { timeout: 60_000 }, async () => {
  let sub;
  try {
    await requireRemoveFn();
    await naAdminUp();
    sub = await naActive('a');
    const D = await deleteHoldingSubscriber(sub.pid);
    const S = await adminTx(N3_NOW);
    const sRes = q(S.c, `select public.admin_nl_remove($1::uuid) as r`, [sub.pid]).then((r) => r.rows[0].r, (err) => ({ err }));
    await waitBlocked(S.pid);
    const dRes = await q(D.c, `select public.svc_nl_delete($1::uuid, 1, $2::timestamptz) as r`, [sub.pid, N3_EXP])
      .then((r) => r.rows[0].r, (err) => ({ err }));
    await finishTx(D, dRes.err ? 'rollback' : 'commit');
    const s = await sRes;
    await finishTx(S, 'commit');
    assert.equal(dRes.err, undefined, dRes.err?.message);
    assert.equal(s.err, undefined, s.err?.message);
    assert.deepEqual(s, { ok: false, code: 'not_found' });
    assert.equal((await consentDeletes(sub.email)).rows[0].n, 1);
  } finally {
    await closeAll();
    await naForget(sub?.email);
    await naAdminDown();
  }
});

n2test('AC-NA-23 (b) staff holds, self-delete waits', { timeout: 60_000 }, async () => {
  let sub;
  try {
    await requireRemoveFn();
    await naAdminUp();
    sub = await naActive('b');
    const S = await adminTx(N3_NOW);
    const held = await q(S.c, `select public.admin_nl_remove($1::uuid) as r`, [sub.pid]);
    assert.deepEqual(held.rows[0].r, { ok: true });
    const D = await serviceTx(N3_NOW);
    const dRes = q(D.c, `select public.svc_nl_delete($1::uuid, 1, $2::timestamptz) as r`, [sub.pid, N3_EXP])
      .then((r) => r.rows[0].r, (err) => ({ err }));
    await waitBlocked(D.pid);
    await finishTx(S, 'commit');
    const d = await dRes;
    await finishTx(D, 'commit');
    assert.equal(d.err, undefined, d.err?.message);
    assert.deepEqual(d, { ok: false, code: 'gone' });
    assert.equal((await consentDeletes(sub.email)).rows[0].n, 1);
  } finally {
    await closeAll();
    await naForget(sub?.email);
    await naAdminDown();
  }
});

n2test('AC-NA-23 (c) version bumped while waiting', { timeout: 60_000 }, async () => {
  let sub;
  try {
    await requireRemoveFn();
    await naAdminUp();
    sub = await naActive('c', 'unsubscribed');
    const secret = sec(92301);
    const subTx = await serviceTx(N3_NOW);
    const subRes = await q(subTx.c, `select public.svc_nl_subscribe($1, '{"weekly":true,"monthly":true}'::jsonb, 'sheet', null, $2) as r`, [sub.email, secret]);
    await finishTx(subTx, 'commit');
    assert.equal(subRes.rows[0].r.act, 'confirm');
    const C = await serviceTx(N3_NOW);
    const confirmed = await q(C.c, `select public.svc_nl_confirm($1) as r`, [secret]);
    assert.equal(confirmed.rows[0].r.ok, true);
    assert.equal(confirmed.rows[0].r.version, 2);
    const S = await adminTx(N3_NOW);
    const sRes = q(S.c, `select public.admin_nl_remove($1::uuid) as r`, [sub.pid]).then((r) => r.rows[0].r, (err) => ({ err }));
    await waitBlocked(S.pid);
    await finishTx(C, 'commit');
    const s = await sRes;
    await finishTx(S, 'commit');
    assert.equal(s.err, undefined, s.err?.message);
    assert.deepEqual(s, { ok: true });
    assert.equal((await q(obs, `select count(*)::int n from private.nl_subscribers where email = $1`, [sub.email])).rows[0].n, 0);
  } finally {
    await closeAll();
    await naForget(sub?.email);
    await naAdminDown();
  }
});

n2test('AC-NA-23 (d) staff remove vs a running prepare', { timeout: 60_000 }, async () => {
  let fx;
  let rowId;
  let settingsCaptured = false;
  let monthInserted = false;
  const witnessKey = `keep:na23d${sfx}`;
  let witnessBefore;
  let monthBefore;
  let dayBudgetBefore = null;
  let monthBudgetBefore = null;
  try {
    await requireRemoveFn();
    await naAdminUp();
    await captureNlSettings();
    settingsCaptured = true;
    const reserved = await q(obs, `insert into private.nl_mail_reservations (logical_key, class, utc_day, at)
      values ($1, 'report', '2033-01-03', '2033-01-03 01:02:03+00')
      on conflict (logical_key) do nothing returning logical_key`, [witnessKey]);
    assert.equal(reserved.rowCount, 1, 'the unrelated reservation is this case\'s witness');
    const monthIns = await q(obs, `insert into private.nl_mail_budget (period_kind, period, class, used)
      values ('month', '2033-01-01', 'report', 17)
      on conflict (period_kind, period, class) do nothing returning class`);
    monthInserted = (monthIns.rowCount ?? 0) > 0;
    witnessBefore = (await q(obs, `select logical_key, class, utc_day::text as utc_day, at from private.nl_mail_reservations where logical_key = $1`, [witnessKey])).rows[0];
    monthBefore = (await q(obs, `select period_kind, period::text as period, class, used from private.nl_mail_budget
      where period_kind = 'month' and period = '2033-01-01' and class = 'report'`)).rows[0];
    dayBudgetBefore = (await q(obs, `select class, used from private.nl_mail_budget
      where period_kind = 'day' and period = '2033-01-03' order by class`)).rows;
    monthBudgetBefore = (await q(obs, `select class, used from private.nl_mail_budget
      where period_kind = 'month' and period = '2033-01-01' order by class`)).rows;
    const usage = (await q(obs, `select
        coalesce((select sum(b.used) from private.nl_mail_budget b where b.period_kind = 'day' and b.period = '2033-01-03'), 0)::int as day_used,
        coalesce((select sum(b.used) from private.nl_mail_budget b where b.period_kind = 'month' and b.period = '2033-01-01'), 0)::int as month_used,
        s.other_senders_day, s.other_senders_month
      from private.nl_settings s where s.id = 1`)).rows[0];
    await q(obs, `update private.nl_settings set
        limit_day = greatest(limit_day, $1::int),
        limit_month = greatest(limit_month, $2::int)
      where id = 1`, [
      Number(usage.day_used) + Number(usage.other_senders_day) + 2,
      Number(usage.month_used) + Number(usage.other_senders_month) + 2,
    ]);
    fx = await n3Setup('na', 1);
    rowId = await n3Ready(fx, fx.emails[0]);
    assert.equal(await n3Store(rowId), true);
    const pid = await publicIdOf(fx.emails[0]);
    const B = await serviceTx(N3_NOW);
    const go = await q(B.c, `select public.svc_nl_prepare($1, $2::uuid) as r`, [`nl:${rowId}`, N3W]);
    assert.deepEqual(go.rows[0].r, { go: true });
    const S = await adminTx(N3_NOW);
    const sRes = q(S.c, `select public.admin_nl_remove($1::uuid) as r`, [pid]).then((r) => r.rows[0].r, (err) => ({ err }));
    await waitBlocked(S.pid);
    await finishTx(B, 'commit');
    const s = await sRes;
    await finishTx(S, 'commit');
    assert.equal(s.err, undefined, s.err?.message);
    assert.deepEqual(s, { ok: true });
    const row = await q(obs, `select state, subscriber_id, payload_text, gate_ok_hash from private.nl_sends where id = $1`, [rowId]);
    assert.equal(row.rows[0].state, 'attempting');
    assert.equal(row.rows[0].subscriber_id, null);
    assert.equal(row.rows[0].payload_text, null);
    assert.equal(row.rows[0].gate_ok_hash, null);
    const witnessAfter = (await q(obs, `select logical_key, class, utc_day::text as utc_day, at from private.nl_mail_reservations where logical_key = $1`, [witnessKey])).rows[0];
    const monthAfter = (await q(obs, `select period_kind, period::text as period, class, used from private.nl_mail_budget
      where period_kind = 'month' and period = '2033-01-01' and class = 'report'`)).rows[0];
    assert.deepEqual(witnessAfter, witnessBefore);
    assert.deepEqual(monthAfter, monthBefore);
  } finally {
    await closeAll();
    await n3Cleanup(fx);
    if (rowId) await q(obs, `delete from private.nl_mail_reservations where logical_key = $1`, [`nl:${rowId}`]);
    await restoreBudgetRows('day', '2033-01-03', dayBudgetBefore);
    await restoreBudgetRows('month', '2033-01-01', monthBudgetBefore);
    await q(obs, `delete from private.nl_mail_reservations where logical_key = $1`, [witnessKey]);
    if (monthInserted) {
      await q(obs, `delete from private.nl_mail_budget where period_kind = 'month' and period = '2033-01-01' and class = 'report'`);
    }
    if (settingsCaptured) {
      await restoreNlSettings();
      const same = await q(obs, `select (to_jsonb(s) = (select to_jsonb(t) from pg_temp.na23d_settings t)) as ok
        from private.nl_settings s where s.id = 1`);
      assert.equal(same.rows[0].ok, true);
      await q(obs, `drop table if exists pg_temp.na23d_settings`);
    }
    await naAdminDown();
  }
});
