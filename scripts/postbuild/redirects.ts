import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateGoneSlugList } from '../lib/manifest';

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
  const gone = validateGoneSlugList(input.gone, 'post:export');
  const lines: string[] = [];
  const sorted = [...gone].sort();
  let stalePages = 0;
  for (const slug of sorted) {
    if (existsSync(join(outDir, 'e', slug, 'index.html'))) stalePages++;
  }
  if (stalePages > 0) {
    console.error(`post:export: gone slug still has a static page (count ${stalePages})`);
    process.exit(1);
  }
  for (const slug of sorted) {
    lines.push(`/e/${slug}/ /removed/ 302`);
    lines.push(`/e/${slug} /removed/ 302`);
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