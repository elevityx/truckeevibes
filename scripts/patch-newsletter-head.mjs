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
  const headOpen = html.match(/<head([^>]*)>/i);
  if (!headOpen) throw new Error(`missing <head> in ${path}`);
  if (html.includes('id="nl-fragment-boot"')) throw new Error(`boot marker without head injection in ${path}`);
  const replaced = html.replace(/<head([^>]*)>/i, `<head$1>${tag}`);
  if (replaced === html) throw new Error(`could not inject boot script into ${path}`);
  writeFileSync(path, replaced);
}