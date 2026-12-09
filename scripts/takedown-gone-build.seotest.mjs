// Amendment 8.6 / 10 / 12: fixture build with one gone slug — no out/e page, _redirects lines, /removed/ noindex; slug absent from out/ except _redirects.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = 'out';
const GONE = 'example-takedown-gone-aa0999';
const LIVE = 'example-free-show-aa0001';

function walkTextFiles(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walkTextFiles(p, acc);
    else acc.push(p);
  }
  return acc;
}

test('#216 gone fixture build output', () => {
  assert.ok(existsSync(join(ROOT, 'e', LIVE, 'index.html')), 'non-gone fixture page is built');
  assert.ok(!existsSync(join(ROOT, 'e', GONE, 'index.html')), 'no static page for gone slug');
  const redirects = readFileSync(join(ROOT, '_redirects'), 'utf8');
  assert.match(redirects, new RegExp(`/e/${GONE}/ /removed/ 302`));
  assert.match(redirects, new RegExp(`/e/${GONE} /removed/ 302`));
  const goneIdx = redirects.indexOf(`/e/${GONE}/`);
  const mergeIdx = redirects.indexOf('/e/fixture-merge-loser-aa0002/');
  assert.ok(goneIdx >= 0 && goneIdx < mergeIdx, 'gone redirect lines precede merge redirects');
  const sitemap = readFileSync(join(ROOT, 'sitemap-pages.xml'), 'utf8');
  assert.doesNotMatch(sitemap, /\/removed\//);
  const removed = readFileSync(join(ROOT, 'removed', 'index.html'), 'utf8');
  assert.match(removed, /name="robots" content="noindex, follow"/);

  const redirectPath = join(ROOT, '_redirects');
  for (const file of walkTextFiles(ROOT)) {
    if (file === redirectPath) continue;
    const text = readFileSync(file, 'utf8');
    assert.ok(!text.includes(GONE), `gone slug must not appear in ${file.replace(`${ROOT}/`, '')}`);
  }
});