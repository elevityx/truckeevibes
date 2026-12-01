import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const SENTENCE =
  'This source raised more review cards than its weekly limit two weeks in a row. It is still being read; if the cards are noise, change its trust on the Sources tab.';

describe('Coverage Gaps #71 source_budget queue copy', () => {
  it('QueueTab shows the alert-only sentence and not link-only demotion copy', () => {
    const src = readFileSync(join(ROOT, 'src/components/admin/QueueTab.tsx'), 'utf8');
    expect(src).toContain(SENTENCE);
    expect(src).not.toContain('link-only until you review');
  });
});