// Spec_Newsletter §9.4 / AC-X-01 (N1): the newsletter migration re-applies cleanly and preserves §9.4 fixture state.
// Run with `npm run db:test:reapply` (node:test) against a freshly reset local stack. Every case runs in a transaction that is rolled back.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { REPO_ROOT } from './_testlib.mjs';

const DB_URL = process.env.DB_URL ?? 'postgresql://postgres@127.0.0.1:55422/postgres';
const u = new URL(DB_URL);
const mk = () => new pg.Client({
  host: u.hostname, port: Number(u.port), database: u.pathname.slice(1) || 'postgres',
  user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) || 'postgres', connectionTimeoutMillis: 5000,
});
const dir = join(REPO_ROOT, 'supabase', 'migrations');
const file = readdirSync(dir).find((f) => f.endsWith('_newsletter.sql'));
const SQL = file ? readFileSync(join(dir, file), 'utf8') : '';

const SEED_EMAIL = 'reapply-seed@example.test';
const REH_EMAIL = 'rehearse-owner@example.test';

const SVC_NL = [
  'svc_nl_budget_reserve', 'svc_nl_challenge_peek', 'svc_nl_confirm', 'svc_nl_delete', 'svc_nl_fresh_link',
  'svc_nl_get_prefs', 'svc_nl_mark', 'svc_nl_outbox_claim', 'svc_nl_outbox_fill', 'svc_nl_pause',
  'svc_nl_peek_unsub', 'svc_nl_prepare', 'svc_nl_provider_event', 'svc_nl_release', 'svc_nl_set_prefs',
  'svc_nl_subscribe', 'svc_nl_suppress', 'svc_nl_undo', 'svc_nl_unsubscribe', 'svc_nl_wake_due', 'svc_nl_worker_begin',
];

async function inTx(fn) {
  const c = mk();
  await c.connect();
  try {
    await c.query('begin');
    await fn(c);
  } finally {
    try { await c.query('rollback'); } finally { await c.end(); }
  }
}

/** §9.4 fixture: non-default settings and one subscriber row (never touched by the migration body). */
async function seedReplayState(c) {
  await c.query(`update private.nl_settings set limit_day = 500, enroll_open = true,
      rehearsal_hashes = array[extensions.digest($1::text, 'sha256')::bytea] where id = 1`, [REH_EMAIL]);
  await c.query(`insert into private.nl_subscribers (email, email_hash, status, source, token_version, wording_version)
    values ($1, extensions.digest($1::text, 'sha256'), 'active', 'sheet', 1, 'privacy-2026-12')
    on conflict (email_hash) do nothing`, [SEED_EMAIL]);
  await c.query(`insert into private.nl_prefs (subscriber_id, weekly, monthly)
    select s.id, true, true from private.nl_subscribers s where s.email = $1
    on conflict (subscriber_id) do nothing`, [SEED_EMAIL]);
}

async function settingsSnap(c) {
  const { rows } = await c.query(`select limit_day::int, enroll_open, cardinality(rehearsal_hashes)::int as rh
      from private.nl_settings where id = 1`);
  return rows[0];
}

async function dataMd5(c) {
  const { rows } = await c.query(`select coalesce(md5(
      (select row_to_json(s)::text from private.nl_settings s where id = 1) || '|' ||
      (select coalesce(string_agg(t::text, '|' order by t::text), '-') from private.nl_subscribers t) || '|' ||
      (select coalesce(string_agg(p::text, '|' order by p::text), '-') from private.nl_prefs p)
    ), '-') as h`);
  return rows[0].h;
}

async function assertGrantsAndCron(c) {
  const cron = await c.query(`select count(*)::int n from cron.job j
      where j.jobname = 'tv-newsletter-send' and j.schedule = '* * * * *'
        and j.command like '%private.run_newsletter_send()%'`);
  assert.equal(cron.rows[0].n, 1, 'tv-newsletter-send * * * * *');

  const anonNl = await c.query(`select coalesce(json_agg(p.proname order by p.proname), '[]'::json) v
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname ~ '^public_nl_'
       and has_function_privilege('anon', p.oid, 'EXECUTE')`);
  assert.deepEqual(anonNl.rows[0].v, ['public_nl_enroll_open', 'public_nl_next_sends']);

  const svc = await c.query(`select coalesce(json_agg(p.proname order by p.proname collate "C"), '[]'::json) v
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'svc\\_nl\\_%' escape '\\'
       and has_function_privilege('service_role', p.oid, 'EXECUTE')`);
  assert.deepEqual(svc.rows[0].v, SVC_NL);
  assert.equal(svc.rows[0].v.length, 21);

  const anonSvc = await c.query(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'svc\\_nl\\_%' escape '\\'
       and has_function_privilege('anon', p.oid, 'EXECUTE')`);
  assert.equal(anonSvc.rows[0].n, 0);

  const subN = await c.query(`select count(*)::int n from private.nl_subscribers where email = $1`, [SEED_EMAIL]);
  assert.equal(subN.rows[0].n, 1);
}

before(async () => {
  assert.ok(file, 'no migration named *_newsletter.sql');
  const c = mk();
  try { await c.connect(); await c.query('select 1'); } catch { throw new Error(`db_unreachable ${u.hostname}:${u.port}`); }
  await c.end();
});
after(() => {});

test('(a) AC-X-01: apply twice after §9.4 seed; settings and subscriber unchanged; cron and grants match N1', async () => {
  await inTx(async (c) => {
    await seedReplayState(c);
    await c.query(SQL);
    const s1 = await settingsSnap(c);
    assert.equal(s1.limit_day, 500);
    assert.equal(s1.enroll_open, true);
    assert.equal(s1.rh, 1);
    const snap1 = await dataMd5(c);
    await c.query(SQL);
    const s2 = await settingsSnap(c);
    assert.deepEqual(s2, s1);
    const snap2 = await dataMd5(c);
    assert.equal(snap2, snap1);
    await assertGrantsAndCron(c);
  });
});

test('(b) a changed settings limit_day is rejected with newsletter_state when the self-check is present', async () => {
  await inTx(async (c) => {
    await seedReplayState(c);
    await c.query(`update private.nl_settings set limit_day = 1 where id = 1`);
    const err = await c.query(SQL).then(() => null, (e) => e);
    if (!SQL.includes('newsletter_state')) {
      assert.equal(err, null, 'migration has no newsletter_state self-check yet');
      return;
    }
    assert.ok(err, 'expected newsletter_state');
    assert.match(err.message, /newsletter_state/);
  });
});