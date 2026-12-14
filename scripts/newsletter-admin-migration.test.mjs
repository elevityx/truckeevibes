// AC-NA-08: the Newsletter admin migration is six ordered function definitions plus the predecessor grant block.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './_testlib.mjs';

const DIR = join(REPO_ROOT, 'supabase', 'migrations');
const PRED = '20261211000300_newsletter_confirm_again.sql';
const S1 = '20261211000500_newsletter_admin.sql';
const MARKER = '-- Restore the cumulative EXECUTE allowlist after function definitions.';
const GRANT_TAIL = `-- #255 S1: the six staff-only Newsletter tab functions (authenticated; the body gate is private.is_admin()).
grant execute on function public.admin_nl_overview(boolean) to authenticated;
grant execute on function public.admin_nl_subscribers(text, text, boolean, text, integer) to authenticated;
grant execute on function public.admin_nl_remove(uuid) to authenticated;
grant execute on function public.admin_nl_issues(boolean, text, integer) to authenticated;
grant execute on function public.admin_nl_issue(text) to authenticated;
grant execute on function public.admin_nl_health() to authenticated;`;

const HEADERS = [
  `create or replace function public.admin_nl_overview(p_include_tests boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$`,
  `create or replace function public.admin_nl_subscribers(p_query text default null, p_status text default null,
    p_include_tests boolean default false, p_cursor text default null, p_limit integer default 25) returns jsonb
language plpgsql stable security definer set search_path = '' as $$`,
  `create or replace function public.admin_nl_remove(p_public_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$`,
  `create or replace function public.admin_nl_issues(p_include_tests boolean default false, p_cursor text default null,
    p_limit integer default 10) returns jsonb
language plpgsql stable security definer set search_path = '' as $$`,
  `create or replace function public.admin_nl_issue(p_code text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$`,
  `create or replace function public.admin_nl_health() returns jsonb
language plpgsql stable security definer set search_path = '' as $$`,
];

