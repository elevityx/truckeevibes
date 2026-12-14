/** Latest public.admin_nl_* canonical type-only identity signatures from ordered migration text. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const S1_SIGNATURES = [
  'admin_nl_health()',
  'admin_nl_issue(text)',
  'admin_nl_issues(boolean, text, integer)',
  'admin_nl_overview(boolean)',
  'admin_nl_remove(uuid)',
  'admin_nl_subscribers(text, text, boolean, text, integer)',
];

const MULTI_WORD_TYPES = [
  'timestamp with time zone',
  'timestamp without time zone',
  'time with time zone',
  'time without time zone',
  'double precision',
  'character varying',
];

const TYPE_ALIASES = new Map([
  ['bool', 'boolean'],
  ['int', 'integer'],
  ['int4', 'integer'],
  ['int8', 'bigint'],
  ['int2', 'smallint'],
  ['timestamptz', 'timestamp with time zone'],
  ['varchar', 'character varying'],
]);

function compareC(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Mask line comments, nested block comments, single-quoted strings and dollar-quoted bodies. */
export function maskSql(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    if (sql.startsWith('--', i)) {
      const nl = sql.indexOf('\n', i);
      i = nl < 0 ? sql.length : nl + 1;
      out += '\n';
      continue;
    }
    if (sql.startsWith('/*', i)) {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql.startsWith('/*', i)) { depth += 1; i += 2; continue; }
        if (sql.startsWith('*/', i)) { depth -= 1; i += 2; continue; }
        i += 1;
      }
      out += ' ';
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

function canonicalParamType(rawPart) {
  const noDefault = rawPart
    .trim()
    .replace(/\s+(?:default\b|=)[\s\S]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!noDefault) return '';
  const noMode = noDefault.replace(/^(?:in|out|inout|variadic)\s+/, '');
  for (const multi of MULTI_WORD_TYPES) {
    if (noMode === multi || noMode.endsWith(` ${multi}`)) return multi;
    if (noMode === `${multi}[]` || noMode.endsWith(` ${multi}[]`)) return `${multi}[]`;
  }
  const tokens = noMode.split(' ');
  const typeTok = tokens[tokens.length - 1];
  const isArr = typeTok.endsWith('[]');
  const base = isArr ? typeTok.slice(0, -2) : typeTok;
  const canonical = TYPE_ALIASES.get(base) ?? base;
  return isArr ? `${canonical}[]` : canonical;
}

function identityArgs(raw) {
  if (!raw.trim()) return '';
  return raw.split(',').map(canonicalParamType).filter(Boolean).join(', ');
}

export function adminNlIdentityFromTexts(texts) {
  const sigs = new Set();
  const re = /\b(create(?:\s+or\s+replace)?|drop)\s+function(?:\s+if\s+exists)?\s+public\.(admin_nl_\w+)\s*\(([^)]*)\)/gi;
  for (const sql of texts) {
    const text = maskSql(sql);
    for (const m of text.matchAll(re)) {
      const id = `${m[2].toLowerCase()}(${identityArgs(m[3])})`;
      if (m[1].toLowerCase() === 'drop') sigs.delete(id);
      else sigs.add(id);
    }
  }
  return [...sigs].sort(compareC);
}

export function adminNlIdentityFromDdl(dir, files) {
  return adminNlIdentityFromTexts(files.map((file) => readFileSync(join(dir, file), 'utf8')));
}

/** §1.4: require all six S1 signatures (active) or zero (retired), with admin_nl_stats() always surviving. */
export function finalAdminTabStateFromTexts(texts) {
  const sigs = adminNlIdentityFromTexts(texts);
  if (!sigs.includes('admin_nl_stats()')) {
    throw new Error('admin_nl_stats() missing from final DDL state');
  }
  const present = S1_SIGNATURES.filter((s) => sigs.includes(s));
  if (present.length === S1_SIGNATURES.length) return 'active';
  if (present.length === 0) return 'retired';
  throw new Error(`partial_retirement: ${present.length} of ${S1_SIGNATURES.length} S1 signatures remain`);
}
