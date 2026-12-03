// AC-R1b-10: the 700-event HTML budget. Run by `npm run test:budget` after it rebuilds out/ from .build/fixture/snapshot-700.json.
// The .budget.mjs suffix keeps `npm test` from picking it up without that build.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

const html = readFileSync('out/index.html', 'utf8');

test('AC-R1b-10 gzip(out/index.html) <= 102,400 bytes', () => {
  const n = gzipSync(html, { level: 6 }).length;
  console.log(`index.html: ${html.length} bytes, ${n} bytes gzipped`);
  assert.ok(n <= 102_400, `gzipped index.html is ${n} bytes (budget 102,400)`);
});

test('AC-SEO-S3-18 largest out/e/*/index.html <= 40 KiB gzipped', () => {
  let worst = 0;
  let path = '';
  const base = join('out', 'e');
  for (const d of readdirSync(base, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const f = join(base, d.name, 'index.html');
    const n = gzipSync(readFileSync(f, 'utf8'), { level: 6 }).length;
    if (n > worst) {
      worst = n;
      path = f;
    }
  }
  console.log(`largest event page: ${path} ${worst} bytes gzipped`);
  assert.ok(worst <= 40_960, `${path} is ${worst} bytes gzipped`);
});

test('AC-R1b-10 the embedded rows are <= 300', () => {
  // Each embedded event row carries one "startsAt" key in the page's flight data.
  const embedded = (html.match(/startsAt/g) ?? []).length;
  const rendered = (html.match(/class="drow"/g) ?? []).length;
  console.log(`embedded rows: ${embedded}, rendered rows: ${rendered}`);
  assert.ok(embedded > 0, 'no rows embedded: was the 700-event fixture used?');
  assert.ok(embedded <= 300, `${embedded} rows embedded`);
  assert.ok(rendered <= 300, `${rendered} rows rendered`);
});

test('AC-SEO-S5-07 out/music/ and out/area/truckee/: <= 100 KiB gzipped and <= 300 embedded rows', () => {
  for (const f of ['out/music/index.html', 'out/area/truckee/index.html']) {
    const h = readFileSync(f, 'utf8');
    const n = gzipSync(h, { level: 6 }).length;
    const embedded = (h.match(/startsAt/g) ?? []).length;
    const rendered = (h.match(/class="drow[ "]/g) ?? []).length;
    console.log(`${f}: ${n} bytes gzipped, embedded rows: ${embedded}, rendered rows: ${rendered}`);
    assert.ok(n <= 102_400, `${f} is ${n} bytes gzipped (budget 102,400)`);
    assert.ok(embedded > 0, `${f}: no rows embedded`);
    assert.ok(embedded <= 300, `${f}: ${embedded} rows embedded`);
    assert.ok(rendered <= 300, `${f}: ${rendered} rows rendered`);
  }
});
