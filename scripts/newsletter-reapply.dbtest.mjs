// Spec_Newsletter §9.4 / AC-X-01 (N1 + N2 + N3): newsletter migrations re-apply cleanly and preserve §9.4 fixture state
// (settings, subscriber, one ordinary issue, one rehearsal issue with a send row); catalog = columns+defaults, RLS flags, constraints, triggers, indexes, function
// signatures+bodies+config, EXECUTE ACLs and the newsletter cron jobs.
// Run with `npm run db:test:reapply` (node:test) against a freshly reset local stack. Every case runs in a transaction that is rolled back.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { REPO_ROOT } from './_testlib.mjs';
import { adminNlIdentityFromDdl } from './lib/admin-nl-ddl.mjs';
import { assertLocalStack, pgHost } from './lib/local-stack-guard.mjs';

const DB_URL = process.env.DB_URL ?? 'postgresql://postgres@127.0.0.1:55422/postgres';
assertLocalStack({ dbUrl: DB_URL });
const u = new URL(DB_URL);
const mk = () => new pg.Client({
  host: pgHost(u.hostname), port: Number(u.port), database: u.pathname.slice(1) || 'postgres',
  user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) || 'postgres', connectionTimeoutMillis: 5000,
});
const dir = join(REPO_ROOT, 'supabase', 'migrations');
export const NL_MIGRATIONS = [
  '20261202000100_newsletter.sql',
  '20261202000200_newsletter_issues.sql',
  '20261202000300_newsletter_send.sql',
  '20261207000400_categories_main.sql',
  '20261210000100_newsletter_public_picks.sql',
  '20261211000100_newsletter_view_free.sql',
  '20261211000300_newsletter_confirm_again.sql',
  '20261211000500_newsletter_admin.sql',
];
const ADMIN_NL = adminNlIdentityFromDdl(dir, NL_MIGRATIONS);
const nlFiles = NL_MIGRATIONS.slice();
const SQL = nlFiles.map((f) => readFileSync(join(dir, f), 'utf8')).join('\n\n');

const N2 = nlFiles.some((f) => f.includes('00200'));
const N3 = nlFiles.some((f) => f.includes('00300'));
const SEED_EMAIL = 'reapply-seed@example.test';
const REH_EMAIL = 'rehearse-owner@example.test';

