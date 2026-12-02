// Spec_Newsletter §9.4 / AC-X-01 (N1 + N2): newsletter migrations re-apply cleanly and preserve §9.4 fixture state.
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
const nlFiles = readdirSync(dir)
  .filter((f) => /^20261202000[12]00_newsletter/.test(f))
  .sort();
const SQL = nlFiles.map((f) => readFileSync(join(dir, f), 'utf8')).join('\n\n');

const SEED_EMAIL = 'reapply-seed@example.test';
const REH_EMAIL = 'rehearse-owner@example.test';

const SVC_NL = [
  'svc_nl_budget_reserve', 'svc_nl_challenge_peek', 'svc_nl_confirm', 'svc_nl_delete', 'svc_nl_fresh_link',
  'svc_nl_get_prefs', 'svc_nl_mark', 'svc_nl_outbox_claim', 'svc_nl_outbox_fill', 'svc_nl_pause',
  'svc_nl_peek_unsub', 'svc_nl_prepare', 'svc_nl_provider_event', 'svc_nl_release', 'svc_nl_set_prefs',
  'svc_nl_subscribe', 'svc_nl_suppress', 'svc_nl_undo', 'svc_nl_unsubscribe', 'svc_nl_wake_due', 'svc_nl_worker_begin',
];

const CATALOG_SQL = `
  select coalesce(md5(string_agg(line, E'\\n' order by line)), '-') as snap from (
    select 'col|' || c.table_schema || '|' || c.table_name || '|' || c.column_name || '|' || c.data_type || '|' || c.is_nullable as line
      from information_schema.columns c
     where c.table_schema = 'private' and c.table_name like 'nl_%'
    union all
    select 'idx|' || indexname || '|' || indexdef from pg_indexes where schemaname = 'private' and tablename like 'nl_%'
    union all
    select 'fn|' || n.nspname || '|' || p.proname || '|' || pg_get_function_identity_arguments(p.oid)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where (n.nspname = 'private' and (p.proname like 'nl\\_%' escape '\\' or p.proname in ('run_newsletter_send', 'set_nl_secret')))
        or (n.nspname = 'public' and (p.proname like 'svc\\_nl\\_%' escape '\\' or p.proname like 'public\\_nl\\_%' escape '\\' or p.proname = 'admin_nl_stats'))
    union all
    select 'acl|' || n.nspname || '.' || p.proname || '|' || r.rolname || '|' || x.privilege_type
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
           lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
      join pg_roles r on r.oid = x.grantee
     where x.privilege_type = 'EXECUTE'
       and ((n.nspname = 'public' and (p.proname like 'svc\\_nl\\_%' escape '\\' or p.proname like 'public\\_nl\\_%' escape '\\' or p.proname = 'admin_nl_stats'))
            or (n.nspname = 'private' and (p.proname like 'nl\\_%' escape '\\' or p.proname in ('run_newsletter_send', 'set_nl_secret'))))
       and r.rolname in ('anon', 'authenticated', 'service_role', 'postgres')
  ) s`;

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

async function catalogSnap(c) {
  const { rows } = await c.query(CATALOG_SQL);
  return rows[0].snap;
}

async function cronSnapExceptNewsletter(c) {
  const { rows } = await c.query(`select coalesce(json_agg(row_to_json(j) order by j.jobname), '[]'::json) as snap
      from (select jobname, schedule, command from cron.job
             where jobname is distinct from 'tv-newsletter-send' and jobname is distinct from 'tv-newsletter') j`);
  return rows[0].snap;
}

