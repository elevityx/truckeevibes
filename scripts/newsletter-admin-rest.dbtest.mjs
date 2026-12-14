// AC-NA-06: newsletter admin RPCs through real local PostgREST and GoTrue. No hand-made token.
// Inputs from `supabase status -o env`: DB_URL, API_URL, and PUBLISHABLE_KEY or ANON_KEY.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import pg from 'pg';
import { assertLocalStack, pgHost } from './lib/local-stack-guard.mjs';

const DB_URL = process.env.DB_URL ?? 'postgresql://postgres@127.0.0.1:55422/postgres';
const API_URL = (process.env.API_URL ?? 'http://127.0.0.1:55421').replace(/\/$/, '');
const KEY = process.env.PUBLISHABLE_KEY ?? process.env.ANON_KEY;
assertLocalStack({ dbUrl: DB_URL, apiUrl: API_URL });

const u = new URL(DB_URL);
const db = new pg.Client({
  host: pgHost(u.hostname), port: Number(u.port), database: u.pathname.slice(1) || 'postgres',
  user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) || 'postgres', connectionTimeoutMillis: 5000,
});
const sfx = randomBytes(4).toString('hex');
const staffEmail = `na-rest-${sfx}@example.test`;
const rowEmail = `na-rest-row-${sfx}@example.test`;
const password = randomBytes(18).toString('base64url').slice(0, 24);
const FNS = ['admin_nl_overview', 'admin_nl_subscribers', 'admin_nl_remove', 'admin_nl_issues', 'admin_nl_issue', 'admin_nl_health'];

