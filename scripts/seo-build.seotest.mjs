// AC-SEO-S3-06 … AC-SEO-S3-13. Run via `npm run test:seo` (fixture build).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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
  return h.match(/class="[^"]*\bep-acts\b[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '';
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
  // A2-8: the counts come from the build's own log line. post:export is idempotent on a finished out/ (it rewrites _redirects
  // and strips nothing new), so the test runs the real script and reads the line it prints.
  const r = spawnSync(join(REPO, 'node_modules/.bin/tsx'), [join(REPO, 'scripts/postbuild/index.ts')], { cwd: REPO, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const line = r.stdout.split('\n').find((l) => l.startsWith('post:export: upcomingMissing'));
  assert.equal(line, 'post:export: upcomingMissing 1 badSlug 0 redirectDropped 1');
  // No page for the dropped redirect (its target was never built), the missing upcoming slug, or the placeholder.
  const built = readdirSync(join(ROOT, 'e')).filter((d) => existsSync(join(ROOT, 'e', d, 'index.html'))).sort();
  assert.deepEqual(built, [...FIXTURE_SLUGS].sort());
  for (const slug of ['example-old-gone-aa0202', 'example-not-built-aa0299', 'none-000000']) assert.ok(!built.includes(slug), slug);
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

test('AC-SEO-A5-04 recommended Event fields from facts we hold', () => {
  for (const slug of FIXTURE_SLUGS) {
    if (!WITH_EVENT.has(slug)) continue;
    const ev = eventBlock(html(slug));
    assert.deepEqual(ev.image, ['https://truckeevibes.com/og/site.png'], slug);
    // The fixture's only source ("Example Source A") is not a host source: no organizer (fail closed).
    assert.equal(ev.organizer, undefined, slug);
    for (const k of ['performer', 'availability', 'eventAttendanceMode', 'previousStartDate']) {
      assert.equal(ev[k], undefined, `${slug} ${k}`);
      assert.equal(ev.offers?.[k], undefined, `${slug} offers.${k}`);
    }
  }
  const h2 = html('example-paid-night-aa0002');
  const f2 = eventBlock(h2);
  assert.deepEqual(f2.offers, { '@type': 'Offer', price: 15, priceCurrency: 'USD', url: 'https://example.org/tickets/2' });
  assert.match(h2, /href="https:\/\/example\.org\/tickets\/2"/);
  assert.equal(f2.endDate, undefined, 'F2 start time only: no endDate');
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
  assert.match(m1, /class="ep-banner[^"]*"[\s\S]*href="\/music\/"/);

  for (const slug of ['example-ended-show-aa0101', 'example-craft-fair-aa0105']) {
    assert.match(html(slug), /Coming up instead/, slug);
  }
});

test('AC-SEO-S3-12 one embedded startsAt per page', () => {
  // A2-8: exactly one on every page whose island carries the row (Add to calendar, upcoming pages); none on the others
  // (cancelled pages keep only the Share island, which gets { slug, title }; ended pages have no island).
  let withIsland = 0;
  for (const slug of FIXTURE_SLUGS) {
    const h = html(slug);
    const n = (h.match(/startsAt/g) ?? []).length;
    const island = />Add to calendar</.test(epActs(h));
    if (island) withIsland++;
    assert.equal(n, island ? 1 : 0, `${slug}: ${n} startsAt`);
    assert.doesNotMatch(h, /\/data\/events\.json/);
  }
  assert.ok(withIsland >= 20, `${withIsland} pages with the calendar island`);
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
// Amendment 2 (A2-3, A2-4): the page follows the approved mockup's structure.
const factsBlock = (h) => h.match(/<dl class="[^"]*\bep-facts\b[^"]*">([\s\S]*?)<\/dl>/)?.[1] ?? '';
const factValue = (h, label) => {
  const m = factsBlock(h).match(new RegExp(`<dt>${label}</dt><dd[^>]*>([\\s\\S]*?)</dd>`));
  return m ? decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : null;
};
const chips = (h) => (h.match(/class="ep-chips"[^>]*>([\s\S]*?)<\/div>/)?.[1].match(/class="dchip x2"/g) ?? []).length;
const aside = (h) => h.match(/<aside[\s\S]*?<\/aside>/)?.[0] ?? '';

test('A2-4 price and ages rows only when known', () => {
  const f1 = html('example-free-show-aa0001');
  assert.equal(factValue(f1, 'Price'), 'Free');
  assert.equal(factValue(f1, 'Ages'), null, 'F1 age unknown: no Ages row');
  const f4 = html('example-time-tbd-aa0004');
  assert.equal(factValue(f4, 'Price'), null, 'F4 price unknown: no Price row');
  assert.equal(factValue(html('example-paid-night-aa0002'), 'Ages'), '21+');
  assert.equal(factValue(html('example-all-ages-aa0023'), 'Ages'), 'All ages');
  for (const slug of FIXTURE_SLUGS) {
    const h = html(slug);
    assert.doesNotMatch(h, /Not listed\./, slug);
    assert.doesNotMatch(h, /Not listed\. Check the organizer/, slug);
  }
});

test('A2-3 head, facts card, actions, breadcrumb and related follow the mockup', () => {
  const f1 = html('example-free-show-aa0001');
  // Breadcrumb: Home › Music › title, separators drawn between items (A3-1: one shared .crumb class with the list and area pages).
  const crumb = f1.match(/<ol class="crumb">([\s\S]*?)<\/ol>/)?.[1] ?? '';
  assert.deepEqual([...crumb.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1].replace(/<[^>]+>/g, '')), ['Home', 'Music', 'Example Free Show']);
  // One date chip for a one-day event; two (start and end) for multi-day runs.
  assert.equal(chips(f1), 1, 'F1 one chip');
  assert.equal(chips(html('example-winter-fest-aa0003')), 2, 'F3 two chips');
  assert.equal(chips(html('example-market-days-aa0104')), 2, 'M4 two chips');
  assert.equal(chips(html('example-long-class-aa0009')), 2, 'F9 two chips');
  // The h1 carries the page title class; the summary is body text, not .small.
  assert.match(f1, /<h1 class="[^"]*\bep-title\b[^"]*">Example Free Show<\/h1>/);
  assert.match(f1, /<p class="ep-sum[^"]*">Synthetic summary/);
  // Facts: a card with the Lists chip (icon + name) linking to the list.
  assert.match(f1, /<dl class="kv ep-facts">/);
  assert.match(factsBlock(f1), /<a class="ep-lchip" href="\/music\/"><span class="ep-lchip-in"><span class="ink-music"[^>]*><svg[\s\S]*?<\/svg><\/span>Music<\/span><\/a>/);
  // Actions: primary full width, Add to calendar / Tickets / Directions two-up, Share full width, then the text link.
  const acts = epActs(f1);
  assert.match(acts, /^<a class="btn ep-primary"[^>]*>[\s\S]*More info at example\.org<\/a><button[^>]*>[\s\S]*Add to calendar<\/button><a class="btn ghost"[^>]*>[\s\S]*Tickets<\/a><a class="btn ghost"[^>]*>[\s\S]*Directions<\/a><button[^>]*class="btn share[^"]*"/);
  assert.match(f1, /<p class="elinks ep-links"><a[^>]*>Google Calendar<\/a><\/p>/);
  // Related: a rule heading, one row card per event with its kind label, and the list count.
  const a = aside(f1);
  assert.match(a, /<h2 id="ep-related-h" class="gh ep-rel-h">More like this<\/h2>/);
  const kinds = [...a.matchAll(/<span class="ep-why">([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(kinds, ['Same place', 'Same place', 'Same day, same area', 'Next in Music']);
  assert.equal((a.match(/<a class="ep-rrow" href="\/e\/[a-z0-9-]+\/">/g) ?? []).length, 4);
  assert.match(a, /<span class="ep-rmeta meta">Sat Dec 5 · 11 am · Truckee<\/span>/);
  assert.match(a, />See all Music \(2\)<\/a>/);
  assert.match(a, />Everything in Truckee<\/a>/);
});

test('A2-3 banners: cancelled in danger, ended neutral, both above the head', () => {
  assert.match(html('example-cancelled-aa0102'), /<p class="ep-banner cancel">Cancelled\. This date is not happening\./);
  assert.match(html('example-ended-show-aa0101'), /<p class="ep-banner ended">This event has ended\./);
  assert.match(html('example-cancelled-aa0102'), /<span class="tg cx">Cancelled<\/span>/);
});

// ---- S5 · list + area pages (SEO fixture: outdoors and kids have 0 events; only Truckee has >= 10) ----
const S5_LISTS = [
  ['art', 'Art around Truckee', 'Gallery nights, theater, film and classes where you make something. The facts, and a link to the organizer.'],
  ['music', 'Music around Truckee', 'Live sets, open mics and bluegrass nights, with the facts and a link to the organizer.'],
  ['21-plus', '21+ around Truckee', 'Shows and nights out that card at the door. Only events the organizer lists as 21 and over.'],
  ['kids', "Kids' events around Truckee", 'Storytimes, camps and things made for kids. Tagged only when the organizer says so.'],
  ['family', 'Family friendly around Truckee', 'Things the whole family can do together. Nothing here is listed as adults only.'],
  ['outdoors', 'Outdoors around Truckee', 'Trail days, races, paddles and ski events around the lake and the summit.'],
  ['food-drink', 'Food & drink around Truckee', 'Tastings, brunches, trivia nights and pints with a cause, at local spots.'],
];
const S5_AREAS = [
  ['truckee', 'Truckee', 'Downtown Truckee, the river corridor and the neighborhoods around them.'],
  ['donner-lake', 'Donner Lake', 'Donner Lake and Donner Summit.'],
  ['tahoe-city-west-shore', 'Tahoe City & West Shore', 'Tahoe City and the West Shore down to Homewood.'],
  ['olympic-valley-northstar', 'Olympic Valley & Northstar', 'Palisades Tahoe, Olympic Valley and Northstar.'],
  ['kings-beach-north-shore', 'Kings Beach & North Shore', 'Kings Beach, Tahoe Vista and Carnelian Bay.'],
  ['incline-crystal-bay', 'Incline & Crystal Bay', 'Incline Village and Crystal Bay on the Nevada side of the North Shore.'],
  ['reno-carson', 'Reno & Carson', 'Reno and Carson City, worth the drive.'],
];
const S5_PAGES = [
  ...S5_LISTS.map(([slug, h1, lede]) => ({ path: `/${slug}/`, h1, lede, area: false })),
  ...S5_AREAS.map(([slug, label, intro]) => ({ path: `/area/${slug}/`, h1: `Events in ${label}`, lede: intro, area: true })),
];
const page = (path) => readFileSync(join(ROOT, path.slice(1), 'index.html'), 'utf8');
const NOINDEX_S5 = new Set(['/outdoors/', '/kids/', ...S5_AREAS.filter(([s]) => s !== 'truckee').map(([s]) => `/area/${s}/`)]);

test('AC-SEO-S5-02 list and area pages: files, robots, h1, lede, meta, breadcrumb, no Event/ItemList', () => {
  const titles = new Set();
  const descs = new Set();
  for (const p of S5_PAGES) {
    assert.ok(existsSync(join(ROOT, p.path.slice(1), 'index.html')), p.path);
    const h = page(p.path);
    const text = decodeHtmlEntities(h);
    // robots: noindex, follow exactly on the thin pages; the rest carry no robots noindex
    if (NOINDEX_S5.has(p.path)) assert.equal(robots(h), 'noindex, follow', p.path);
    else assert.ok(!(robots(h) ?? '').startsWith('noindex'), p.path);
    // one h1 with the list title / Events in {label}, and the lede or intro
    assert.equal([...h.matchAll(/<h1[^>]*>/g)].length, 1, p.path);
    assert.equal(h1Text(h), p.h1, p.path);
    assert.ok(text.includes(p.lede), `${p.path} lede`);
    // unique title and description
    const title = decodeHtmlEntities(h.match(/<title>([^<]*)<\/title>/)?.[1] ?? '');
    const desc = decodeHtmlEntities(h.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '');
    assert.ok(title && !titles.has(title), `${p.path} unique title "${title}"`);
    assert.ok(desc && !descs.has(desc), `${p.path} unique description`);
    titles.add(title);
    descs.add(desc);
    // self canonical, og:url, og:image, summary_large_image
    assert.equal(canon(h), `${SITE}${p.path}`, p.path);
    assert.equal(h.match(/property="og:url" content="([^"]+)"/)?.[1], `${SITE}${p.path}`, p.path);
    assert.match(h, /property="og:image" content="https:\/\/truckeevibes\.com\/og\/site\.png"/);
    assert.match(h, /<meta name="twitter:card" content="summary_large_image"/);
    // JSON-LD: a BreadcrumbList (Home > label), no Event, no ItemList
    const blocks = ldBlocks(h);
    const crumb = blocks.find((b) => b['@type'] === 'BreadcrumbList');
    assert.ok(crumb, `${p.path} breadcrumb`);
    assert.equal(crumb.itemListElement.length, 2, p.path);
    assert.deepEqual(crumb.itemListElement[0], { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` });
    assert.equal(crumb.itemListElement[1].position, 2);
    assert.ok(!blocks.some((b) => b['@type'] === 'Event' || b['@type'] === 'ItemList'), p.path);
    if (p.area) {
      for (const s of ['Events in Truckee this week', 'Events in Truckee this weekend', 'in the next 7 days']) assert.ok(!text.includes(s), `${p.path}: ${s}`);
      const eyebrow = text.match(/<p class="eyebrow">([\s\S]*?)<\/p>/)?.[1].replace(/<[^>]+>/g, '|') ?? '';
      assert.match(eyebrow, /A list · /, p.path);
    }
  }
  assert.equal(titles.size, 14);
});

test('AC-SEO-S5-03 route pages carry no other list lede or area intro (ghosts only on /)', () => {
  const art = S5_LISTS.find(([s]) => s === 'art')[2];
  assert.ok(!decodeHtmlEntities(page('/music/')).includes(art));
  assert.ok(decodeHtmlEntities(page('/')).includes(art));
  for (const p of S5_PAGES) {
    const text = decodeHtmlEntities(page(p.path));
    for (const o of S5_PAGES) if (o !== p && o.lede !== p.lede) assert.ok(!text.includes(o.lede), `${p.path} has ${o.path}'s lede`);
  }
});

// Amendment 3 (Review_SEO_S5_Grok): the visible crumb, the footer columns, singular counts, no day filler on area pages.
const visibleCrumb = (h) => {
  const m = h.match(/<nav([^>]*aria-label="Breadcrumb"[^>]*)><ol class="crumb">([\s\S]*?)<\/ol><\/nav>/);
  if (!m) return null;
  return {
    attrs: m[1],
    items: [...m[2].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((x) => ({
      text: decodeHtmlEntities(x[1].replace(/<[^>]+>/g, '')),
      href: x[1].match(/href="([^"]*)"/)?.[1] ?? null,
    })),
  };
};

test('A3-1 list and area pages: a visible Home › {label} crumb above the hero, matching the BreadcrumbList', () => {
  for (const [path, label] of [['/music/', 'Music'], ['/area/truckee/', 'Truckee'], ['/food-drink/', 'Food & drink'], ['/area/reno-carson/', 'Reno & Carson']]) {
    const h = page(path);
    const c = visibleCrumb(h);
    assert.ok(c, `${path} crumb`);
    assert.doesNotMatch(c.attrs, /aria-hidden/, path);
    assert.deepEqual(c.items, [{ text: 'Home', href: '/' }, { text: label, href: null }], path);
    assert.ok(h.indexOf('aria-label="Breadcrumb"') < h.indexOf('class="hero-sec"'), `${path}: crumb above the hero`);
    const ld = ldBlocks(h).find((b) => b['@type'] === 'BreadcrumbList');
    assert.deepEqual(ld.itemListElement.map((i) => i.name), c.items.map((i) => i.text), path);
  }
  assert.equal(visibleCrumb(page('/')), null, 'home has no crumb');
});

test('A3-2 footer: headed Lists and Areas columns on every page', () => {
  for (const path of ['/', '/music/', '/area/truckee/']) {
    const nav = page(path).match(/<nav[^>]*aria-label="Lists and areas"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? '';
    const col = (name) => [...(nav.match(new RegExp(`<h2 class="foot-h">${name}</h2><ul>([\\s\\S]*?)</ul>`))?.[1] ?? '').matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual(col('Lists'), S5_LISTS.map(([s]) => `/${s}/`), `${path} Lists`);
    assert.deepEqual(col('Areas'), S5_AREAS.map(([s]) => `/area/${s}/`), `${path} Areas`);
  }
});

test('A3-4 one upcoming event is singular in the description', () => {
  const desc = decodeHtmlEntities(page('/area/incline-crystal-bay/').match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '');
  assert.match(desc, / 1 upcoming event through /);
  assert.doesNotMatch(desc, /1 upcoming events/);
});

test('A3-5/A3-7 area pages: no empty-day filler and no tile marked as the current page', () => {
  for (const [slug] of S5_AREAS) {
    const h = page(`/area/${slug}/`);
    assert.ok(!h.includes('Nothing listed yet. Organizers:'), `${slug}: day filler`);
    const nav = h.match(/<nav[^>]*aria-label="Lists"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? '';
    assert.ok(nav && !nav.includes('aria-current'), `${slug}: aria-current`);
  }
});

// ---- S6 · generated sitemaps (SEO fixture) ----
const sitemapLocs = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

function builtIndexablePages() {
  const skip = (p) => p.startsWith('/admin/') || p.startsWith('/newsletter/') || p.startsWith('/data/') || p.includes('_next');
  const pages = [];
  function walk(dir, urlPath) {
    const idx = join(dir, 'index.html');
    if (existsSync(idx) && urlPath !== '404.html') {
      const path = urlPath ? `/${urlPath}/` : '/';
      if (!skip(path)) {
        const h = readFileSync(idx, 'utf8');
        if (!robots(h)?.startsWith('noindex')) pages.push(path);
      }
    }
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      walk(join(dir, ent.name), urlPath ? `${urlPath}/${ent.name}` : ent.name);
    }
  }
  walk(ROOT, '');
  return pages.sort();
}

test('AC-SEO-S6-02 sitemap URLs match built indexable HTML (both directions)', () => {
  assert.ok(existsSync(join(ROOT, 'sitemap.xml')), 'sitemap index');
  const indexLocs = sitemapLocs(readFileSync(join(ROOT, 'sitemap.xml'), 'utf8'));
  assert.deepEqual(indexLocs, [`${SITE}/sitemap-pages.xml`, `${SITE}/sitemap-events.xml`]);
  const pageLocs = sitemapLocs(readFileSync(join(ROOT, 'sitemap-pages.xml'), 'utf8'));
  const eventLocs = sitemapLocs(readFileSync(join(ROOT, 'sitemap-events.xml'), 'utf8'));
  const sitemapPaths = new Set([...pageLocs, ...eventLocs].map((u) => u.slice(SITE.length)));
  for (const url of [...pageLocs, ...eventLocs]) {
    const path = url.slice(SITE.length);
    const htmlPath = path === '/' ? join(ROOT, 'index.html') : join(ROOT, path.slice(1), 'index.html');
    assert.ok(existsSync(htmlPath), `${path} html`);
    const h = readFileSync(htmlPath, 'utf8');
    assert.ok(!robots(h)?.startsWith('noindex'), `${path} noindex`);
  }
  const built = builtIndexablePages();
  assert.equal(sitemapPaths.size, pageLocs.length + eventLocs.length);
  for (const path of built) {
    assert.ok(sitemapPaths.has(path), `built ${path} missing from sitemap`);
  }
  for (const path of sitemapPaths) {
    assert.ok(built.includes(path), `sitemap ${path} not built indexable`);
  }
  for (const slug of ['example-ended-show-aa0101', 'example-cancelled-old-aa0103', 'example-craft-fair-aa0105', 'none-000000']) {
    assert.ok(!eventLocs.includes(`${SITE}/e/${slug}/`), slug);
  }
  assert.ok(eventLocs.includes(`${SITE}/e/example-cancelled-aa0102/`), 'M2');
  assert.ok(eventLocs.includes(`${SITE}/e/example-market-days-aa0104/`), 'M4');
  assert.ok(!pageLocs.includes(`${SITE}/outdoors/`));
  assert.ok(!pageLocs.includes(`${SITE}/kids/`));
  for (const path of NOINDEX_S5) {
    assert.ok(!pageLocs.includes(`${SITE}${path}`), path);
  }
});

// ---- S8 · when pages (SEO fixture) ----
test('AC-SEO-S8-03 when pages: files, meta, breadcrumb, robots, embedded rows', () => {
  const { when: whenMeta } = fixtureRoutes();
  const titles = new Set();
  const descs = new Set();
  for (const w of whenMeta) {
    assert.ok(existsSync(join(ROOT, w.path.slice(1), 'index.html')), w.path);
    const h = page(w.path);
    const text = decodeHtmlEntities(h);
    assert.equal([...h.matchAll(/<h1[^>]*>/g)].length, 1, w.path);
    const h1 = w.page === 'this-week' ? 'Truckee events this week' : 'Truckee events this weekend';
    assert.equal(h1Text(h), h1, w.path);
    assert.ok(text.includes(w.lede), `${w.path} lede`);
    const title = decodeHtmlEntities(h.match(/<title>([^<]*)<\/title>/)?.[1] ?? '');
    const desc = decodeHtmlEntities(h.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '');
    assert.equal(title, w.title, w.path);
    assert.equal(desc, w.description, w.path);
    assert.ok(title && !titles.has(title), w.path);
    assert.ok(desc && !descs.has(desc), w.path);
    titles.add(title);
    descs.add(desc);
    assert.equal(canon(h), `${SITE}${w.path}`, w.path);
    assert.equal(h.match(/property="og:url" content="([^"]+)"/)?.[1], `${SITE}${w.path}`, w.path);
    assert.match(h, /property="og:image" content="https:\/\/truckeevibes\.com\/og\/site\.png"/);
    assert.match(h, /<meta name="twitter:card" content="summary_large_image"/);
    const blocks = ldBlocks(h);
    const crumb = blocks.find((b) => b['@type'] === 'BreadcrumbList');
    assert.ok(crumb, w.path);
    assert.equal(crumb.itemListElement.length, 2, w.path);
    assert.ok(!blocks.some((b) => b['@type'] === 'Event' || b['@type'] === 'ItemList'), w.path);
    if (w.indexable) assert.ok(!(robots(h) ?? '').startsWith('noindex'), w.path);
    else assert.equal(robots(h), 'noindex, follow', w.path);
    const drows = (h.match(/class="drow/g) ?? []).length;
    assert.equal(drows, w.rows, `${w.path} embedded rows`);
  }
});

test('AC-SEO-S8-04 when pages in sitemap-pages.xml match indexability', () => {
  const { when: whenMeta } = fixtureRoutes();
  const pageLocs = sitemapLocs(readFileSync(join(ROOT, 'sitemap-pages.xml'), 'utf8'));
  for (const w of whenMeta) {
    const url = `${SITE}${w.path}`;
  if (w.indexable) assert.ok(pageLocs.includes(url), w.path);
    else assert.ok(!pageLocs.includes(url), w.path);
  }
});
