// AC-SEO-S3-19. Run via `npm run test:scale` after the 3,000-event build.
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';

const t0 = performance.now();
let count = 0;
function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else count++;
  }
}
walk('out');
const elapsed = performance.now() - t0;

test('AC-SEO-S3-19 out/ file count <= 15,000', () => {
  const buildMs = process.env.SCALE_BUILD_MS;
  if (buildMs) console.log(`build: ${buildMs} ms`);
  console.log(`out/ files: ${count}, walk ${Math.round(elapsed)} ms`);
  assert.ok(count <= 15_000, `${count} files in out/`);
});