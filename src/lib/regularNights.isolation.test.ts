// Spec_Food_Drink_S3 AC20 (#192): regular nights never reach events.json, counts, the newsletter or social. Scans tracked files for the names.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const NAMES = /regular_nights|list_regular_nights|listRegularNights|RegularNights/;
const DIRS = ['src/', 'scripts/', 'ingest/', 'supabase/functions/', 'supabase/migrations/'];
const files = execFileSync('git', ['ls-files', '--', ...DIRS], { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\n').filter(Boolean);

const OWN = [
  /^src\/lib\/regularNights(\.[a-z.]+)?\.ts$/, /^src\/lib\/data\/regularNights(\.test)?\.ts$/,
  /^src\/components\/list\/RegularNights(\.test)?\.(ts|tsx)$/, /^src\/components\/list\/ListApp\.nights\.dom\.test\.ts$/,
  /^src\/lib\/data\/index\.ts$/, /^src\/components\/list\/ListApp\.tsx$/, /^src\/components\/list\/list\.css$/,
  /^scripts\/fixture-supabase(\.test)?\.m?js$/, /^scripts\/regular-nights-reapply\.dbtest\.mjs$/,
  /^ingest\/tools\/(regular-nights|nightFetch)(\.[a-z.]+)?\.ts$/, /^ingest\/fixtures\/nights\//,
  /^supabase\/migrations\/\d{14}_regular_nights\.sql$/,
  /^src\/app\/bot\/page\.render\.test\.ts$/,   // quotes the /bot sentence only; the sentence itself has no identifier
];
const GRANT_LINE = /^grant execute on function public\.list_regular_nights\(\) to anon, authenticated;$/;

describe('AC20 isolation', () => {
  it('scans a real file set', () => expect(files.length).toBeGreaterThan(200));

  it('no other tracked file names the regular nights table, RPC or component', () => {
    const hits: string[] = [];
    for (const f of files) {
      if (f === 'src/lib/regularNights.isolation.test.ts') continue;
      if (OWN.some((re) => re.test(f))) continue;
      let text = '';
      try { text = readFileSync(join(ROOT, f), 'utf8'); } catch { continue; }
      const lines = text.split('\n');
      const bad = lines.filter((l) => NAMES.test(l) && !(f.startsWith('supabase/migrations/') && GRANT_LINE.test(l.trim())));
      if (bad.length) hits.push(`${f}: ${bad[0].trim().slice(0, 100)}`);
    }
    expect(hits).toEqual([]);
  });

  it('the guarded files that build events.json, counts, the newsletter and social never name them', () => {
    for (const f of ['scripts/build-snapshot.ts', 'src/lib/data/firstPaint.ts', 'src/lib/lists.ts', 'ingest/tools/autopilot-facts.ts']) {
      let text = '';
      try { text = readFileSync(join(ROOT, f), 'utf8'); } catch { continue; }
      expect(NAMES.test(text), f).toBe(false);
    }
    const nl = files.filter((f) => /(^|\/)nl_|newsletter|social/i.test(f));
    expect(nl.length).toBeGreaterThan(0);
    for (const f of nl) {
      if (OWN.some((re) => re.test(f))) continue;
      let text = '';
      try { text = readFileSync(join(ROOT, f), 'utf8'); } catch { continue; }
      const lines = text.split('\n');
      const bad = lines.filter((l) => NAMES.test(l) && !(f.startsWith('supabase/migrations/') && GRANT_LINE.test(l.trim())));
      expect(bad, f).toEqual([]);
    }
  });

  it('the migration for this slice exists (so the scan is not vacuous)', () => {
    expect(files.some((f) => /^supabase\/migrations\/\d{14}_regular_nights\.sql$/.test(f))).toBe(true);
  });
});