const SVC_NL = [
  'svc_nl_budget_reserve', 'svc_nl_challenge_peek', 'svc_nl_confirm', 'svc_nl_delete', 'svc_nl_fresh_link',
  'svc_nl_get_prefs', 'svc_nl_mark', 'svc_nl_outbox_claim', 'svc_nl_outbox_fill', 'svc_nl_pause',
  'svc_nl_peek_unsub', 'svc_nl_prepare', 'svc_nl_provider_event', 'svc_nl_release', 'svc_nl_set_prefs',
  'svc_nl_subscribe', 'svc_nl_suppress', 'svc_nl_undo', 'svc_nl_unsubscribe', 'svc_nl_wake_due', 'svc_nl_worker_begin',
];
// N3 (§9.1): six more service_role RPCs (27 in all)
const SVC_NL_N3 = ['svc_nl_issue_claim', 'svc_nl_issue_due', 'svc_nl_issue_finalize', 'svc_nl_issue_skip', 'svc_nl_materialize', 'svc_nl_store_payload'];
const SVC_EXPECTED = [...SVC_NL, ...(N3 ? SVC_NL_N3 : [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

const NL_FN = `((n.nspname = 'private' and (p.proname like 'nl\\_%' escape '\\' or p.proname in ('run_newsletter_send', 'run_newsletter', 'set_nl_secret')))
        or (n.nspname = 'public' and (p.proname like 'svc\\_nl\\_%' escape '\\' or p.proname like 'public\\_nl\\_%' escape '\\' or p.proname like 'admin\\_nl\\_%' escape '\\')))`;
const CATALOG_SQL = `
  select coalesce(md5(string_agg(line, E'\\n' order by line)), '-') as snap, count(*)::int as n from (
    select 'col|' || c.table_name || '|' || c.column_name || '|' || c.data_type || '|' || c.is_nullable || '|' || coalesce(c.column_default, '-') as line
      from information_schema.columns c
     where c.table_schema = 'private' and c.table_name like 'nl\\_%' escape '\\'
    union all
    select 'tbl|' || c.relname || '|' || c.relrowsecurity || '|' || c.relforcerowsecurity
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'private' and c.relkind = 'r' and c.relname like 'nl\\_%' escape '\\'
    union all
    select 'con|' || t.relname || '|' || co.conname || '|' || pg_get_constraintdef(co.oid)
      from pg_constraint co join pg_class t on t.oid = co.conrelid join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'private' and t.relname like 'nl\\_%' escape '\\'
    union all
    select 'trg|' || t.relname || '|' || tg.tgname || '|' || pg_get_triggerdef(tg.oid)
      from pg_trigger tg join pg_class t on t.oid = tg.tgrelid join pg_namespace n on n.oid = t.relnamespace
     where not tg.tgisinternal and n.nspname = 'private' and t.relname like 'nl\\_%' escape '\\'
    union all
    select 'idx|' || indexname || '|' || indexdef from pg_indexes where schemaname = 'private' and tablename like 'nl\\_%' escape '\\'
    union all
    select 'fn|' || n.nspname || '|' || p.proname || '|' || pg_get_function_identity_arguments(p.oid) || '|' || md5(p.prosrc) || '|' || p.prosecdef
           || '|' || coalesce(array_to_string(p.proconfig, ','), '-')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where ${NL_FN}
    union all
    select 'acl|' || n.nspname || '.' || p.proname || '|' || r.rolname || '|' || x.privilege_type
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
           lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
      join pg_roles r on r.oid = x.grantee
     where x.privilege_type = 'EXECUTE' and ${NL_FN}
       and r.rolname in ('anon', 'authenticated', 'service_role', 'postgres')
    union all
    select 'cron|' || jobname || '|' || schedule || '|' || command from cron.job where jobname in ('tv-newsletter-send', 'tv-newsletter')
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

/** §9.4 fixture: non-default settings, one subscriber, and (N2) one ordinary issue with picks and owner state. */
async function seedReplayState(c, { n2 = true } = {}) {
  await c.query(`update private.nl_settings set limit_day = 500, enroll_open = true,
      rehearsal_hashes = array[extensions.digest($1::text, 'sha256')::bytea] where id = 1`, [REH_EMAIL]);
  await c.query(`insert into private.nl_subscribers (email, email_hash, status, source, token_version, wording_version)
    values ($1, extensions.digest($1::text, 'sha256'), 'active', 'sheet', 1, 'privacy-2026-12')
    on conflict (email_hash) do nothing`, [SEED_EMAIL]);
  await c.query(`insert into private.nl_prefs (subscriber_id, weekly, monthly)
    select s.id, true, true from private.nl_subscribers s where s.email = $1
    on conflict (subscriber_id) do nothing`, [SEED_EMAIL]);
  if (!n2) return;
  await c.query(`update private.nl_settings set weekly_send_time = '17:00' where id = 1`);
  await c.query(`insert into private.nl_issues (kind, code, rehearsal, period_start, period_end, draft_at, lock_at, send_at, cutoff_at,
      fb_lock_at, fb_send_at, fb_cutoff_at, status, revision, owner_ok_revision, intro)
    values ('weekly', 'W-2030-01-07', false, '2030-01-07', '2030-01-14', '2030-01-05 12:30Z', '2030-01-07 01:00Z', '2030-01-07 02:00Z',
      '2030-01-07 06:00Z', '2030-01-07 14:30Z', '2030-01-07 15:00Z', '2030-01-07 19:00Z', 'proposed', 3, 3, 'Seeded issue intro.')`);
  await c.query(`insert into private.nl_pick_journal (issue_id, revision, op, by, at)
    select id, 3, 'propose', 'sql', '2030-01-05 12:30Z' from private.nl_issues where code = 'W-2030-01-07'`);
  if (!N3) return;
  // N3: one rehearsal issue with one send row holding a stored payload
  await c.query(`insert into private.nl_issues (kind, code, rehearsal, period_start, period_end, draft_at, lock_at, send_at, cutoff_at,
      fb_lock_at, fb_send_at, fb_cutoff_at, status, revision, locked_at)
    values ('weekly', 'W-2030-01-07-R1', true, '2030-01-07', '2030-01-14', '2030-01-06 10:00Z', '2030-01-06 10:00Z', '2030-01-06 10:02Z',
      '2030-01-06 12:00Z', '2030-01-06 10:00Z', '2030-01-06 10:02Z', '2030-01-06 12:00Z', 'sending', 3, '2030-01-06 10:00Z')`);
  await c.query(`insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, payload_text, gate_ok_hash)
    select i.id, s.id, 1, 'queued', 1, '{"to":"x"}', extensions.digest(convert_to('{"to":"x"}', 'UTF8'), 'sha256')
      from private.nl_issues i, private.nl_subscribers s where i.code = 'W-2030-01-07-R1' and s.email = $1`, [SEED_EMAIL]);
  await c.query(`insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
    values (extensions.digest($1::text, 'sha256'), 'grant', 'privacy-2026-12', 'sheet', '2030-01-05 12:00Z')`, [SEED_EMAIL]);
  await c.query(`insert into private.nl_sent_snapshots (issue_id, view, materialized_at)
    select id, '{"picks":[]}'::jsonb, '2030-01-06 10:00Z' from private.nl_issues where code = 'W-2030-01-07-R1'`);
}

const ISSUE_ROWS = `(select coalesce(string_agg(row_to_json(i)::text, '|' order by i.code), '-') from private.nl_issues i)
      || '|' || (select coalesce(string_agg(row_to_json(j)::text, '|' order by j.id), '-') from private.nl_pick_journal j)`
  + (N3 ? ` || '|' || (select coalesce(string_agg(row_to_json(x)::text, '|' order by x.id), '-') from private.nl_sends x)
      || '|' || (select coalesce(string_agg(row_to_json(g)::text, '|' order by g.id), '-') from private.nl_consent_log g)
      || '|' || (select coalesce(string_agg(row_to_json(ss)::text, '|' order by ss.issue_id), '-') from private.nl_sent_snapshots ss)` : '');

async function settingsSnap(c) {
  const { rows } = await c.query(`select limit_day::int, enroll_open, cardinality(rehearsal_hashes)::int as rh
      from private.nl_settings where id = 1`);
  return rows[0];
}

async function dataMd5(c) {
  const { rows } = await c.query(`select coalesce(md5(
      (select row_to_json(s)::text from private.nl_settings s where id = 1) || '|' ||
      (select coalesce(string_agg(t::text, '|' order by t::text), '-') from private.nl_subscribers t) || '|' ||
      (select coalesce(string_agg(p::text, '|' order by p::text), '-') from private.nl_prefs p) ||
      ${N2 ? `'|' || ${ISSUE_ROWS}` : "''"}
    ), '-') as h`);
  return rows[0].h;
}

async function catalogSnap(c) {
  const { rows } = await c.query(CATALOG_SQL);
  return rows[0];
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
  assert.deepEqual(anonNl.rows[0].v, ['public_nl_enroll_open', 'public_nl_latest_picks', 'public_nl_next_sends']);

  const svc = await c.query(`select coalesce(json_agg(p.proname order by p.proname collate "C"), '[]'::json) v
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'svc\\_nl\\_%' escape '\\'
       and has_function_privilege('service_role', p.oid, 'EXECUTE')`);
  assert.deepEqual(svc.rows[0].v, SVC_EXPECTED);
  assert.equal(svc.rows[0].v.length, N3 ? 27 : 21);

  const anonSvc = await c.query(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'svc\\_nl\\_%' escape '\\'
       and has_function_privilege('anon', p.oid, 'EXECUTE')`);
  assert.equal(anonSvc.rows[0].n, 0);

  const admin = await c.query(`select coalesce(json_agg((p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')') order by 1), '[]'::json) v
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'admin\\_nl\\_%' escape '\\'
       and has_function_privilege('authenticated', p.oid, 'EXECUTE')`);
  assert.deepEqual(admin.rows[0].v, ADMIN_NL);
  assert.ok(ADMIN_NL.includes('admin_nl_stats()'));
  const anonAdmin = await c.query(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'admin\\_nl\\_%' escape '\\'
       and has_function_privilege('anon', p.oid, 'EXECUTE')`);
  assert.equal(anonAdmin.rows[0].n, 0);

  if (requireSeed) {
    const subN = await c.query(`select count(*)::int n from private.nl_subscribers where email = $1`, [SEED_EMAIL]);
    assert.equal(subN.rows[0].n, 1);
  }
}

/** Simulate upgrade from b3c1328: drop every N1 and N2 object (tables, functions, cron jobs), so both files apply from scratch. */
async function dropNewsletter(c) {
  await c.query(`select cron.unschedule(jobid) from cron.job where jobname in ('tv-newsletter-send', 'tv-newsletter')`);
  await c.query(`do $$
    declare r record;
    begin
      for r in select c.oid::regclass as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = 'private' and c.relkind = 'r' and c.relname like 'nl\\_%' escape '\\' loop
        execute 'drop table if exists ' || r.t || ' cascade';
      end loop;
      for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where ${NL_FN} loop
        execute 'drop function if exists ' || r.f || ' cascade';
      end loop;
    end $$`);
}

describe('local replay', () => {
before(async () => {
  assert.ok(nlFiles.length >= 1, 'no migration named 20261202000100_newsletter.sql');
  const c = mk();
  try { await c.connect(); await c.query('select 1'); } catch { throw new Error(`db_unreachable ${u.hostname}:${u.port}`); }
  await c.end();
});
after(() => {});

test('(a) AC-X-01: apply twice after the §9.4 seed; catalog identical before and after each replay; seeded state preserved', async () => {
  await inTx(async (c) => {
    await seedReplayState(c, { n2: N2 });
    const cronBefore = await cronSnapExceptNewsletter(c);
    const catalog0 = await catalogSnap(c);
    const snap0 = await dataMd5(c);
    const s0 = await settingsSnap(c);
    assert.ok(catalog0.n > 200, `catalog snapshot too small (${catalog0.n} lines)`);
    await c.query(SQL);
    const catalog1 = await catalogSnap(c);
    assert.deepEqual(catalog1, catalog0, 'catalog identical after the first replay');
    assert.deepEqual(await settingsSnap(c), s0);
    assert.equal(await dataMd5(c), snap0, 'settings, subscriber, prefs, issue and journal rows unchanged by the first replay');
    await c.query(SQL);
    assert.deepEqual(await catalogSnap(c), catalog0, 'catalog identical after the second replay');
    assert.equal(await dataMd5(c), snap0, 'state unchanged by the second replay');
    assert.equal(s0.limit_day, 500);
    if (N2) {
      const i = await c.query(`select status, revision, owner_ok_revision, intro from private.nl_issues where code = 'W-2030-01-07'`);
      assert.deepEqual(i.rows[0], { status: 'proposed', revision: 3, owner_ok_revision: 3, intro: 'Seeded issue intro.' });
      const w = await c.query(`select weekly_send_time::text from private.nl_settings where id = 1`);
      assert.equal(w.rows[0].weekly_send_time, '17:00:00', 'N2 schedule setting preserved');
    }
    if (N3) {
      const r = await c.query(`select x.state, x.payload_text from private.nl_sends x join private.nl_issues i on i.id = x.issue_id
          where i.code = 'W-2030-01-07-R1'`);
      assert.deepEqual(r.rows, [{ state: 'queued', payload_text: '{"to":"x"}' }], 'N3 rehearsal send row preserved');
    }
    assert.deepEqual(await cronSnapExceptNewsletter(c), cronBefore, 'pre-existing cron jobs unchanged');
    await assertGrantsAndCron(c, { n2: N2 });
  });
});

test('(b) a changed settings limit_day is rejected with newsletter_state when the self-check is present', async () => {
  await inTx(async (c) => {
    await seedReplayState(c, { n2: N2 });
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

test('(c) AC-X-01 upgrade from b3c1328: no newsletter objects, apply twice; catalog equals the clean install', async () => {
  await inTx(async (c) => {
    const clean = await catalogSnap(c);
    const cronBefore = await cronSnapExceptNewsletter(c);
    await dropNewsletter(c);
    const gone = await c.query(`select count(*)::int n from pg_class cl join pg_namespace n on n.oid = cl.relnamespace
        where n.nspname = 'private' and cl.relname like 'nl\\_%' escape '\\' and cl.relkind = 'r'`);
    assert.equal(gone.rows[0].n, 0, 'upgrade base has no newsletter tables');
    await c.query(SQL);
    assert.deepEqual(await catalogSnap(c), clean, 'upgrade catalog equals the clean install');
    await c.query(SQL);
    assert.deepEqual(await catalogSnap(c), clean, 'upgrade catalog stable on re-apply');
    assert.deepEqual(await cronSnapExceptNewsletter(c), cronBefore, 'pre-existing cron jobs unchanged');
    await assertGrantsAndCron(c, { requireSeed: false, n2: N2 });
  });
});

test('(d) #192 AC24: replaying the newsletter migrations through 20261207000400 keeps nl_select/nl_sel_fits main-aware and nl_candidates at 12 columns', async () => {
  assert.ok(nlFiles.includes('20261207000400_categories_main.sql'), '20261207000400_categories_main.sql is in the replay list');
  await inTx(async (c) => {
    await c.query(SQL);
    const r = await c.query(`select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'private' and p.proname in ('nl_select', 'nl_sel_fits')`);
    const src = Object.fromEntries(r.rows.map((x) => [x.proname, x.prosrc]));
    assert.match(src.nl_select, /private\.main_list\(/, 'nl_select computes main through private.main_list');
    assert.match(src.nl_sel_fits, /\.main\b/, 'nl_sel_fits caps by main');
    const sig = await c.query(`select pg_get_function_result('private.nl_candidates(uuid)'::regprocedure) v`);
    assert.doesNotMatch(sig.rows[0].v, /\bage\b/, 'nl_candidates keeps its 12 columns (no age)');
    assert.equal(sig.rows[0].v.split(',').length, 12);
  });
});

test('AC-NA-09 authenticated admin_nl_* grants', async () => {
  await inTx(async (c) => {
    const auth = await c.query(`select coalesce(json_agg((p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')') order by 1), '[]'::json) v
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname like 'admin\\_nl\\_%' escape '\\'
         and has_function_privilege('authenticated', p.oid, 'EXECUTE')`);
    assert.deepEqual(auth.rows[0].v, ADMIN_NL);
    const anon = await c.query(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname like 'admin\\_nl\\_%' escape '\\'
         and has_function_privilege('anon', p.oid, 'EXECUTE')`);
    assert.equal(anon.rows[0].n, 0);
  });
});