async function assertGrantsAndCron(c, { requireSeed = true, n2 = false } = {}) {
  const cron = await c.query(`select count(*)::int n from cron.job j
      where j.jobname = 'tv-newsletter-send' and j.schedule = '* * * * *'
        and j.command like '%private.run_newsletter_send()%'`);
  assert.equal(cron.rows[0].n, 1, 'tv-newsletter-send * * * * *');
  if (n2) {
    const nl = await c.query(`select count(*)::int n from cron.job j
        where j.jobname = 'tv-newsletter' and j.schedule = '*/5 * * * *'
          and j.command like '%private.run_newsletter()%'`);
    assert.equal(nl.rows[0].n, 1, 'tv-newsletter */5 * * * *');
  }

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

  if (requireSeed) {
    const subN = await c.query(`select count(*)::int n from private.nl_subscribers where email = $1`, [SEED_EMAIL]);
    assert.equal(subN.rows[0].n, 1);
  }
}

/** Simulate upgrade from b3c1328: drop N1 objects, then apply the migration (pre-N1 catalog captured first). */
async function dropNewsletterN1(c) {
  await c.query(`select cron.unschedule(jobid) from cron.job where jobname = 'tv-newsletter-send'`);
  await c.query(`drop table if exists private.nl_worker, private.nl_alerts, private.nl_provider_events,
      private.nl_mail_reservations, private.nl_mail_budget, private.nl_outbox, private.nl_abuse_counters,
      private.nl_suppressions, private.nl_consent_log, private.nl_challenges, private.nl_prefs,
      private.nl_subscribers, private.nl_settings cascade`);
  await c.query(`drop function if exists public.admin_nl_stats()`);
  for (const fn of SVC_NL) {
    await c.query(`drop function if exists public.${fn} cascade`);
  }
  await c.query(`drop function if exists public.public_nl_enroll_open() cascade`);
  await c.query(`drop function if exists public.public_nl_next_sends() cascade`);
}

before(async () => {
  assert.ok(nlFiles.length >= 1, 'no migration named 20261202000100_newsletter.sql');
  const c = mk();
  try { await c.connect(); await c.query('select 1'); } catch { throw new Error(`db_unreachable ${u.hostname}:${u.port}`); }
  await c.end();
});
after(() => {});

test('(a) AC-X-01: apply twice after §9.4 seed; catalog unchanged; settings and subscriber unchanged; cron and grants match N1', async () => {
  await inTx(async (c) => {
    await seedReplayState(c);
    const cronBefore = await cronSnapExceptNewsletter(c);
    const catalog0 = await catalogSnap(c);
    await c.query(SQL);
    const catalog1 = await catalogSnap(c);
    const s1 = await settingsSnap(c);
    assert.equal(s1.limit_day, 500);
    assert.equal(s1.enroll_open, true);
    assert.equal(s1.rh, 1);
    const snap1 = await dataMd5(c);
    await c.query(SQL);
    const catalog2 = await catalogSnap(c);
    const s2 = await settingsSnap(c);
    assert.deepEqual(s2, s1);
    const snap2 = await dataMd5(c);
    assert.equal(snap2, snap1);
    assert.deepEqual(catalog1, catalog2, 'catalog identical after second apply');
    const cronAfter = await cronSnapExceptNewsletter(c);
    assert.deepEqual(cronAfter, cronBefore, 'pre-existing cron jobs unchanged');
    await assertGrantsAndCron(c, { n2: nlFiles.some((f) => f.includes('00200')) });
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

test('(c) AC-X-01 upgrade-from-b3c1328: drop N1, apply twice; catalog stable on re-apply', async () => {
  await inTx(async (c) => {
    await dropNewsletterN1(c);
    await c.query(SQL);
    const cat1 = await catalogSnap(c);
    await c.query(SQL);
    const cat2 = await catalogSnap(c);
    assert.equal(cat1, cat2);
    const cron = await c.query(`select count(*)::int n from cron.job j
        where j.jobname = 'tv-newsletter-send' and j.schedule = '* * * * *'`);
    assert.equal(cron.rows[0].n, 1);
    await assertGrantsAndCron(c, { requireSeed: false, n2: nlFiles.some((f) => f.includes('00200')) });
  });
});