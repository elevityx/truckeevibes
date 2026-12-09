// Tracked temp dirs for tests: every dir made through mkTmp is removed when the process exits,
// so a test run leaves nothing behind in the system temp dir. Not a test file itself.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const made = new Set();
let hooked = false;

/** Remove every tracked dir. Safe to call repeatedly. */
export function cleanupTmp() {
  for (const dir of made) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  made.clear();
}

/** mkdtemp under os.tmpdir() that is removed at process exit (and by cleanupTmp). */
export function mkTmp(prefix) {
  if (!hooked) {
    hooked = true;
    process.on('exit', cleanupTmp);
  }
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.add(dir);
  return dir;
}
