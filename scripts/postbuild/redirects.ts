import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

const MAX = 2000;

export interface WriteRedirectsInput {
  merge: readonly { from: string; to: string }[];
  gone: readonly string[];
}

export function writeRedirects(input: WriteRedirectsInput, outDir: string): void {
  const removed = join(outDir, 'removed', 'index.html');
  if (input.gone.length > 0 && !existsSync(removed)) {
    console.error(`post:export: redirect target missing ${removed}`);
    process.exit(1);
  }
  for (const r of input.merge) {
    const dest = join(outDir, 'e', r.to, 'index.html');
    if (!existsSync(dest)) {
      console.error(`post:export: redirect target missing ${dest}`);
      process.exit(1);
    }
  }
  const lines: string[] = [];
  for (const slug of [...input.gone].sort()) {
    lines.push(`/e/${slug}/ /removed/ 301`);
    lines.push(`/e/${slug} /removed/ 301`);
  }
  for (const r of [...input.merge].sort((a, b) => a.from.localeCompare(b.from))) {
    lines.push(`/e/${r.from}/ /e/${r.to}/ 301`);
  }
  if (lines.length > MAX) {
    console.error(`post:export: ${lines.length} redirects exceeds cap ${MAX}`);
    process.exit(1);
  }
  writeFileSync(join(outDir, '_redirects'), `${lines.join('\n')}${lines.length ? '\n' : ''}`);
}