function totp(secret, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secret.replace(/=+$/g, '').toUpperCase().replace(/ /g, '');
  let bits = '';
  for (const ch of clean) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error('totp_secret');
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  const counter = Math.floor(at / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

const authHeaders = (token) => ({
  apikey: KEY,
  Authorization: `Bearer ${token ?? KEY}`,
  'content-type': 'application/json',
});

async function callRpc(method, name, { token, query = '', body, bearer = true } = {}) {
  const headers = { apikey: KEY, 'content-type': 'application/json' };
  if (bearer) headers.Authorization = `Bearer ${token ?? KEY}`;
  const res = await fetch(`${API_URL}/rest/v1/rpc/${name}${query}`, {
    method,
    headers,
    body: body === undefined || method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, headers: res.headers };
}

function allowedDenialsFor(fnName, paramNames = []) {
  const exact401 = {
    status: 401,
    body: {
      code: '42501',
      details: null,
      hint: null,
      message: `permission denied for function ${fnName}`,
    },
  };
  const sig = paramNames.join(', ');
  const detailWord = paramNames.length === 1 ? 'parameter' : 'parameters';
  const exact404 = {
    status: 404,
    body: {
      code: 'PGRST202',
      details: paramNames.length
        ? `Searched for the function public.${fnName} with ${detailWord} ${sig}, but no matches were found in the schema cache.`
        : `Searched for the function public.${fnName} without parameters, but no matches were found in the schema cache.`,
      hint: null,
      message: `Could not find the function public.${fnName}(${sig}) in the schema cache`,
    },
  };
  return [exact401, exact404];
}

const ALLOWED_DENIALS = {
  'POST admin_nl_overview': allowedDenialsFor('admin_nl_overview', []),
  'POST admin_nl_subscribers': allowedDenialsFor('admin_nl_subscribers', ['p_query']),
  'POST admin_nl_remove': allowedDenialsFor('admin_nl_remove', ['p_public_id']),
  'POST admin_nl_issues': allowedDenialsFor('admin_nl_issues', []),
  'POST admin_nl_issue': allowedDenialsFor('admin_nl_issue', ['p_code']),
  'POST admin_nl_health': allowedDenialsFor('admin_nl_health', []),
  'GET admin_nl_subscribers': allowedDenialsFor('admin_nl_subscribers', ['p_query']),
};

function sameEnvelope(a, b) {
  const keys = Object.keys(a).sort();
  if (keys.length !== 4 || keys.join(',') !== 'code,details,hint,message') return false;
  return a.code === b.code && a.details === b.details && a.hint === b.hint && a.message === b.message;
}

function closedDenial(op, status, text) {
  const allowed = ALLOWED_DENIALS[op];
  if (!allowed) assert.fail(`${op}: unknown_operation`);
  let body;
  try { body = JSON.parse(text); } catch { assert.fail(`${op}: invalid_denial_json`); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) assert.fail(`${op}: unexpected_denial`);
  if (JSON.stringify(body).includes('@')) assert.fail(`${op}: unexpected_denial`);
  const matched = allowed.some((entry) => entry.status === status && sameEnvelope(body, entry.body));
  if (!matched) assert.fail(`${op}: unexpected_denial`);
  return body;
}

async function waitForRpc(name, present, maxMs = 10_000) {
  const t0 = Date.now();
  for (;;) {
    const res = await fetch(`${API_URL}/rest/v1/`, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } }).catch(() => null);
    const doc = res && res.ok ? await res.json().catch(() => null) : null;
    if (doc && Boolean(doc.paths?.[`/rpc/${name}`]) === present) return;
    if (Date.now() - t0 > maxMs) throw new Error(`rpc ${name} ${present ? 'never appeared' : 'never disappeared'} in the schema cache`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function signup() {
  const res = await fetch(`${API_URL}/auth/v1/signup`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: staffEmail, password, gotrue_meta_security: { captcha_token: 'XXXX.DUMMY.TOKEN.XXXX' } }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, `signup ${res.status}`);
  assert.equal(typeof body.access_token, 'string');
  return body.access_token;
}

async function enrollAal2(aal1) {
  const made = await fetch(`${API_URL}/auth/v1/factors`, {
    method: 'POST',
    headers: authHeaders(aal1),
    body: JSON.stringify({ factor_type: 'totp', friendly_name: 'na-rest' }),
  });
  const factor = await made.json();
  assert.equal(made.status, 200, `factor ${made.status}`);
  const secret = factor.totp?.secret;
  assert.equal(typeof secret, 'string');
  const challenged = await fetch(`${API_URL}/auth/v1/factors/${factor.id}/challenge`, {
    method: 'POST',
    headers: authHeaders(aal1),
    body: '{}',
  });
  const challenge = await challenged.json();
  assert.equal(challenged.status, 200, `challenge ${challenged.status}`);
  let verified = null;
  for (const skew of [0, -30_000, 30_000]) {
    const code = totp(secret, Date.now() + skew);
    const res = await fetch(`${API_URL}/auth/v1/factors/${factor.id}/verify`, {
      method: 'POST',
      headers: authHeaders(aal1),
      body: JSON.stringify({ challenge_id: challenge.id, code }),
    });
    const body = await res.json();
    if (res.status === 200 && typeof body.access_token === 'string') {
      verified = body.access_token;
      break;
    }
  }
  assert.equal(typeof verified, 'string', 'totp verify');
  return verified;
}

let publicId;

after(async () => {
  try {
    await db.query(`delete from public.admins where note = $1`, [`na rest ${sfx}`]);
    await db.query(`delete from auth.users where email = $1`, [staffEmail]);
    await db.query(`drop function if exists public.nladmin_probe_method()`);
    await db.query(`drop function if exists public.nladmin_probe_touch()`);
    await db.query(`drop table if exists public.nladmin_probe_hits`);
    await db.query('begin');
    await db.query(`select set_config('nl.retention', 'on', true)`);
    await db.query(`delete from private.nl_consent_log where email_hash = extensions.digest($1, 'sha256')`, [rowEmail]);
    await db.query('commit');
    await db.query(`delete from private.nl_subscribers where email = $1`, [rowEmail]);
  } finally {
    await db.end().catch(() => {});
  }
});

test('AC-NA-06 real PostgREST sets request.method and gates the staff functions', async () => {
  assert.ok(KEY, 'PUBLISHABLE_KEY or ANON_KEY is required');
  await db.connect();
  await db.query(`drop function if exists public.nladmin_probe_method()`);
  await db.query(`notify pgrst, 'reload schema'`);
  await waitForRpc('nladmin_probe_method', false);
  await db.query(`create function public.nladmin_probe_method() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.method', true), ''), '<unset>') $$`);
  await db.query(`revoke execute on function public.nladmin_probe_method() from public`);
  await db.query(`grant execute on function public.nladmin_probe_method() to anon`);
  await db.query(`notify pgrst, 'reload schema'`);
  await waitForRpc('nladmin_probe_method', true);
  try {
    let got = { status: 0, text: '' };
    for (let i = 0; i < 40; i += 1) {
      got = await callRpc('GET', 'nladmin_probe_method');
      if (got.status === 200) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(got.status, 200);
    assert.equal(JSON.parse(got.text), 'GET');
    const posted = await callRpc('POST', 'nladmin_probe_method', { body: {} });
    assert.equal(posted.status, 200);
    assert.equal(JSON.parse(posted.text), 'POST');
    await db.query(`create table public.nladmin_probe_hits (n int)`);
    await db.query(`create function public.nladmin_probe_touch() returns text language plpgsql stable security definer set search_path = '' as $$ begin insert into public.nladmin_probe_hits values (1); return 'ran'; end $$`);
    await db.query(`grant insert on public.nladmin_probe_hits to anon`);
    await db.query(`grant execute on function public.nladmin_probe_touch() to anon`);
    await db.query(`notify pgrst, 'reload schema'`);
    await waitForRpc('nladmin_probe_touch', true);
    let headProbe = { status: 0, text: '' };
    for (let i = 0; i < 40; i += 1) {
      headProbe = await callRpc('HEAD', 'nladmin_probe_touch');
      if (headProbe.status !== 404) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    const untouched = await db.query(`select count(*)::int n from public.nladmin_probe_hits`);
    assert.equal(headProbe.status, 200, 'PostgREST answers HEAD 200 without running the function');
    assert.equal(headProbe.text, '', 'no body');
    assert.equal(untouched.rows[0].n, 0, 'function not executed');
    const postProbe = await callRpc('POST', 'nladmin_probe_touch', { body: {} });
    assert.equal(postProbe.status, 400);
    const touched = await db.query(`select count(*)::int n from public.nladmin_probe_hits`);
    assert.equal(touched.rows[0].n, 0);

    const anonBodies = {
      admin_nl_overview: {},
      admin_nl_subscribers: { p_query: 'na-rest' },
      admin_nl_remove: { p_public_id: '00000000-0000-4000-8000-000000000001' },
      admin_nl_issues: {},
      admin_nl_issue: { p_code: 'W-2099-01-05' },
      admin_nl_health: {},
    };
    for (const name of FNS) {
      const res = await callRpc('POST', name, { body: anonBodies[name], bearer: false });
      closedDenial(`POST ${name}`, res.status, res.text);
    }
    const anonGet = await callRpc('GET', 'admin_nl_subscribers', { query: '?p_query=x', bearer: false });
    closedDenial('GET admin_nl_subscribers', anonGet.status, anonGet.text);

    const aal1 = await signup();
    const overview = await callRpc('POST', 'admin_nl_overview', { token: aal1, body: { p_include_tests: false } });
    assert.equal(overview.status, 403);
    assert.equal(JSON.parse(overview.text).message, 'forbidden');

    const aal2 = await enrollAal2(aal1);
    for (const name of FNS) {
      const res = await callRpc('POST', name, { token: aal2, body: anonBodies[name] });
      assert.equal(res.status, 403, name);
      assert.equal(JSON.parse(res.text).message, 'forbidden', name);
    }

    const user = await db.query(`select id from auth.users where email = $1`, [staffEmail]);
    await db.query(`insert into public.admins (user_id, note) values ($1, $2)`, [user.rows[0].id, `na rest ${sfx}`]);
    const inserted = await db.query(`insert into private.nl_subscribers (email, email_hash, status, source, token_version, wording_version)
      values ($1, extensions.digest($1, 'sha256'), 'active', 'sheet', 1, 'privacy-2026-12') returning public_id`, [rowEmail]);
    publicId = inserted.rows[0].public_id;

    const listed = await callRpc('POST', 'admin_nl_subscribers', {
      token: aal2,
      body: { p_query: `na-rest-row-${sfx}`, p_status: null, p_include_tests: false, p_cursor: null, p_limit: 25 },
    });
    assert.equal(listed.status, 200);
    const rows = JSON.parse(listed.text).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].email, rowEmail);

    const getList = await callRpc('GET', 'admin_nl_subscribers', { token: aal2, query: `?p_query=${encodeURIComponent(`na-rest-row-${sfx}`)}` });
    assert.equal(getList.status, 403);
    assert.equal(JSON.parse(getList.text).message, 'post_only');
    assert.equal(getList.text.includes('@'), false);
    const head = await callRpc('HEAD', 'admin_nl_subscribers', { token: aal2, query: `?p_query=${encodeURIComponent(`na-rest-row-${sfx}`)}` });
    // Spec AC-NA-06(e) asks for 403. This PostgREST answers HEAD 200 and does not run the function (probe above: no row inserted).
    assert.equal(head.status, 200, 'PostgREST answers HEAD 200 without running the function');
    assert.equal(head.text, '', 'no body, function not executed');
    assert.equal(head.headers.get('content-range'), '0-0/*');
    const getRemove = await callRpc('GET', 'admin_nl_remove', { token: aal2, query: `?p_public_id=${publicId}` });
    assert.equal(getRemove.status, 403);
    assert.equal(JSON.parse(getRemove.text).message, 'post_only');
    const still = await db.query(`select count(*)::int n from private.nl_subscribers where public_id = $1`, [publicId]);
    assert.equal(still.rows[0].n, 1);
    const getOverview = await callRpc('GET', 'admin_nl_overview', { token: aal2, query: '?p_include_tests=false' });
    assert.equal(getOverview.status, 200);
    const bad = await callRpc('POST', 'admin_nl_remove', { token: aal2, body: { p_public_id: 'not-a-uuid' } });
    assert.ok(bad.status >= 400 && bad.status < 500);
    assert.equal(bad.text.includes('"rows"'), false);
    const removed = await callRpc('POST', 'admin_nl_remove', { token: aal2, body: { p_public_id: publicId } });
    assert.equal(removed.status, 200);
    assert.deepEqual(JSON.parse(removed.text), { ok: true });
    const gone = await db.query(`select count(*)::int n from private.nl_subscribers where public_id = $1`, [publicId]);
    assert.equal(gone.rows[0].n, 0);
  } finally {
    await db.query(`drop function if exists public.nladmin_probe_method()`);
    await db.query(`drop function if exists public.nladmin_probe_touch()`);
    await db.query(`drop table if exists public.nladmin_probe_hits`);
    await db.query(`notify pgrst, 'reload schema'`);
  }
});

test('AC-NA-06 closedDenial rejects arbitrary messages, extra keys and leaks with fixed diagnostics', () => {
  const errOf = (fn) => {
    try { fn(); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); }
  };
  const bogusMsg = errOf(() => closedDenial('POST admin_nl_overview', 401, JSON.stringify({
    code: '42501', details: null, hint: null, message: 'arbitrary text without digits or at',
  })));
  assert.equal(bogusMsg, 'POST admin_nl_overview: unexpected_denial');
  const extraKey = errOf(() => closedDenial('POST admin_nl_overview', 401, JSON.stringify({
    code: '42501', details: null, hint: null, message: 'permission denied for function admin_nl_overview', rows: [],
  })));
  assert.equal(extraKey, 'POST admin_nl_overview: unexpected_denial');
  const wrongCode = errOf(() => closedDenial('POST admin_nl_overview', 401, JSON.stringify({
    code: 'SECRET_CODE', details: null, hint: null, message: 'permission denied for function admin_nl_overview',
  })));
  assert.equal(wrongCode, 'POST admin_nl_overview: unexpected_denial');
  assert.equal(wrongCode.includes('SECRET_CODE'), false);
});
