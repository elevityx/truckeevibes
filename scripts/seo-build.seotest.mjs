// AC-SEO-S3-06 … AC-SEO-S3-13. Run via `npm run test:seo` (fixture build).
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const SITE = 'https://truckeevibes.com';
const ROOT = 'out';

const FIXTURE_SLUGS = [
  'example-free-show-aa0001', 'example-paid-night-aa0002', 'example-winter-fest-aa0003', 'example-time-tbd-aa0004',
  'example-members-aa0005', 'example-no-school-aa0006', 'example-online-talk-aa0007', 'example-venue-only-aa0008',
  'example-long-class-aa0009', 'example-script-aa0010', 'example-no-area-aa0011', 'example-july-show-aa0012',
  ...Array.from({ length: 10 }, (_, i) => `example-filler-aa00${String(13 + i).padStart(2, '0')}`),
  'example-all-ages-aa0023',
  'example-ended-show-aa0101', 'example-cancelled-aa0102', 'example-cancelled-old-aa0103',
  'example-market-days-aa0104', 'example-craft-fair-aa0105',
];

const html = (slug) => readFileSync(join(ROOT, 'e', slug, 'index.html'), 'utf8');
const canon = (h) => {
  const m = h.match(/<link rel="canonical" href="([^"]+)"/);
  assert.ok(m, 'canonical');
  return m[1];
};
const robots = (h) => h.match(/<meta name="robots" content="([^"]+)"/)?.[1];
const ldBlocks = (h) => [...h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

test('AC-SEO-S3-06 routes, redirects, and build counts', () => {
  for (const slug of FIXTURE_SLUGS) {
    assert.ok(existsSync(join(ROOT, 'e', slug, 'index.html')), slug);
  }
  for (const slug of ['example-missing-aa0300', 'example-old-name-aa0201']) {
    assert.ok(!existsSync(join(ROOT, 'e', slug, 'index.html')));
  }
  const redirects = readFileSync(join(ROOT, '_redirects'), 'utf8');
  assert.equal(redirects, '/e/example-old-name-aa0201/ /e/example-free-show-aa0001/ 301\n');
});

test('AC-SEO-S3-07 noindex matrix', () => {
  const noindex = ['example-ended-show-aa0101', 'example-cancelled-old-aa0103', 'example-craft-fair-aa0105'];
  for (const slug of noindex) {
    assert.match(robots(html(slug)) ?? '', /^noindex, follow$/);
  }
  for (const slug of FIXTURE_SLUGS.filter((s) => !noindex.includes(s))) {
    const r = robots(html(slug));
    assert.ok(!r || !r.startsWith('noindex'), slug);
  }
  const nf = readFileSync(join(ROOT, '404.html'), 'utf8');
  assert.match(nf, /<meta name="robots" content="noindex, nofollow"/);
});

test('AC-SEO-S3-08 metadata on event pages', () => {
  for (const slug of FIXTURE_SLUGS) {
    const h = html(slug);
    const titles = [...h.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)];
    assert.equal(titles.length, 1, slug);
    const path = `/e/${slug}/`;
    assert.equal(canon(h), `${SITE}${path}`);
    assert.equal(h.match(/property="og:url" content="([^"]+)"/)?.[1], `${SITE}${path}`);
    assert.match(h, /property="og:image" content="https:\/\/truckeevibes\.com\/og\/site\.png"/);
    assert.match(h, /<meta name="twitter:card" content="summary_large_image"/);
    assert.doesNotMatch(canon(h), /\?/);
  }
});

test('AC-SEO-S3-09 JSON-LD presence', () => {
  const withEvent = new Set([
    'example-free-show-aa0001', 'example-paid-night-aa0002', 'example-winter-fest-aa0003', 'example-time-tbd-aa0004',
    'example-script-aa0010', 'example-no-area-aa0011', 'example-july-show-aa0012',
    ...Array.from({ length: 11 }, (_, i) => `example-filler-aa00${String(13 + i).padStart(2, '0')}`),
    'example-all-ages-aa0023', 'example-cancelled-aa0102', 'example-market-days-aa0104',
  ]);
  for (const slug of FIXTURE_SLUGS) {
    const blocks = ldBlocks(html(slug));
    assert.ok(blocks.some((b) => b['@type'] === 'BreadcrumbList'), slug);
    const hasEvent = blocks.some((b) => b['@type'] === 'Event');
    assert.equal(hasEvent, withEvent.has(slug), slug);
  }
  const f10 = html('example-script-aa0010');
  const f10Blocks = [...f10.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  for (const m of f10Blocks) assert.doesNotMatch(m[1], /<\/script>/);
  const ev = f10Blocks.map((m) => JSON.parse(m[1])).find((b) => b['@type'] === 'Event');
  assert.equal(ev.name, 'Example </script><script>alert(1)</script> & Night');
  assert.equal(ev.location.name, 'Example \u2028 Bar & Grill </script>');
});

test('AC-SEO-S3-12 one embedded startsAt per page', () => {
  for (const slug of FIXTURE_SLUGS) {
    const h = html(slug);
    const n = (h.match(/startsAt/g) ?? []).length;
    assert.ok(n <= 1, `${slug}: ${n} startsAt`);
    assert.doesNotMatch(h, /\/data\/events\.json/);
  }
});