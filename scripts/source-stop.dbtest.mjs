// Spec_Coverage_Gaps_B3 A.10 / AC-B3A-36 (Amendment R1 item 12): the owner takedown against a concurrent cluster drain and a
// concurrent ingest, on the local stack. Style and helpers of scripts/db-concurrency.dbtest.mjs: committed fixtures, a per-run
// random suffix, sessions A, B, C and obs. The takedown SQL is the real generator output (`takedownSql('st-<sfx>', 'dbtest')`,
// produced once with `npx tsx -e` in before()); the other fixtures reuse it with only the slug literal swapped, and the
// control (iii) swaps `for no key update` for `for update`.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pg from 'pg';

const execFileP = promisify(execFile);
const DEFAULT_DB_URL = 'postgresql://postgres@127.0.0.1:55422/postgres';
const DB_URL = process.env.DB_URL ?? DEFAULT_DB_URL;
const CLUSTER_LOCK_KEY = 7311046001;
const sfx = randomBytes(4).toString('hex');

const mk = () => {
  const u = new URL(DB_URL);
  return new pg.Client({
    host: u.hostname, port: Number(u.port), database: u.pathname.slice(1) || 'postgres',
    user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) || 'postgres', connectionTimeoutMillis: 5000,
  });
};
const A = mk();
const B = mk();
const C = mk();
const obs = mk();
const clients = [A, B, C, obs];
const q = (c, text, params) => c.query(text, params);
/** Start a query without awaiting it; settles to { ok, rows } or { err }, never rejects. */
const start = (c, text, params) => c.query(text, params).then((r) => ({ ok: true, rows: r.rows }), (err) => ({ err }));
const pidOf = async (c) => (await q(c, 'select pg_backend_pid() as pid')).rows[0].pid;

let takedownSql;        // generator output for st-<sfx>
const sqlFor = (slug, { forUpdate = false } = {}) => {
  let s = takedownSql.replace(`x.slug = 'st-${sfx}'`, `x.slug = '${slug}'`);
  if (forUpdate) s = s.replace('for no key update;', 'for update;');
  return s;
};

before(async () => {
  for (const c of clients) {
    try {
      await c.connect();
      await c.query('select 1');
    } catch {
      throw new Error(`db_unreachable ${new URL(DB_URL).host}`);
    }
  }
  const { stdout } = await execFileP('npx', ['tsx', '-e',
    `import { takedownSql } from './ingest/tools/source-stop.ts'; process.stdout.write(JSON.stringify(takedownSql('st-${sfx}', 'dbtest')));`],
  { cwd: new URL('..', import.meta.url).pathname });
  takedownSql = JSON.parse(stdout);
  assert.match(takedownSql, /^do \$tk\$/);
  assert.equal(takedownSql.split(`x.slug = 'st-${sfx}'`).length, 2, 'the slug literal occurs exactly once');
  assert.equal(takedownSql.split('for no key update;').length, 2, 'the row lock occurs exactly once');
});
after(async () => {
  for (const c of clients) await c.end().catch(() => {});
});

// ----------------------------------------------------------------------------------------------------------------------
// helpers
// ----------------------------------------------------------------------------------------------------------------------
const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
function item(key) {
  const s = new Date(Date.now() + (20 + Math.floor(Math.random() * 40)) * 86_400_000);
  s.setUTCHours(2, 0, 0, 0);
  const w = randomBytes(6).toString('hex');   // unrelated words: never clusters with another run's leftovers
  return {
    externalKey: key, title: `${w} Takedown Night`, startsAt: iso(s), endsAt: iso(new Date(s.getTime() + 2 * 3_600_000)), allDay: false,
    timeKnown: true, venueName: `Stop Hall ${w}`, address: '10 Main St', town: 'Truckee', lat: 39.328, lng: -120.1833,
    url: `https://example.test/e/${key}`, priceKind: 'free', age: 'unknown', categoriesHint: ['music'],
  };
}

async function mkSource(slug, trust) {
  const { rows } = await q(obs, `insert into public.sources (slug, name, homepage_url, allowed_hosts, family, class, trust, enabled, cadence,
      ingest_disposition, allowed_methods, terms_url, terms_hash, terms_reviewed_by, terms_reviewed_at, terms_recheck_at)
    values ($1, $2, $3, array['example.test'], 'ics', 'organizer', $4::public.source_trust, true, '24h',
      'permitted', array['feed'], 'https://example.test/terms', repeat('a', 64), 'test', now(), now() + interval '30 days')
    returning id`, [slug, `Stop ${slug}`, `https://example.test/${slug}`, trust]);
  return rows[0].id;
}