test('AC-NA-09 seed preserves a consent row and a sent snapshot', async () => {
  await inTx(async (c) => {
    await seedReplayState(c, { n2: N2 });
    const consent = await c.query(`select count(*)::int n from private.nl_consent_log where email_hash = extensions.digest($1, 'sha256')`, [SEED_EMAIL]);
    assert.equal(consent.rows[0].n, 1, 'missing seeded consent row');
    const snap = await c.query(`select count(*)::int n from private.nl_sent_snapshots where issue_id in (select id from private.nl_issues where code = 'W-2030-01-07-R1')`);
    assert.equal(snap.rows[0].n, 1, 'missing seeded sent snapshot');
  });
});
});

const ADMIN_NAMES = ['admin_nl_health', 'admin_nl_issue', 'admin_nl_issues', 'admin_nl_overview', 'admin_nl_remove', 'admin_nl_stats', 'admin_nl_subscribers'];

function maskSql(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    if (sql.startsWith('--', i)) {
      const nl = sql.indexOf('\n', i);
      i = nl < 0 ? sql.length : nl + 1;
      out += '\n';
      continue;
    }
    if (sql[i] === "'") {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") { i += 2; continue; }
        if (sql[i] === "'") { i += 1; break; }
        i += 1;
      }
      out += "''";
      continue;
    }
    if (sql[i] === '$') {
      const tag = sql.slice(i).match(/^\$[A-Za-z0-9_]*\$/);
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        i = end < 0 ? sql.length : end + tag[0].length;
        out += ' ';
        continue;
      }
    }
    out += sql[i];
    i += 1;
  }
  return out;
}

