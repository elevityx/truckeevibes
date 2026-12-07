// Amendment 8.6 / 10: fixture build with one gone slug — no out/e page, _redirects lines, /removed/ noindex.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = 'out';
const GONE = 'example-takedown-gone-aa0999';
const LIVE = 'example-free-show-aa0001';

test('#216 gone fixture build output', () => {
  assert.ok(existsSync(join(ROOT, 'e', LIVE, 'index.html')), 'non-gone fixture page is built');
  assert.ok(!existsSync(join(ROOT, 'e', GONE, 'index.html')), 'no static page for gone slug');
  const redirects = readFileSync(join(ROOT, '_redirects'), 'utf8');
  assert.match(redirects, new RegExp(`/e/${GONE}/ /removed/ 302`));
  assert.match(redirects, new RegExp(`/e/${GONE} /removed/ 302`));
  const goneIdx = redirects.indexOf(`/e/${GONE}/`);
  const mergeIdx = redirects.indexOf('/e/loser-');
  if (mergeIdx >= 0) {
    assert.ok(goneIdx >= 0 && goneIdx < mergeIdx, 'gone redirect lines precede merge redirects');
  }
  const sitemap = readFileSync(join(ROOT, 'sitemap-pages.xml'), 'utf8');
  assert.doesNotMatch(sitemap, /\/removed\//);
  const removed = readFileSync(join(ROOT, 'removed', 'index.html'), 'utf8');
  assert.match(removed, /name="robots" content="noindex, follow"/);
});