/** A fresh, committed grant for exactly this source (other due sources pushed out first, as pg_temp.run_batch does). */
async function grantFor(slug) {
  await q(obs, 'begin');
  try {
    await q(obs, `update public.sources set next_due_at = now() + interval '1 day' where slug <> $1 and next_due_at <= now()`, [slug]);
    await q(obs, `update public.sources set next_due_at = now() where slug = $1`, [slug]);
    await q(obs, 'set local role service_role');
    const { rows } = await q(obs, 'select public.svc_issue_run_grants() as r');
    await q(obs, 'commit');
    const g = rows[0].r.grants.find((x) => x.source.slug === slug);
    assert.ok(g, `no grant issued for ${slug}`);
    return g.grant;
  } catch (e) {
    await q(obs, 'rollback').catch(() => {});
    throw e;
  }
}
const runJson = () => JSON.stringify({ status: 'ok', started_at: iso(new Date(Date.now() - 1000)), http_status: 200, parser_version: 'test-1' });
const INGEST = 'select public.svc_ingest_batch($1, $2::jsonb, $3::jsonb) as r';

/** Ingest in its own committed transaction (session B) and leave the occurrence undrained. */
async function ingestUndrained(slug, items) {
  const tok = await grantFor(slug);
  await q(B, 'begin');
  try {
    await q(B, 'set local role service_role');
    await q(B, INGEST, [tok, runJson(), JSON.stringify(items)]);
    await q(B, 'commit');
  } catch (e) {
    await q(B, 'rollback').catch(() => {});
    throw e;
  }
}

/** obs: wait until `pid` waits on the advisory cluster-drain lock (kind 'advisory') or on any other heavyweight lock ('row'). */
async function waitsOn(pid, kind) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { rows } = await q(obs, `select l.locktype, l.classid, l.objid from pg_locks l where l.pid = $1 and not l.granted`, [pid]);
    const hit = kind === 'advisory'
      ? rows.find((r) => r.locktype === 'advisory' && Number(r.classid) * 2 ** 32 + Number(r.objid) === CLUSTER_LOCK_KEY)
      : rows.find((r) => r.locktype !== 'advisory');
    if (hit) return;
    await sleep(25);
  }
  assert.fail(`session ${pid} did not block on ${kind}`);
}

const seRows = async (sid) => (await q(obs, `select id, source_status, needs_cluster, cluster_id from public.source_events where source_id = $1 order by id`, [sid])).rows;
/** md5 of every event row tied to the source (by cluster id or by an occurrence title); '-' when none. */
const eventSnap = async (sid) => (await q(obs, `select coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') as h from (
    select e.* from public.events e where e.id in (select se.cluster_id from public.source_events se where se.source_id = $1)
       or e.title in (select se.title from public.source_events se where se.source_id = $1)) t`, [sid])).rows[0].h;

/** Run the drain in session c with a time budget: { timedOut, ms, err?, pending? }. */
async function drainIn(c, ms = 5000) {
  const t0 = Date.now();
  const p = start(c, 'select private.cluster_and_publish(500) as r');
  const r = await Promise.race([p, sleep(ms).then(() => 'timeout')]);
  return r === 'timeout' ? { timedOut: true, ms: Date.now() - t0, pending: p } : { ...r, timedOut: false, ms: Date.now() - t0 };
}

async function cleanup(pending = []) {
  await q(A, 'rollback').catch(() => {});
  await q(C, 'rollback').catch(() => {});
  await Promise.allSettled(pending);
  await q(B, 'rollback').catch(() => {});
}

