// AC-SEO-S3-06 … AC-SEO-S3-13. Run via `npm run test:seo` (fixture build).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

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
const eventBlock = (h) => ldBlocks(h).find((b) => b['@type'] === 'Event');

const WITH_EVENT = new Set([
  'example-free-show-aa0001', 'example-paid-night-aa0002', 'example-winter-fest-aa0003', 'example-time-tbd-aa0004',
  'example-script-aa0010', 'example-no-area-aa0011', 'example-july-show-aa0012',
  ...Array.from({ length: 11 }, (_, i) => `example-filler-aa00${String(13 + i).padStart(2, '0')}`),
  'example-all-ages-aa0023', 'example-cancelled-aa0102', 'example-market-days-aa0104',
]);

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function decodeHtmlEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function h1Text(h) {
  const m = h.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  return m ? decodeHtmlEntities(m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()) : '';
}

function whenLine(h) {
  return h.match(/class="ep-when"[^>]*>([^<]+)/)?.[1]?.trim() ?? '';
}

function dateChipParts(h) {
  const block = h.match(/class="dchip[^"]*"[^>]*>([\s\S]*?)<\/span>\s*<\/span>/);
  const mo = h.match(/class="dchip[^"]*"[\s\S]*?<span class="mo">([^<]+)</)?.[1];
  const dd = h.match(/class="dchip[^"]*"[\s\S]*?<span class="dd">([^<]+)</)?.[1];
  return { mo, dd, block };
}

function hasFact(h, label) {
  return new RegExp(`<dt>${label}</dt>`).test(h);
}

function whereText(h) {
  const m = h.match(/<dt>Where<\/dt>\s*<dd>([\s\S]*?)<\/dd>/);
  return m ? decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : '';
}

