// #192 Food & drink S2 (AC8): 20261209000100_food_drink_sources.sql re-applies as a no-op; disabled rows stay disabled.
// Run with `npm run db:test:reapply` against a freshly reset local stack. Every case runs in a transaction that is rolled back.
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
const read = (suffix) => { const f = readdirSync(dir).find((n) => n.endsWith(suffix)); return f ? readFileSync(join(dir, f), 'utf8') : ''; };
const SQL = read('_food_drink_sources.sql');
const SLUGS = [
  'rmu-trivia', 'rmu-karaoke', 'rmu-open-mic', 'tahoe-national-trivia', 'tahoe-tap-haus-bingo', 'tahoe-tap-haus-trivia',
  'tfw-paired-tastings', 'glasses-champagne-caviar', 'glasses-new-years',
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

before(async () => {
  assert.ok(SQL, 'missing *_food_drink_sources.sql');
  const c = mk();
  try { await c.connect(); await c.query('select 1'); } catch { throw new Error(`db_unreachable ${u.hostname}:${u.port}`); }
  await c.end();
});
after(() => {});

const rowSnap = `select slug, (to_jsonb(s) - 'next_due_at' - 'robots_checked_at')::text j from public.sources s where slug = any($1) order by slug`;

test('(a) applying the body twice leaves each slug unchanged', async () => {
  await inTx(async (c) => {
    await c.query(`update public.sources set next_due_at = now() + interval '1 day', robots_checked_at = now() where slug = 'rmu-trivia'`);
    const before = await c.query(rowSnap, [SLUGS]);
    await c.query(SQL);
    await c.query(SQL);
    const after = await c.query(rowSnap, [SLUGS]);
    assert.equal(before.rows.length, 9);
    assert.deepEqual(after.rows, before.rows);
    const n = await c.query(`select count(*)::int n from public.sources where slug = any($1)`, [SLUGS]);
    assert.equal(n.rows[0].n, 9);
  });
});

test('(b1) disabled rmu-trivia stays disabled after re-apply', async () => {
  await inTx(async (c) => {
    await c.query(SQL);
    await c.query(`update public.sources set enabled = false where slug = 'rmu-trivia'`);
    await c.query(SQL);
    const r = await c.query(`select enabled from public.sources where slug = 'rmu-trivia'`);
    assert.equal(r.rows[0].enabled, false);
  });
});

test('(b2) tampered homepage_url raises food_drink_sources_state', async () => {
  await inTx(async (c) => {
    await c.query(SQL);
    await c.query('savepoint sp');
    await c.query(`update public.sources set homepage_url = 'https://rmumtnculture.com/' where slug = 'rmu-trivia'`);
    await assert.rejects(() => c.query(SQL), (e) => /food_drink_sources_state/.test(String(e.message)) && /rmu-trivia/.test(String(e.detail ?? e.message)));
    await c.query('rollback to savepoint sp');
  });
});