// ----------------------------------------------------------------------------------------------------------------------
// (i) drain + takedown, no deadlock
// ----------------------------------------------------------------------------------------------------------------------
test('AC-B3A-36(i) a drain holding the cluster lock finishes while the takedown waits; the takedown then hides the new event', { timeout: 60_000 }, async (t) => {
  const slug = `st-${sfx}`;
  const sid = await mkSource(slug, 'review');
  await ingestUndrained(slug, [item(`st-i-${sfx}`)]);
  const pre = await seRows(sid);
  assert.equal(pre.length, 1);
  assert.equal(pre[0].needs_cluster, true, 'a real undrained occurrence');
  assert.equal(pre[0].cluster_id, null);

  let pB;
  try {
    await q(A, 'begin');
    await q(A, `select pg_advisory_xact_lock(${CLUSTER_LOCK_KEY})`);
    const bPid = await pidOf(B);
    await q(B, 'begin');
    pB = start(B, sqlFor(slug));
    await waitsOn(bPid, 'advisory');           // B holds FOR NO KEY UPDATE on the row and waits for the drain lock

    const d = await drainIn(A);                 // re-entrant lock; its review card insert takes FOR KEY SHARE on the source row
    t.diagnostic(`drain finished in ${d.ms} ms while the takedown waited`);
    assert.equal(d.timedOut, false, `drain blocked for ${d.ms} ms`);
    assert.equal(d.err?.code, undefined, `drain failed: ${d.err?.code} ${d.err?.message}`);
    const mid = await q(A, `select se.cluster_id, e.status::text as status,
        (select count(*)::int from public.review_cards c where c.event_id = e.id and c.kind = 'event' and c.status = 'open' and c.source_id = $1) as cards
      from public.source_events se join public.events e on e.id = se.cluster_id where se.source_id = $1`, [sid]);
    assert.equal(mid.rows.length, 1, 'the drain clustered the occurrence');
    assert.equal(mid.rows[0].status, 'pending', 'review trust: pending');
    assert.equal(mid.rows[0].cards, 1, 'an open event card naming the source (FK FOR KEY SHARE on the locked row)');
    await q(A, 'commit');

    const rB = await pB;
    assert.equal(rB.err?.code, undefined, `takedown failed: ${rB.err?.code} ${rB.err?.message}`);
    await q(B, 'commit');
  } catch (e) {
    await cleanup(pB ? [pB] : []);
    throw e;
  }

  const ev = (await q(obs, `select e.id, e.status::text as status, e.status_by_admin, e.reject_reason from public.events e
      where e.id = (select cluster_id from public.source_events where source_id = $1)`, [sid])).rows[0];
  assert.equal(ev.status, 'hidden');
  assert.equal(ev.status_by_admin, true);
  assert.equal(ev.reject_reason, `owner_takedown ${slug}: dbtest`);
  const ch = (await q(obs, `select old_value, new_value, decided_by from public.event_changes where event_id = $1 and decided_by = 'rule:owner_takedown'`, [ev.id])).rows;
  assert.deepEqual(ch, [{ old_value: 'pending', new_value: 'hidden', decided_by: 'rule:owner_takedown' }]);
  const cards = (await q(obs, `select status, decision from public.review_cards where event_id = $1 and kind = 'event'`, [ev.id])).rows;
  assert.deepEqual(cards, [{ status: 'closed', decision: 'owner_takedown' }]);
  assert.equal((await q(obs, 'select enabled from public.sources where id = $1', [sid])).rows[0].enabled, false);
  for (const r of await seRows(sid)) {
    assert.equal(r.source_status, 'gone');
    assert.equal(r.needs_cluster, false);
  }
});

