import { existsSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/** §7.6.1: drop Next export .txt RSC payloads under out/e/*; static hosting serves index.html only. */
export function stripEventPrefetchPayloads(outDir: string): number {
  const base = join(outDir, 'e');
  if (!existsSync(base)) return 0;
  let removed = 0;
  for (const ent of readdirSync(base, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const dir = join(base, ent.name);
    for (const name of readdirSync(dir)) {
      if (name.endsWith('.txt')) {
        unlinkSync(join(dir, name));
        removed++;
      }
    }
  }
  return removed;
}