function readMigration(name) {
  try {
    return readFileSync(join(DIR, name), 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') throw new Error(`missing migration ${name}`);
    throw err;
  }
}

function grantBlock(sql) {
  const at = sql.indexOf(MARKER);
  if (at < 0) return null;
  return sql.slice(at).replace(/\s+$/, '');
}

function skipGap(sql, i) {
  while (i < sql.length) {
    const c = sql[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f') { i += 1; continue; }
    if (c === '-' && sql[i + 1] === '-') {
      const n = sql.indexOf('\n', i);
      i = n < 0 ? sql.length : n + 1;
      continue;
    }
    if (c === '/' && sql[i + 1] === '*') {
      const n = sql.indexOf('*/', i + 2);
      if (n < 0) return { i, err: 'malformed_delimiter' };
      i = n + 2;
      continue;
    }
    break;
  }
  return { i };
}

function dollarTag(sql, i) {
  if (sql[i] !== '$') return null;
  let j = i + 1;
  while (j < sql.length && /[A-Za-z0-9_]/.test(sql[j])) j += 1;
  if (sql[j] !== '$') return null;
  return sql.slice(i, j + 1);
}

function scanBody(sql, i, tag) {
  while (i < sql.length) {
    const c = sql[i];
    if (c === '-' && sql[i + 1] === '-') {
      const n = sql.indexOf('\n', i);
      i = n < 0 ? sql.length : n + 1;
      continue;
    }
    if (c === '/' && sql[i + 1] === '*') {
      const n = sql.indexOf('*/', i + 2);
      if (n < 0) return { err: 'malformed_delimiter' };
      i = n + 2;
      continue;
    }
    if (c === "'") {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") { i += 2; continue; }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (c === '"') {
      i += 1;
      while (i < sql.length && sql[i] !== '"') i += 1;
      if (i >= sql.length) return { err: 'malformed_delimiter' };
      i += 1;
      continue;
    }
    if (c === '$') {
      const t = dollarTag(sql, i);
      if (t) {
        if (t === tag) return { i };
        const inner = scanBody(sql, i + t.length, t);
        if (inner.err) return inner;
        i = inner.i + t.length;
        continue;
      }
    }
    i += 1;
  }
  return { err: 'malformed_delimiter' };
}

/** Walk the prefix before the grant marker. Returns { ok, reason, bodies }. */
export function reviewPrefix(sql) {
  const at = sql.indexOf(MARKER);
  if (at < 0) return { ok: false, reason: 'missing_grant_marker' };
  const prefix = sql.slice(0, at);
  const bodies = [];
  let i = 0;
  while (true) {
    const gap = skipGap(prefix, i);
    if (gap.err) return { ok: false, reason: gap.err };
    i = gap.i;
    if (i >= prefix.length) break;
    if (bodies.length >= HEADERS.length) return { ok: false, reason: 'extra_statement' };
    const header = HEADERS[bodies.length];
    if (!prefix.startsWith(header, i)) return { ok: false, reason: 'unexpected_statement' };
    i += header.length;
    const closed = scanBody(prefix, i, '$$');
    if (closed.err) return { ok: false, reason: closed.err };
    bodies.push(prefix.slice(i, closed.i));
    i = closed.i + 2;
    const semi = skipGap(prefix, i);
    if (semi.err) return { ok: false, reason: semi.err };
    i = semi.i;
    if (prefix[i] !== ';') return { ok: false, reason: 'missing_semicolon' };
    i += 1;
  }
  if (bodies.length !== HEADERS.length) return { ok: false, reason: 'missing_definition' };
  return { ok: true, bodies };
}

function statementKind(text) {
  const gap = skipGap(text, 0);
  const rest = text.slice(gap.i).trim().toLowerCase();
  if (rest.startsWith('grant ') || rest.startsWith('revoke ')) return 'acl';
  if (rest.length === 0) return 'empty';
  return 'other';
}

/** Split the grant region into top-level statements. */
export function grantStatements(sql) {
  const at = sql.indexOf(MARKER);
  if (at < 0) return { err: 'missing_grant_marker' };
  const region = sql.slice(at);
  const out = [];
  let i = 0;
  let start = 0;
  while (i < region.length) {
    const c = region[i];
    if (c === '-' && region[i + 1] === '-') {
      const n = region.indexOf('\n', i);
      i = n < 0 ? region.length : n + 1;
      continue;
    }
    if (c === '/' && region[i + 1] === '*') {
      const n = region.indexOf('*/', i + 2);
      if (n < 0) return { err: 'malformed_delimiter' };
      i = n + 2;
      continue;
    }
    if (c === "'") {
      i += 1;
      while (i < region.length) {
        if (region[i] === "'" && region[i + 1] === "'") { i += 2; continue; }
        if (region[i] === "'") { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (c === '$') {
      const t = dollarTag(region, i);
      if (t) {
        const inner = scanBody(region, i + t.length, t);
        if (inner.err) return { err: inner.err };
        i = inner.i + t.length;
        continue;
      }
    }
    if (c === ';') {
      out.push(region.slice(start, i + 1));
      i += 1;
      start = i;
      continue;
    }
    i += 1;
  }
  const tail = region.slice(start);
  if (skipGap(tail, 0).i < tail.length) return { err: 'extra_statement' };
  return { statements: out };
}

export function reviewMigration(sql, predecessor) {
  const walked = reviewPrefix(sql);
  if (!walked.ok) return walked;
  const pred = grantBlock(predecessor);
  const mine = grantBlock(sql);
  if (pred == null || mine == null) return { ok: false, reason: 'missing_grant_marker' };
  const expected = `${pred}\n${GRANT_TAIL}`;
  if (mine !== expected) {
    if (mine.startsWith(`${expected}\n`)) return { ok: false, reason: 'extra_statement' };
    return { ok: false, reason: 'grant_block' };
  }
  const parts = grantStatements(sql);
  if (parts.err) return { ok: false, reason: parts.err };
  if (parts.statements.some((s) => statementKind(s) !== 'acl')) return { ok: false, reason: 'extra_statement' };
  return { ok: true, bodies: walked.bodies };
}

function body(n, extra = 'null;') {
  return `${HEADERS[n]}
begin
  ${extra}
end
$$;
`;
}

function synthetic(mutate) {
  const bodies = [0, 1, 2, 3, 4, 5].map((n) => body(n, n === 2 ? 'perform 1 from private.nl_subscribers s for update;' : 'null;'));
  const pred = `${MARKER}\nrevoke all on function public.admin_nl_stats() from public;\ngrant execute on function public.admin_nl_stats() to authenticated;`;
  let sql = `-- header\n${bodies.join('\n')}\n${pred}\n${GRANT_TAIL}\n`;
  if (mutate) sql = mutate(sql, pred);
  return { sql, pred };
}

describe('AC-NA-08 newsletter admin migration', () => {
  it('AC-NA-08 accepts six ordered definitions including Remove FOR UPDATE and the extended grant block', () => {
    const { sql, pred } = synthetic();
    const reviewed = reviewMigration(sql, pred);
    expect(reviewed.ok, reviewed.reason).toBe(true);
    expect(reviewed.bodies[2].toLowerCase()).toContain('for update');
  });

  it('AC-NA-08 rejects a top-level DO with an empty body', () => {
    const { sql, pred } = synthetic((text) => text.replace(HEADERS[1], `DO $$\nbegin null; end $$;\n${HEADERS[1]}`));
    expect(reviewMigration(sql, pred).ok).toBe(false);
    expect(reviewMigration(sql, pred).reason).toBe('unexpected_statement');
  });

  it('AC-NA-08 rejects a tagged DO between two functions', () => {
    const { sql, pred } = synthetic((text) => text.replace(HEADERS[3], `DO $na$\nbegin null; end $na$;\n${HEADERS[3]}`));
    expect(reviewMigration(sql, pred).reason).toBe('unexpected_statement');
  });

  it('AC-NA-08 rejects a statement after the allowlist', () => {
    const { sql, pred } = synthetic((text) => `${text}\nselect 1;\n`);
    expect(reviewMigration(sql, pred).reason).toBe('extra_statement');
  });

  it('AC-NA-08 S1 grant block extends 20261211000300 by the six staff grants', () => {
    const predecessor = readMigration(PRED);
    let s1;
    try {
      s1 = readMigration(S1);
    } catch (err) {
      throw new Error(`missing migration ${S1}`);
    }
    const reviewed = reviewMigration(s1, predecessor);
    expect(reviewed.ok, reviewed.reason).toBe(true);
    expect(reviewed.bodies[2].toLowerCase()).toContain('for update');
  });
});