// ----------------------------------------------------------------------------------------------------------------------
// (ii) an undrained occurrence retired + a concurrent ingest with a grant issued before the takedown
// ----------------------------------------------------------------------------------------------------------------------
test('AC-B3A-36(ii) takedown retires an undrained occurrence; a concurrent ingest on an earlier grant -> source_not_permitted; a drain adds nothing', { timeout: 60_000 }, async () => {
  const slug = `st-${sfx}b`;
  const sid = await mkSource(slug, 'auto');
  await ingestUndrained(slug, [item(`st-ii-${sfx}`)]);
  const pre = await seRows(sid);
  assert.equal(pre.length, 1);
  assert.equal(pre[0].needs_cluster, true, 'a real undrained occurrence');
  assert.equal(pre[0].cluster_id, null);
  const tok = await grantFor(slug);              // committed BEFORE the takedown starts
  const evBefore = await eventSnap(sid);
  assert.equal(evBefore, '-', 'no event exists for the source before the takedown');

  let pB; let pA;
  try {
    await q(C, 'begin');                         // C: an in-flight drain holds the cluster lock
    await q(C, `select pg_advisory_xact_lock(${CLUSTER_LOCK_KEY})`);
    const bPid = await pidOf(B);
    await q(B, 'begin');
    pB = start(B, sqlFor(slug));
    await waitsOn(bPid, 'advisory');            // B has the row lock

    const aPid = await pidOf(A);
    await q(A, 'begin');
    await q(A, 'set local role service_role');
    pA = start(A, INGEST, [tok, runJson(), JSON.stringify([item(`st-ii2-${sfx}`)])]);
    await waitsOn(aPid, 'row');                  // A's FOR UPDATE on the source row waits for B

    await q(C, 'commit');
    const rB = await pB;
    assert.equal(rB.err?.code, undefined, `takedown failed: ${rB.err?.code} ${rB.err?.message}`);
    await q(B, 'commit');

    const rA = await pA;
    assert.equal(rA.err?.code, '23514', `ingest after the takedown: ${rA.err?.code ?? 'ok'} ${rA.err?.message ?? ''}`);
    assert.equal(rA.err?.message, 'source_not_permitted');
    await q(A, 'rollback');
  } catch (e) {
    await cleanup([pB, pA].filter(Boolean));
    throw e;
  }

  const retired = await seRows(sid);
  assert.equal(retired.length, 1, 'the refused ingest wrote nothing');
  assert.equal(retired[0].id, pre[0].id);
  assert.equal(retired[0].source_status, 'gone');
  assert.equal(retired[0].needs_cluster, false, 'retired from the cluster outbox');
  assert.equal(retired[0].cluster_id, null);
  assert.equal((await q(obs, 'select enabled from public.sources where id = $1', [sid])).rows[0].enabled, false);

  await q(A, 'begin');
  await q(A, 'set local role service_role');
  await q(A, 'select public.svc_cluster_and_publish(500)');
  await q(A, 'commit');
  assert.deepEqual(await seRows(sid), retired, 'the drain did not touch the retired occurrence');
  assert.equal(await eventSnap(sid), '-', 'the drain created no event for the source');
});

// ----------------------------------------------------------------------------------------------------------------------
// (iii) control: FOR UPDATE instead of FOR NO KEY UPDATE must deadlock (or block the drain), proving (i) is sensitive
// ----------------------------------------------------------------------------------------------------------------------
test('AC-B3A-36(iii) control: with FOR UPDATE the drain and the takedown deadlock (40P01) or the drain blocks past 5 s', { timeout: 60_000 }, async (t) => {
  const slug = `st-${sfx}c`;
  const sid = await mkSource(slug, 'review');
  await ingestUndrained(slug, [item(`st-iii-${sfx}`)]);
  const ctl = sqlFor(slug, { forUpdate: true });
  assert.match(ctl, /x\.slug = 'st-[0-9a-f]{8}c' for update;/);
  assert.doesNotMatch(ctl, /for no key update/);

  let pB; let d; let rB;
  try {
    await q(A, 'begin');
    await q(A, `select pg_advisory_xact_lock(${CLUSTER_LOCK_KEY})`);
    const bPid = await pidOf(B);
    await q(B, 'begin');
    pB = start(B, ctl);
    await waitsOn(bPid, 'advisory');
    d = await drainIn(A);
    if (d.timedOut) {                            // A still blocked behind B: cancel B so both sessions can be released
      await q(obs, 'select pg_cancel_backend($1)', [bPid]);
      await d.pending;
    }
  } finally {
    await q(A, 'rollback').catch(() => {});
    rB = pB ? await pB : undefined;
    await q(B, 'rollback').catch(() => {});
  }
  t.diagnostic(`control outcome: drain=${d?.err?.code ?? (d?.timedOut ? 'timeout' : 'ok')} takedown=${rB?.err?.code ?? 'ok'}`);
  const aDeadlock = d?.err?.code === '40P01';
  const bDeadlock = rB?.err?.code === '40P01';
  assert.ok(aDeadlock || bDeadlock || d?.timedOut,
    `the FOR UPDATE control must fail: drain=${d?.err?.code ?? (d?.timedOut ? 'timeout' : 'ok')} takedown=${rB?.err?.code ?? 'ok'}`);
  // nothing from the control was committed: the source stays enabled and its occurrence undrained
  assert.equal((await q(obs, 'select enabled from public.sources where id = $1', [sid])).rows[0].enabled, true);
  const after_ = await seRows(sid);
  assert.equal(after_[0].needs_cluster, true);
});
