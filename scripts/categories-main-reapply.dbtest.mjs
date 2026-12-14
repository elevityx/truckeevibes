// AC24 (#192, Spec_Food_Drink_S1): 20261207000400_categories_main.sql re-applies as a no-op on a migrated stack, and refuses a stack whose
// category sort is neither its pre-image nor its post-image (categories_main_sort_state).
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
const FILE = join(REPO_ROOT, 'supabase', 'migrations', '20261207000400_categories_main.sql');
// The cumulative EXECUTE block of 20261207000400 predates later migrations' grants (takedown T3, Food & drink S3), so replaying
// 000400 alone on a fully migrated stack would revoke them. Re-apply the newest migration's grant block after each replay,
// which is what a fresh install ends with (#212).
const MIG_DIR = join(REPO_ROOT, 'supabase', 'migrations');
const NEWEST_GRANTS = (() => {
  const marker = 'revoke all on all tables    in schema public, private from service_role;';
  const f = readdirSync(MIG_DIR).filter((n) => n.endsWith('.sql')).sort().reverse()
    .find((n) => readFileSync(join(MIG_DIR, n), 'utf8').includes(marker));
  if (!f) throw new Error('no migration with a cumulative grant block');
  const body = readFileSync(join(MIG_DIR, f), 'utf8');
  return body.slice(body.lastIndexOf(marker));
})();
const six = ['valid_reason_code', 'adult_signal', 'list_matches', 'main_list', 'nl_sel_fits', 'nl_select'];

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

const SNAP = {
  categories: `select coalesce(md5(string_agg(row_to_json(c)::text, '|' order by c.slug)), '-') h from public.categories c`,
  // Exclude committed synthetic fixtures left behind by concurrency harnesses (`dedupe-busy`, `newsletter-concurrency`)
  // that insert literal summaries bypassing template_summary(e).
  summaries: `select coalesce(md5(string_agg(e.id::text || ':' || coalesce(e.summary, '-'), '|' order by e.id)), '-') h from public.events e
      where e.slug not like 'busy-%' and e.slug not like 'nl-ev-%'`,
  functions: `select coalesce(md5(string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')|' || pg_get_function_result(p.oid) || '|' || md5(p.prosrc)
        || '|' || p.prosecdef || '|' || p.provolatile::text || '|' || coalesce(array_to_string(p.proconfig, ','), '-'), E'\n' order by p.proname, p.oid)), '-') h, count(*)::int n
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname = any($1)`,
  acls: `select coalesce(md5(string_agg(n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')|' || r.rolname || '|' || x.privilege_type, E'\n'
        order by n.nspname, p.proname, p.oid, r.rolname)), '-') h, count(*)::int n
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
           lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x join pg_roles r on r.oid = x.grantee
     where n.nspname in ('public', 'private') and x.privilege_type = 'EXECUTE' and r.rolname in ('anon', 'authenticated', 'service_role')`,
  // `sources` except next_due_at and the fetch-cache columns, which the migration sets again on every apply
  sources: `select coalesce(md5(string_agg((to_jsonb(s) - 'next_due_at' - 'etag' - 'last_modified' - 'content_hash')::text, '|' order by s.slug)), '-') h, count(*)::int n from public.sources s`,
};
async function snap(c) {
  const out = {};
  for (const [k, q] of Object.entries(SNAP)) out[k] = (await c.query(q, k === 'functions' ? [six] : [])).rows[0];
  return out;
}

before(async () => {
  const c = mk();
  try { await c.connect(); await c.query('select 1'); } catch { throw new Error(`db_unreachable ${u.hostname}:${u.port}`); }
  await c.end();
});
after(() => {});

test('the migration file exists and carries the self-check names', () => {
  const sql = readFileSync(FILE, 'utf8');
  assert.match(sql, /categories_main_sort_state/);
  assert.match(sql, /categories_main_state/);
});

test('(a) AC24: applying the whole migration a second time is a no-op (categories, summaries, 6 functions, EXECUTE ACLs, sources)', async () => {
  const sql = readFileSync(FILE, 'utf8');
  await inTx(async (c) => {
    // a stale-looking fetch cache on an enabled source: the re-apply must clear it again and touch nothing else
    await c.query(`update public.sources set etag = 'seed-etag', last_modified = 'Mon, 01 Jan 2029 00:00:00 GMT', content_hash = 'seed-hash' where enabled`);
    const before = await snap(c);
    assert.equal(before.functions.n, six.length, `the migration defines the 6 changed/new functions (found ${before.functions.n})`);
    await c.query(sql);
    await c.query(NEWEST_GRANTS);
    const after1 = await snap(c);
    assert.deepEqual(after1, before, 'categories, summaries, functions, ACLs and sources (minus cache columns) unchanged by the re-apply');
    const cache = await c.query(`select count(*)::int n from public.sources where enabled and terms_recheck_at > now() and (etag is not null or last_modified is not null or content_hash is not null)`);
    assert.equal(cache.rows[0].n, 0, 'the re-apply resets the fetch cache again');
    await c.query(sql);
    await c.query(NEWEST_GRANTS);
    assert.deepEqual(await snap(c), before, 'and a third apply is still a no-op');
  });
});

test('(b) AC24: a stack whose sort is neither image raises categories_main_sort_state', async () => {
  const sql = readFileSync(FILE, 'utf8');
  await inTx(async (c) => {
    await c.query(`update public.categories set sort = 99 where slug = 'kids'`);
    await assert.rejects(() => c.query(sql), /categories_main_sort_state/);
  });
});

test('(c) AC24: the pre-image sort (today) is accepted and moves to the main order', async () => {
  const sql = readFileSync(FILE, 'utf8');
  await inTx(async (c) => {
    const pre = { music: 1, 'food-drink': 2, outdoors: 3, family: 4, kids: 5, arts: 6, community: 7, markets: 8, sports: 9, nightlife: 10, learning: 11, holiday: 12, 'halloween-fall': 13, schools: 14, 'members-only': 15 };
    for (const [slug, s] of Object.entries(pre)) await c.query(`update public.categories set sort = $2 where slug = $1`, [slug, s]);
    await c.query(sql);
    const r = await c.query(`select string_agg(slug, ',' order by sort) v from public.categories`);
    assert.equal(r.rows[0].v, 'kids,music,arts,outdoors,food-drink,family,community,markets,sports,nightlife,learning,holiday,halloween-fall,schools,members-only');
  });
});