function epActs(h) {
  return h.match(/class="ep-acts"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '';
}

function monthDayFromIsoStart(start) {
  const m = String(start).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return { mo: MONTHS[Number(m[2]) - 1], dd: String(Number(m[3])) };
}

function normPlaceText(s) {
  return decodeHtmlEntities(String(s)).replace(/\u2028/g, ' ').replace(/\s+/g, ' ').trim();
}

function fixtureRoutes() {
  const raw = execFileSync('npx', ['tsx', join(REPO, 'scripts/seo-fixture-routes.ts')], {
    cwd: REPO,
    encoding: 'utf8',
  });
  return JSON.parse(raw);
}

test('AC-SEO-S3-06 routes, redirects, and build counts', () => {
  for (const slug of FIXTURE_SLUGS) {
    assert.ok(existsSync(join(ROOT, 'e', slug, 'index.html')), slug);
  }
  for (const slug of ['example-missing-aa0300', 'example-old-name-aa0201']) {
    assert.ok(!existsSync(join(ROOT, 'e', slug, 'index.html')));
  }
  const redirects = readFileSync(join(ROOT, '_redirects'), 'utf8');
  assert.equal(redirects, '/e/example-old-name-aa0201/ /e/example-free-show-aa0001/ 301\n');
  const { warnings } = fixtureRoutes();
  assert.equal(warnings.upcomingMissing, 1);
  assert.equal(warnings.badSlug, 0);
  assert.equal(warnings.redirectDropped, 1);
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
  for (const slug of FIXTURE_SLUGS) {
    const blocks = ldBlocks(html(slug));
    assert.ok(blocks.some((b) => b['@type'] === 'BreadcrumbList'), slug);
    const hasEvent = blocks.some((b) => b['@type'] === 'Event');
    assert.equal(hasEvent, WITH_EVENT.has(slug), slug);
  }
  const f10 = html('example-script-aa0010');
  const f10Blocks = [...f10.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  for (const m of f10Blocks) assert.doesNotMatch(m[1], /<\/script>/);
  const ev = f10Blocks.map((m) => JSON.parse(m[1])).find((b) => b['@type'] === 'Event');
  assert.equal(ev.name, 'Example </script><script>alert(1)</script> & Night');
  assert.equal(ev.location.name, 'Example \u2028 Bar & Grill </script>');
});

test('AC-SEO-S3-10 visible match on Event JSON-LD pages', () => {
  for (const slug of FIXTURE_SLUGS) {
    if (!WITH_EVENT.has(slug)) continue;
    const h = html(slug);
    const ev = eventBlock(h);
    assert.ok(ev, slug);
    assert.equal(ev.name, h1Text(h), slug);
    const when = whenLine(h);
    const dateOnly = when.includes('All day') || when.includes('Time not listed');
    const start = ev.startDate;
    if (dateOnly) assert.match(start, /^\d{4}-\d{2}-\d{2}$/, slug);
    else assert.match(start, /T\d{2}:\d{2}:\d{2}/, slug);
    const chip = dateChipParts(h);
    const fromStart = monthDayFromIsoStart(start);
    assert.equal(fromStart?.mo, chip.mo, slug);
    assert.equal(fromStart?.dd, chip.dd, slug);
    const where = normPlaceText(whereText(h));
    const loc = ev.location;
    if (loc?.name) assert.ok(where.includes(normPlaceText(loc.name)), slug);
    const addr = loc?.address;
    if (addr?.streetAddress) assert.ok(where.includes(normPlaceText(addr.streetAddress.split(',')[0].trim())), slug);
    if (addr?.addressLocality) assert.ok(where.includes(normPlaceText(addr.addressLocality)), slug);
    const offerUrl = ev.offers?.url;
    if (offerUrl) {
      assert.match(h, new RegExp(`href="${offerUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`), slug);
    }
  }
});

test('AC-SEO-S3-11 facts and actions matrix', () => {
  const h7 = html('example-online-talk-aa0007');
  assert.ok(!hasFact(h7, 'Where'), 'F7 Where');

  for (const slug of ['example-no-area-aa0011', 'example-market-days-aa0104']) {
    assert.ok(!hasFact(html(slug), 'Area'), slug);
  }

  const m4Acts = epActs(html('example-market-days-aa0104'));
  assert.doesNotMatch(m4Acts, />Tickets</);

  const f1 = html('example-free-show-aa0001');
  const f1Acts = epActs(f1);
  for (const label of ['More info', 'Add to calendar', 'Tickets', 'Directions', 'Share']) {
    assert.match(f1Acts, new RegExp(label), 'F1 ' + label);
  }
  assert.match(f1Acts, /example\.org/);

  const f2Acts = epActs(html('example-paid-night-aa0002'));
  assert.doesNotMatch(f2Acts, />\s*Tickets\s*<\/a>/);

  const m2Acts = epActs(html('example-cancelled-aa0102'));
  assert.match(m2Acts, /More info/);
  assert.match(m2Acts, /Share/);
  assert.doesNotMatch(m2Acts, /Add to calendar|Directions|Tickets/);

  for (const slug of ['example-ended-show-aa0101', 'example-cancelled-old-aa0103', 'example-craft-fair-aa0105']) {
    assert.equal(epActs(html(slug)), '', slug);
  }

  for (const slug of FIXTURE_SLUGS) {
    const acts = epActs(html(slug));
    for (const m of acts.matchAll(/<a\s+([^>]+)>([\s\S]*?)<\/a>/g)) {
      const attrs = m[1];
      const text = m[2].replace(/<[^>]+>/g, '');
      if (!/More info|Tickets/.test(text)) continue;
      assert.match(attrs, /rel="nofollow noopener"/, `${slug}: ${text.trim()}`);
      assert.doesNotMatch(attrs, /ugc|noreferrer/, `${slug}: ${text.trim()}`);
    }
  }

  const m1 = html('example-ended-show-aa0101');
  assert.match(m1, /class="ep-banner"[\s\S]*href="\/music\/"/);

  for (const slug of ['example-ended-show-aa0101', 'example-craft-fair-aa0105']) {
    assert.match(html(slug), /Coming up instead/, slug);
  }
});

test('AC-SEO-S3-12 one embedded startsAt per page', () => {
  for (const slug of FIXTURE_SLUGS) {
    const h = html(slug);
    const n = (h.match(/startsAt/g) ?? []).length;
    assert.ok(n <= 1, `${slug}: ${n} startsAt`);
    assert.doesNotMatch(h, /\/data\/events\.json/);
  }
});

test('AC-SEO-S3-13 liveness at build', () => {
  const { states } = fixtureRoutes();
  assert.equal(states['example-winter-fest-aa0003'], 'upcoming');
  assert.equal(states['example-market-days-aa0104'], 'upcoming');
  assert.equal(states['example-craft-fair-aa0105'], 'ended');

  const f3 = html('example-winter-fest-aa0003');
  const m4 = html('example-market-days-aa0104');
  const m5 = html('example-craft-fair-aa0105');
  assert.ok(!robots(f3)?.startsWith('noindex'), 'F3 indexed');
  assert.ok(!robots(m4)?.startsWith('noindex'), 'M4 indexed');
  assert.match(robots(m5) ?? '', /^noindex, follow$/, 'M5 noindex');
});