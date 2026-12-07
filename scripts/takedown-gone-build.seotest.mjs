// Amendment 8.6: fixture build with one gone slug — no out/e page, _redirects lines, /removed/ noindex.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = 'out';
const GONE = 'example-takedown-gone-aa0999';

test('#216 gone fixture build output', () => {
  assert.ok(!existsSync(join(ROOT, 'e', GONE, 'index.html')), 'no static page for gone slug');
  const redirects = readFileSync(join(ROOT, '_redirects'), 'utf8');
  assert.match(redirects, new RegExp(`/e/${GONE}/ /removed/ 301`));
  assert.match(redirects, new RegExp(`/e/${GONE} /removed/ 301`));
  const removed = readFileSync(join(ROOT, 'removed', 'index.html'), 'utf8');
  assert.match(removed, /name="robots" content="noindex, follow"/);
});