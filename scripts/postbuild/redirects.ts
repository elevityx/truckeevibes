import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

const MAX = 2000;

export function writeRedirects(redirects: readonly { from: string; to: string }[], outDir: string): void {
  if (redirects.length > MAX) {
    console.error(`post:export: ${redirects.length} redirects exceeds cap ${MAX}`);
    process.exit(1);
  }
  for (const r of redirects) {
    const dest = join(outDir, 'e', r.to, 'index.html');
    if (!existsSync(dest)) {
      console.error(`post:export: redirect target missing ${dest}`);
      process.exit(1);
    }
  }
  const lines = [...redirects]
    .sort((a, b) => a.from.localeCompare(b.from))
    .map((r) => `/e/${r.from}/ /e/${r.to}/ 301`);
  writeFileSync(join(outDir, '_redirects'), `${lines.join('\n')}${lines.length ? '\n' : ''}`);
}