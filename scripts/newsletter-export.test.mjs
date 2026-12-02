// AC-N1-42 fragment boot in exported HTML [build-time: needs `npm run build`]
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './_testlib.mjs';
import { FRAGMENT_BOOT } from '../src/lib/newsletter/fragmentBoot.ts';

const p = (...s) => join(REPO_ROOT, ...s);

function bootScriptBody(html) {
  const m = html.match(/<script id="nl-fragment-boot">([\s\S]*?)<\/script>/);
  return m ? m[1].trim() : null;
}

function scriptsBeforeNlBoot(html) {
  const head = html.match(/<head[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
  const idx = head.indexOf('<script id="nl-fragment-boot"');
  if (idx < 0) return 999;
  return (head.slice(0, idx).match(/<script/gi) ?? []).length;
}

describe('AC-N1-42 newsletter export fragment boot', () => {
  for (const slug of ['confirm', 'manage', 'unsubscribed']) {
    it(`out/newsletter/${slug}/index.html boots with FRAGMENT_BOOT first script`, () => {
      const f = p('out', 'newsletter', slug, 'index.html');
      expect(existsSync(f)).toBe(true);
      const html = readFileSync(f, 'utf8');
      expect(scriptsBeforeNlBoot(html)).toBe(0);
      expect(bootScriptBody(html)).toBe(FRAGMENT_BOOT);
    });
  }
});