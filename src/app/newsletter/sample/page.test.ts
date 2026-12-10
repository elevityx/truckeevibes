import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('/newsletter/sample page', () => {
  it('renders the seven picks from samplePicks.ts', () => {
    const src = readFileSync(join(import.meta.dirname, 'page.tsx'), 'utf8');
    expect(src).toMatch(/import\s+\{[^}]*SAMPLE_PICKS[^}]*\}\s+from\s+'@\/components\/newsletter\/samplePicks'/);
    expect(src).toMatch(/SAMPLE_PICKS\.map/);
    expect(src).not.toMatch(/title="Craft at the Library/);
  });
});