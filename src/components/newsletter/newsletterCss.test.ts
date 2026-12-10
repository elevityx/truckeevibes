// Amendment N1d-2 #4, #5, #7: newsletter and sheet stylesheets use only defined tokens; the sheet carries its own styles.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const defined = new Set(
  [read('../../styles/tokens.css'), read('../../app/globals.css')].flatMap((t) => [...t.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1])),
);
const used = (css: string) => [...new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]))];

describe('newsletter.css tokens', () => {
  it('every var() it uses is defined in tokens.css or globals.css', () => {
    expect(used(read('./newsletter.css')).filter((t) => !defined.has(t))).toEqual([]);
  });
});

describe('Sheet styles travel with the Sheet component', () => {
  it('Sheet.tsx imports its own stylesheet with .sheet, .scrim and .sheet.in', () => {
    expect(read('../ui/Sheet.tsx')).toMatch(/import '\.\/sheet\.css';/);
    const css = read('../ui/sheet.css');
    for (const sel of ['.scrim{', '.sheet{', '.sheet.in{', '.grab{']) expect(css.replace(/\s+/g, '')).toContain(sel);
    expect(used(css).filter((t) => !defined.has(t))).toEqual([]);
  });

  it('list.css no longer owns the shared sheet rules', () => {
    const list = read('../list/list.css').replace(/\s+/g, '');
    expect(list).not.toContain('.scrim{');
    expect(list).not.toMatch(/(^|})\.sheet\{/);
  });
});

describe('AC-UB2-07 / AC-UB4-04 signup open layout nits', () => {
  it('list.css hides the floating Filters button while the signup dialog is open', () => {
    const list = read('../list/list.css');
    expect(list).toMatch(/body\.nl-(?:fold|signup)-open[^}]*\.fbtn/);
  });

  it('checked frequency pill separates the check from the label', () => {
    const css = read('./newsletter.css');
    expect(css).toContain('gap:.35em');
    expect(css).not.toMatch(/nl-freq-pill::before\{[^}]*margin-right/);
  });
});

describe('AC-UB-07 newsletter static guards', () => {
  it('newsletter.css (non-sample rules) and parts contain no aspen token', () => {
    const cssNoSample = read('./newsletter.css')
      .split('\n')
      .filter((line) => !line.includes('.nl-sample'))
      .join('\n');
    const blob = cssNoSample + read('./parts.tsx');
    expect(blob).not.toMatch(/var\(--aspen\)|--aspen/);
  });

  it('newsletter.css uses no raw hex colors', () => {
    expect(read('./newsletter.css')).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('parts.tsx has no emoji glyphs', () => {
    expect(read('./parts.tsx')).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
  });

  it('samplePicks exports seven picks and Wooten sample meta tail', async () => {
    const { SAMPLE_PICKS } = await import('./samplePicks');
    expect(SAMPLE_PICKS).toHaveLength(7);
    const wooten = SAMPLE_PICKS.find((p) => p.title.includes('Wooten'));
    expect(wooten?.sampleMeta).toContain('seated show');
  });

  it('UB-07: no one-word TruckeeVibes in signup-b components (excludes Unsub and sample page)', () => {
    const dir = join(import.meta.dirname);
    const skip = new Set(['UnsubApp.tsx']);
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.tsx') || skip.has(name)) continue;
      expect(readFileSync(join(dir, name), 'utf8')).not.toContain('TruckeeVibes');
    }
    expect(read('../../app/newsletter/confirm/page.tsx')).not.toContain('TruckeeVibes');
    expect(read('../../app/newsletter/manage/page.tsx')).not.toContain('TruckeeVibes');
  });

  it('UB-07: no Our pick string in signup-b newsletter components', () => {
    const dir = join(import.meta.dirname);
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.tsx') && name !== 'newsletter.css') continue;
      if (name === 'UnsubApp.tsx') continue;
      expect(readFileSync(join(dir, name), 'utf8')).not.toContain('Our pick');
    }
  });
});
