// Spec_Food_Drink_S3 AC8 (#192): the regular-nights migration re-applies cleanly. Run with `npm run db:test:reapply` (node:test) against a
// freshly reset local stack. Every case runs in a transaction that is rolled back. Pattern: bars-aviation-reapply.dbtest.mjs.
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
const file = readdirSync(dir).find((n) => n.endsWith('_regular_nights.sql'));
const SQL = file ? readFileSync(join(dir, file), 'utf8') : '';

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
/** Function definitions, ACLs and the rows of the new table, as one comparable value. */
async function state(c) {
  const fns = await c.query(`select p.oid::regprocedure::text sig, md5(pg_get_functiondef(p.oid)) def, p.proacl::text acl from pg_proc p
    where (p.pronamespace = 'private'::regnamespace and (p.proname like 'regular_night%' or p.proname like 'rn\\_%')) or p.oid = 'public.list_regular_nights()'::regprocedure order by 1`);
  const tbl = await c.query(`select c.relacl::text acl, c.relrowsecurity, c.relforcerowsecurity from pg_class c where c.oid = 'private.regular_nights'::regclass`);
  const rows = await c.query(`select md5(coalesce(string_agg(t::text, '|' order by t::text), '-')) h from private.regular_nights t`);
  return JSON.stringify({ fns: fns.rows, tbl: tbl.rows, rows: rows.rows });
}

before(() => assert.ok(SQL, 'missing supabase/migrations/*_regular_nights.sql'));
after(() => {});

test('applying the migration a second time on a migrated stack is a no-op (functions, ACLs, rows byte-equal)', async () => {
  await inTx(async (c) => {
    await c.query(`insert into private.regular_nights (venue, town, area, weekdays, label, host_url, phrases, approved_by_owner, approval_ref, last_verified_at, next_check_on)
      values ('Reapply Venue', 'Truckee', 'truckee', '{tue}', 'Reapply Night', 'https://reapply.example.test/x', '{"reapply phrase"}', '2026-12-06', 'reapply test', '2026-12-07', '2027-01-06')`);
    const before = await state(c);
    await c.query(SQL);
    assert.equal(await state(c), before);
    await c.query(SQL);
    assert.equal(await state(c), before);
  });
});

test('after a re-apply anon and authenticated may still execute list_regular_nights and nothing else of the feature', async () => {
  await inTx(async (c) => {
    await c.query(SQL);
    const r = await c.query(`select has_function_privilege('anon','public.list_regular_nights()','execute') a, has_function_privilege('authenticated','public.list_regular_nights()','execute') b,
      has_function_privilege('service_role','public.list_regular_nights()','execute') s, has_table_privilege('anon','private.regular_nights','select') t`);
    assert.deepEqual(r.rows[0], { a: true, b: true, s: false, t: false });
  });
});
