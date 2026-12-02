// After `next build`, put FRAGMENT_BOOT as the first child of `<head>` on newsletter pages (AC-N1-42).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const src = readFileSync(join(root, 'src/lib/newsletter/fragmentBoot.ts'), 'utf8');
const m = src.match(/export const FRAGMENT_BOOT =\n  "([^"]+)";/);
if (!m) throw new Error('FRAGMENT_BOOT not found');
const boot = m[1];
const tag = `<script id="nl-fragment-boot">${boot}</script>`;

for (const slug of ['confirm', 'manage', 'unsubscribed']) {
  const path = join(root, 'out', 'newsletter', slug, 'index.html');
  let html = readFileSync(path, 'utf8');
  html = html.replace(/<script id="nl-fragment-boot">[\s\S]*?<\/script>/g, '');
  if (!html.includes('id="nl-fragment-boot"')) {
    html = html.replace(/<head([^>]*)>/, `<head$1>${tag}`);
  }
  writeFileSync(path, html);
}