// AC17 (#192, Spec_Food_Drink_S1): every list consumer matches through `@/lib/lists`; nothing else reads `categories` to decide a list.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (n === 'node_modules' || n === '.next') return [];
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
const files = [...walk(join(ROOT, 'src')), ...walk(join(ROOT, 'ingest'))].map((p) => relative(ROOT, p));

/** The existing non-list readers of `categories`, by file and reason (each may use `categories.includes(` and nothing else). */
const ALLOW: Record<string, string> = {
  'src/lib/lists.ts': 'the matcher itself',
  'src/components/event/EventPage.tsx': 'members-only badge',
  'src/components/list/EventRow.tsx': 'members-only badge',
  'src/components/list/EventSheet.tsx': 'members-only badge',
  'src/lib/seo/structuredData.ts': 'members-only/schools JSON-LD gate',
  'src/lib/data/firstPaint.ts': 'Rail kindCounts',
};

describe('AC17 consumer audit', () => {
  it('finds the source files', () => expect(files.length).toBeGreaterThan(100));
  it('no non-test file outside the allowlist reads `categories.includes(`', () => {
    const hits = files.filter((f) => !(f in ALLOW) && /categories\.includes\(/.test(readFileSync(join(ROOT, f), 'utf8')));
    expect(hits).toEqual([]);
  });
  it('an allowlisted file uses `categories.includes(` only for its stated reason', () => {
    const lines = (f: string) => readFileSync(join(ROOT, f), 'utf8').split('\n').filter((l) => /categories\.includes\(/.test(l));
    for (const f of ['src/components/event/EventPage.tsx', 'src/components/list/EventRow.tsx', 'src/components/list/EventSheet.tsx']) {
      for (const l of lines(f)) expect(l, f).toMatch(/members-only/);
    }
    for (const l of lines('src/lib/seo/structuredData.ts')) expect(l).toMatch(/members-only|schools/);
    for (const l of lines('src/lib/data/firstPaint.ts')) expect(l).toMatch(/kindCounts|CATEGORY_SLUGS|\(c\)/);
  });
  it('no file reads `.categories.slice(` (the pills use orderedCategories)', () => {
    const hits = files.filter((f) => /\.categories\.slice\(/.test(readFileSync(join(ROOT, f), 'utf8')));
    expect(hits).toEqual([]);
  });
  it.each([
    'src/components/list/ListApp.tsx', 'src/lib/data/firstPaint.ts', 'src/components/home/Tiles.tsx', 'src/lib/filters/predicates.ts', 'ingest/tools/autopilot-facts.ts',
    'src/components/event/EventPage.tsx', 'src/components/event/StatusBanner.tsx', 'src/lib/seo/related.ts', 'src/components/event/FactList.tsx', 'src/components/list/DayGroup.tsx',
  ])('%s matches through @/lib/lists', (f) => {
    expect(readFileSync(join(ROOT, f), 'utf8')).toMatch(/from '(?:@\/lib\/lists|(?:\.\.?\/)+lib\/lists|\.\/lists)'|from '@\/lib\/lists'/);
  });
  it('the consumers read the main through mainList, not the deprecated rowList', () => {
    for (const f of ['src/components/event/EventPage.tsx', 'src/components/event/StatusBanner.tsx', 'src/lib/seo/related.ts']) {
      const src = readFileSync(join(ROOT, f), 'utf8');
      expect(src, f).toMatch(/\bmainList\b/);
      expect(src, f).not.toMatch(/\browList\(/);
    }
  });
  it('the event pills use orderedCategories', () => {
    for (const f of ['src/components/event/EventPage.tsx', 'src/components/list/EventSheet.tsx']) expect(readFileSync(join(ROOT, f), 'utf8'), f).toMatch(/orderedCategories\(/);
  });
});
