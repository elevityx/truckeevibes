// Private (0700) temp dirs for the curl cookie jar. Removed at process exit, and by cleanupPrivateTmp()
// (the vitest setup calls it after each test file, since workers may end without an exit event).
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const made = new Set<string>();
let hooked = false;

export function cleanupPrivateTmp(): void {
  for (const d of made) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  made.clear();
}

export function mkPrivateTmp(prefix: string): string {
  if (!hooked) {
    hooked = true;
    process.on('exit', cleanupPrivateTmp);
  }
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.add(dir);
  chmodSync(dir, 0o700);
  return dir;
}