export function finalAdminTabState(texts) {
  const live = new Set();
  const re = /\b(create\s+or\s+replace\s+function|drop\s+function(?:\s+if\s+exists)?)\s+public\.(admin_nl_[a-z_]+)/gi;
  for (const sql of texts) {
    const masked = maskSql(sql);
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(masked))) {
      const name = m[2];
      if (!ADMIN_NAMES.includes(name)) continue;
      if (m[1].toLowerCase().startsWith('drop')) live.delete(name);
      else live.add(name);
    }
  }
  return [...live].sort();
}

function newsletterTouchingFiles() {
  const hit = /\b(?:create\s+(?:or\s+replace\s+)?function|drop\s+function(?:\s+if\s+exists)?)\s+(?:public|private)\.(?:nl_[a-z0-9_]+|run_newsletter(?:_send)?|set_nl_secret|svc_nl_[a-z0-9_]+|public_nl_[a-z0-9_]+|admin_nl_[a-z0-9_]+)/i;
  return readdirSync(dir).filter((f) => f.endsWith('.sql') && hit.test(maskSql(readFileSync(join(dir, f), 'utf8')))).sort();
}

test('(e) AC-NA-09 inventory includes 20261211000500_newsletter_admin.sql', () => {
  const found = newsletterTouchingFiles();
  assert.deepEqual([...NL_MIGRATIONS].sort(), found, 'missing migration 20261211000500_newsletter_admin.sql from the replay list');
  for (const f of NL_MIGRATIONS) assert.equal(existsSync(join(dir, f)), true, f);
  const created = ADMIN_NAMES.filter((n) => n !== 'admin_nl_stats').map((n) => `create or replace function public.${n}() returns void language sql as $fn$ select 1 $fn$;`).join('\n');
  const dropped = ADMIN_NAMES.filter((n) => n !== 'admin_nl_stats').map((n) => `drop function if exists public.${n}();`).join('\n');
  assert.deepEqual(finalAdminTabState([created, dropped]), []);
  assert.notDeepEqual(finalAdminTabState([created]), finalAdminTabState([created, dropped]), 'a missing retirement entry leaves the function active');
  assert.deepEqual(finalAdminTabState(NL_MIGRATIONS.map((f) => readFileSync(join(dir, f), 'utf8'))), [...ADMIN_NAMES].sort());
});
