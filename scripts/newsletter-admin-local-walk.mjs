/** Local-only walk data for the Newsletter tab. Never used in CI. Synthetic @example.test rows only. */
import { createHmac, randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import pg from 'pg';
import { assertLocalStack } from './lib/local-stack-guard.mjs';

const DB_URL = process.env.DB_URL ?? 'postgresql://postgres@127.0.0.1:55422/postgres';
const API_URL = (process.env.API_URL ?? 'http://127.0.0.1:55421').replace(/\/$/, '');
assertLocalStack({ dbUrl: DB_URL, apiUrl: API_URL });

const args = process.argv.slice(2);
const clean = args.includes('--clean');
const sessionAt = args.indexOf('--session-out');
const sessionOut = sessionAt >= 0 ? args[sessionAt + 1] : '';
const stamp = `${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}${randomBytes(2).toString('hex')}`;
const KEY = process.env.PUBLISHABLE_KEY ?? process.env.ANON_KEY;

function totp(secret, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secret.replace(/=+$/g, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v < 0) continue;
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

function client() {
  const u = new URL(DB_URL);
  return new pg.Client({
    host: u.hostname, port: Number(u.port), database: u.pathname.slice(1) || 'postgres',
    user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) || 'postgres',
  });
}

async function forget(db) {
  await db.query('begin');
  await db.query(`select set_config('nl.retention', 'on', true)`);
  await db.query(`delete from private.nl_consent_log where email_hash in (
    select extensions.digest(s.email, 'sha256') from private.nl_subscribers s where s.email like 'na-walk-%@example.test')`);
  await db.query(`delete from private.nl_suppressions where email_hash in (
    select extensions.digest(s.email, 'sha256') from private.nl_subscribers s where s.email like 'na-walk-%@example.test')`);
  await db.query('commit');
  await db.query(`delete from private.nl_issues where code like 'W-2098-%' or code = 'W-2020-06-01'`);
  await db.query(`delete from private.nl_alerts where dedupe_key like 'na_walk_%'`);
  await db.query(`delete from private.nl_mail_budget where class = 'issue' and period = '2098-01-01'`);
  await db.query(`delete from private.nl_subscribers where email like 'na-walk-%@example.test'`);
  await db.query(`delete from public.admins where note like 'na walk %'`);
  await db.query(`delete from auth.users where email like 'na-walk-staff-%@example.test'`);
}

async function seed(db) {
  const emails = [];
  for (let i = 0; i < 40; i += 1) emails.push(`na-walk-${stamp}-${String(i).padStart(2, '0')}@example.test`);
  for (let i = 0; i < emails.length; i += 1) {
    const email = emails[i];
    const status = i < 2 ? 'suppressed' : i < 8 ? 'pending' : i < 14 ? 'unsubscribed' : 'active';
    const paused = i >= 14 && i < 17;
    await db.query(`insert into private.nl_subscribers (email, email_hash, status, source, token_version, wording_version, paused_until, rehearsal)
      values ($1, extensions.digest($1, 'sha256'), $2, 'sheet', 1, 'privacy-2026-12',
        case when $3 then now() + interval '14 days' else null end, false)`, [email, status, paused]);
    if (status === 'active') {
      await db.query(`insert into private.nl_prefs (subscriber_id, weekly, monthly)
        select id, true, true from private.nl_subscribers where email = $1`, [email]);
    }
    if (status === 'suppressed') {
      await db.query(`insert into private.nl_suppressions (email_hash, reason) values (extensions.digest($1, 'sha256'), 'bounce')
        on conflict (email_hash) do nothing`, [email]);
    }
  }
  await db.query('begin');
  await db.query(`select set_config('nl.retention', 'on', true)`);
  for (let w = 0; w < 12; w += 1) {
    const email = emails[w % emails.length];
    await db.query(`insert into private.nl_consent_log (email_hash, action, wording_version, source, at)
      values (extensions.digest($1, 'sha256'), 'grant', 'privacy-2026-12', 'sheet', now() - ($2 || '0')::int * interval '7 days')`, [email, w]);
  }
  await db.query('commit');
  await db.query(`insert into private.nl_issues (kind, code, rehearsal, period_start, period_end, draft_at, lock_at, send_at, cutoff_at,
      fb_lock_at, fb_send_at, fb_cutoff_at, status, revision, materialized_at)
    values ('weekly', 'W-2098-12-07', false, '2098-12-07', '2098-12-14', '2098-12-05 12:00Z', '2098-12-07 01:00Z', '2098-12-07 02:00Z',
      '2098-12-07 06:00Z', '2098-12-07 14:00Z', '2098-12-07 15:00Z', '2098-12-07 19:00Z', 'sent', 1, '2098-12-07 01:30Z')`);
  await db.query(`insert into private.nl_issues (kind, code, rehearsal, period_start, period_end, draft_at, lock_at, send_at, cutoff_at,
      fb_lock_at, fb_send_at, fb_cutoff_at, status, revision)
    values ('weekly', 'W-2020-06-01', false, '2020-06-01', '2020-06-08', '2020-05-30 12:00Z', '2020-06-01 01:00Z', '2020-06-01 02:00Z',
      '2020-06-01 06:00Z', '2020-06-01 14:00Z', '2020-06-01 15:00Z', '2020-06-01 19:00Z', 'sent', 1)`);
  await db.query(`insert into private.nl_issues (kind, code, rehearsal, period_start, period_end, draft_at, lock_at, send_at, cutoff_at,
      fb_lock_at, fb_send_at, fb_cutoff_at, status, revision, skip_reason)
    values ('weekly', 'W-2098-06-09', false, '2098-06-09', '2098-06-16', '2098-06-07 12:00Z', '2098-06-09 01:00Z', '2098-06-09 02:00Z',
      '2098-06-09 06:00Z', '2098-06-09 14:00Z', '2098-06-09 15:00Z', '2098-06-09 19:00Z', 'skipped', 1, 'owner_skip')`);
  await db.query(`insert into private.nl_sends (issue_id, subscriber_id, sub_version, state, ord, payload_text, gate_ok_hash)
    select i.id, s.id, 1, 'ambiguous', 1, null, null from private.nl_issues i, private.nl_subscribers s
     where i.code = 'W-2098-12-07' and s.email = $1`, [emails[0]]);
  const send = await db.query(`select x.id from private.nl_sends x join private.nl_issues i on i.id = x.issue_id where i.code = 'W-2098-12-07'`);
  await db.query(`insert into private.nl_provider_events (svix_id, type, email_hashes, send_ref, received_at)
    values ($1, 'email.sent', '{}', $2, now())`, [`nawalk${stamp.slice(-10)}`, `nl:${send.rows[0].id}`]);
  await db.query(`insert into private.nl_mail_budget (period_kind, period, class, used) values ('day', '2098-01-01', 'issue', 3)
    on conflict (period_kind, period, class) do nothing`);
  for (let n = 1; n <= 5; n += 1) {
    await db.query(`insert into private.nl_alerts (dedupe_key, kind, detail) values ($1, 'no_sweep', '{"code":"W-2098-01-05"}'::jsonb)
      on conflict (dedupe_key) do nothing`, [`na_walk_${stamp}_${n}`]);
  }
}

async function staffSession() {
  if (!sessionOut) throw new Error('session_out');
  if (!KEY) throw new Error('publishable_key');
  const email = `na-walk-staff-${stamp}@example.test`;
  const password = randomBytes(18).toString('base64url').slice(0, 24);
  const headers = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };
  const signed = await fetch(`${API_URL}/auth/v1/signup`, {
    method: 'POST', headers,
    body: JSON.stringify({ email, password, gotrue_meta_security: { captcha_token: 'XXXX.DUMMY.TOKEN.XXXX' } }),
  });
  const session = await signed.json();
  if (signed.status !== 200 || typeof session.access_token !== 'string') throw new Error(`signup_${signed.status}`);
  const made = await fetch(`${API_URL}/auth/v1/factors`, {
    method: 'POST', headers: { ...headers, Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ factor_type: 'totp', friendly_name: 'na-walk' }),
  });
  const factor = await made.json();
  if (made.status !== 200) throw new Error(`factor_${made.status}`);
  const challenged = await fetch(`${API_URL}/auth/v1/factors/${factor.id}/challenge`, {
    method: 'POST', headers: { ...headers, Authorization: `Bearer ${session.access_token}` }, body: '{}',
  });
  const challenge = await challenged.json();
  let access = '';
  for (const skew of [0, -30_000, 30_000]) {
    const res = await fetch(`${API_URL}/auth/v1/factors/${factor.id}/verify`, {
      method: 'POST', headers: { ...headers, Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ challenge_id: challenge.id, code: totp(factor.totp.secret, Date.now() + skew) }),
    });
    const body = await res.json();
    if (res.status === 200 && body.access_token) { access = body; break; }
  }
  if (!access) throw new Error('totp_verify');
  const db = client();
  await db.connect();
  try {
    const user = await db.query(`select id from auth.users where email = $1`, [email]);
    await db.query(`insert into public.admins (user_id, note) values ($1, $2) on conflict (user_id) do nothing`, [user.rows[0].id, `na walk ${stamp}`]);
  } finally {
    await db.end();
  }
  writeFileSync(sessionOut, JSON.stringify(access));
  chmodSync(sessionOut, 0o600);
}

const db = client();
await db.connect();
try {
  if (clean) await forget(db);
  else {
    await seed(db);
    await staffSession();
  }
} finally {
  await db.end();
}
