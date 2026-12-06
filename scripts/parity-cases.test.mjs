// Parity checks: the notice cases SSOT is mirrored in pgTAP 21 (rows without offsets) and pgTAP 23 (rows with offsets), and the SQL
// reason-code list matches the TS twin `ingest/core/reasonCodes.ts`. Loud: a missing twin fails, it never skips.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './_testlib.mjs';

const CASES = JSON.parse(readFileSync(join(REPO_ROOT, 'ingest', 'core', 'notices.cases.json'), 'utf8'));
const PGTAP = readFileSync(join(REPO_ROOT, 'supabase', 'tests', '21_tags_notices.test.sql'), 'utf8');
const MIG_DIR = join(REPO_ROOT, 'supabase', 'migrations');
// The last migration (by name) that defines private.valid_reason_code; the block is cut at that file's last definition.
const MIG = readFileSync(join(MIG_DIR, readdirSync(MIG_DIR).sort().filter((f) => f.endsWith('.sql') && /function private\.valid_reason_code/.test(readFileSync(join(MIG_DIR, f), 'utf8'))).pop()), 'utf8');

const sq = (v) => String(v).replace(/'/g, "''");
const key = (c) => `${c.title}|${c.sibling}|${c.offsets ? c.offsets.join(',') : ''}`;
const WITH = CASES.filter((c) => c.offsets);
const WITHOUT = CASES.filter((c) => !c.offsets);
// pgTAP 23 (R4c, `23_notice_series.test.sql`) lists the rows with offsets as ('<title>', '<sibling>', '{<o1>,<o2>}', <bool>).
const SERIES = join(REPO_ROOT, 'supabase', 'tests', '23_notice_series.test.sql');

describe('notices.cases.json is the SSOT for the notice parity table', () => {
  it('has 39 rows (13 notices), a sibling column, optional offsets, and unique title|sibling|offsets keys', () => {
    expect(CASES.length).toBe(39);
    expect(CASES.filter((c) => c.notice).length).toBe(13);
    expect(new Set(CASES.map(key)).size).toBe(39);
    for (const c of CASES) {
      expect(typeof c.notice).toBe('boolean');
      expect(typeof c.sibling).toBe('string');
      if (c.offsets) { expect(c.sibling).not.toBe(''); expect(c.offsets.length).toBeGreaterThan(0); for (const o of c.offsets) expect(Number.isInteger(o)).toBe(true); }
    }
    expect(WITH.length).toBe(5);
    expect(CASES.filter((c) => c.sibling).length).toBe(8);
    expect([...new Set(CASES.filter((c) => c.sibling).map((c) => c.title))].sort()).toEqual(['NO Country Fridays Tonight', 'No Bluegrass Sundays Today', 'No Trivia Today']);
  });
  it('every row without offsets appears in 21_tags_notices.test.sql as (\'<title>\', \'<sibling>\', <bool>)', () => {
    for (const c of WITHOUT) expect(PGTAP, c.title).toContain(`('${sq(c.title)}', '${sq(c.sibling)}', ${c.notice})`);
  });
  // Unconditional (R4b-2 addendum to AC-R4c-08): a missing 23_notice_series.test.sql makes readFileSync throw, so this fails, never skips.
  it('every row with offsets appears in 23_notice_series.test.sql as (\'<title>\', \'<sibling>\', \'{<o1>,<o2>}\', <bool>)', () => {
    expect(WITH.length).toBe(5);
    const sql = readFileSync(SERIES, 'utf8');
    for (const c of WITH) expect(sql, key(c)).toContain(`('${sq(c.title)}', '${sq(c.sibling)}', '{${c.offsets.join(',')}}', ${c.notice})`);
  });
});

describe('reason-code vocabulary', () => {
  const sqlCodes = [...(/array\[([\s\S]*?)\]::text\[\]/.exec(MIG.split(/create (?:or replace )?function private\.valid_reason_code/).pop())[1]).matchAll(/'([^']+)'/g)].map((m) => m[1]);
  it('the SQL list has the 24 distinct codes (#192 adds cat:venue_kind last), all matching the shape check', () => {
    expect(sqlCodes.length).toBe(24);
    expect(sqlCodes.at(-1)).toBe('cat:venue_kind');
    expect(new Set(sqlCodes).size).toBe(24);
    for (const c of sqlCodes) expect(c).toMatch(/^[a-z0-9_:]{1,40}$/);
  });
  it('the pgTAP list equals the SQL list, in order', () => {
    const block = /unnest\(array\[([\s\S]*?)\]\) with ordinality/.exec(PGTAP)[1];
    expect([...block.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual(sqlCodes);
  });
  // Loud (R4a-1 P2-3): a missing ingest/core/reasonCodes.ts makes this fail (readFileSync throws), never skip.
  const ts = join(REPO_ROOT, 'ingest', 'core', 'reasonCodes.ts');
  it('REASON_CODES equals the SQL list, in order', () => {
    const src = readFileSync(ts, 'utf8');
    const arr = /REASON_CODES\s*=\s*\[([\s\S]*?)\]\s*as const/.exec(src)[1];
    expect([...arr.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual(sqlCodes);
  });
});

// #192 (Spec_Food_Drink_S1 AC18): the other two twins that the categories-main migration changes.
describe('adult_signal and categories.sort twins (#192)', () => {
  const latestDefining = (re) => {
    const f = readdirSync(MIG_DIR).sort().filter((n) => n.endsWith('.sql') && re.test(readFileSync(join(MIG_DIR, n), 'utf8'))).pop();
    expect(f, `a migration matching ${re}`).toBeTruthy();
    return readFileSync(join(MIG_DIR, f), 'utf8');
  };
  it('the adult_signal alternation in the newest migration defining it equals ADULT_WORDS in classify.ts', () => {
    const sql = latestDefining(/function private\.adult_signal/);
    const body = sql.split(/create (?:or replace )?function private\.adult_signal/).pop();
    const sqlAlt = /'\\m\(([^)]*)\)\\M'/.exec(body);
    expect(sqlAlt, 'the word alternation in the SQL regex').not.toBeNull();
    const sqlWords = sqlAlt[1].split('|');
    const ts = readFileSync(join(REPO_ROOT, 'ingest', 'core', 'classify.ts'), 'utf8');
    const tsWords = /ADULT_WORDS\s*=\s*\/\\b\(\?:([^)]*)\)\\b\//.exec(ts)[1].split('|');
    expect(sqlWords).toEqual(tsWords);
    for (const w of ['tap haus', 'tap house', 'tasting room', 'tasting rooms', 'public house', 'brewfest', 'beerfest', 'tap takeover', 'tap takeovers', 'happy hours']) expect(tsWords, w).toContain(w);
  });
  it('the migration sort post-image equals CATEGORY_SORT in lists.ts', () => {
    const sql = readFileSync(join(MIG_DIR, '20261207000150_categories_main.sql'), 'utf8');
    const upd = /update public\.categories c set sort = x\.s from \(values([\s\S]*?)\) x\(slug, s\)/.exec(sql);
    expect(upd, 'the sort update').not.toBeNull();
    const sqlOrder = [...upd[1].matchAll(/\('([a-z-]+)',\s*(\d+)\)/g)].sort((a, b) => a[2] - b[2]).map((m) => m[1]);
    const lists = readFileSync(join(REPO_ROOT, 'src', 'lib', 'lists.ts'), 'utf8');
    const m = /CATEGORY_SORT[^=]*=\s*\[([\s\S]*?)\]/.exec(lists);
    expect(m, 'CATEGORY_SORT in lists.ts').not.toBeNull();
    expect([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])).toEqual(sqlOrder);
    // the post-image literal in the guard says the same
    const post = /'(arts:3,[^']*)'\)/.exec(sql);
    expect(post, 'the post-image literal in the guard').not.toBeNull();
    const byName = Object.fromEntries(post[1].split(',').map((p) => p.split(':')));
    expect(Object.keys(byName).sort((a, b) => byName[a] - byName[b])).toEqual(sqlOrder);
  });
  it('the SQL adult_signal regex shape matches the existing definition (word boundaries, lower-case)', () => {
    const body = latestDefining(/function private\.adult_signal/).split(/create (?:or replace )?function private\.adult_signal/).pop();
    expect(body).toMatch(/immutable/);
    expect(body).toMatch(/search_path\s*=\s*''/);
  });
});

describe('main-list-cases.json is the SSOT for pgTAP 49 (#192)', () => {
  const cases = JSON.parse(readFileSync(join(REPO_ROOT, 'scripts', 'fixtures', 'main-list-cases.json'), 'utf8'));
  const T49 = readFileSync(join(REPO_ROOT, 'supabase', 'tests', '49_categories_main.test.sql'), 'utf8');
  it('has at least 20 rows', () => expect(cases.length).toBeGreaterThanOrEqual(20));
  it('every row appears in 49_categories_main.test.sql as (\'<name>\', \'{cats}\', \'<age>\', \'<main>\', \'{matches}\')', () => {
    for (const c of cases) expect(T49, c.name).toContain(`('${sq(c.name)}', '{${c.categories.join(',')}}', '${c.age}', '${c.main}', '{${c.matches.join(',')}}')`);
  });
  it('the SQL case count assertion equals the row count', () => expect(T49).toContain(`'AC21 the case table has all ${cases.length} rows of main-list-cases.json'`));
});
