// AC-SEO-S1-05, AC-SEO-S1-06. BUILD-TIME: run `npm run build` first (CI `web` after build).
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './_testlib.mjs';

const SITE = 'https://truckeevibes.com';
const out = (...s) => join(REPO_ROOT, 'out', ...s);
const html = (rel) => readFileSync(out(rel), 'utf8');

function canon(h) {
  const m = h.match(/<link rel="canonical" href="([^"]+)"/);
  expect(m, 'one canonical').toBeTruthy();
  expect(h.match(/<link rel="canonical"/g)).toHaveLength(1);
  return m[1];
}

function meta(h, prop) {
  const re = new RegExp(`<meta property="${prop}" content="([^"]*)"/`);
  const m = h.match(re);
  return m?.[1];
}

function walkNewsletter(dir, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkNewsletter(p, acc);
    else if (e.name === 'index.html') acc.push(p);
  }
  return acc;
}

describe('AC-SEO-S1-05 exported metadata [build-time]', () => {
  const pages = [
    ['index.html', '/'],
    ['about/index.html', '/about/'],
    ['sources/index.html', '/sources/'],
    ['bot/index.html', '/bot/'],
    ['privacy/index.html', '/privacy/'],
    ['developers/index.html', '/developers/'],
  ];
  for (const [rel, path] of pages) {
    it(`${rel} canonical, og and twitter share card`, () => {
      const h = html(rel);
      const c = canon(h);
      const want = `${SITE}${path}`;
      expect(c).toBe(want);
      expect(meta(h, 'og:url')).toBe(want);
      expect(meta(h, 'og:image')).toBe(`${SITE}/og/site.png`);
      expect(meta(h, 'og:image:width')).toBe('1200');
      expect(meta(h, 'og:image:height')).toBe('630');
      expect(h).toMatch(/<meta name="twitter:card" content="summary_large_image"/);
    });
  }

  it('admin keeps canonical /admin/ and noindex', () => {
    const h = html('admin/index.html');
    expect(canon(h)).toBe(`${SITE}/admin/`);
    expect(h).toMatch(/<meta name="robots" content="noindex/);
  });

  it('newsletter pages have no og:url of the site root', () => {
    const root = out('newsletter');
    expect(existsSync(root), 'out/newsletter/ exists after build').toBe(true);
    const pages = walkNewsletter(root);
    expect(pages.length, 'at least one newsletter index.html checked').toBeGreaterThan(0);
    for (const f of pages) {
      const h = readFileSync(f, 'utf8');
      const og = meta(h, 'og:url');
      if (og) expect(og).not.toBe(`${SITE}/`);
      expect(og).not.toBe('/');
    }
  });
});

describe('AC-SEO-S1-06 home JSON-LD [build-time]', () => {
  it('index has exactly two application/ld+json blocks (WebSite and Organization)', () => {
    const h = html('index.html');
    const blocks = [...h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    expect(blocks).toHaveLength(2);
    const a = JSON.parse(blocks[0][1]);
    const b = JSON.parse(blocks[1][1]);
    const types = [a['@type'], b['@type']].sort();
    expect(types).toEqual(['Organization', 'WebSite']);
    for (const o of [a, b]) {
      if (o['@type'] === 'WebSite') {
        expect(o.url).toBe(`${SITE}/`);
        expect(o.name).toBe('TruckeeVibes');
      }
      if (o['@type'] === 'Organization') {
        expect(o.url).toBe(`${SITE}/`);
        expect(o.logo).toBe(`${SITE}/apple-touch-icon.png`);
      }
    }
  });
});
describe('SEO copy: "events in Truckee" phrase family (#145, 2026-12-06) [build-time]', () => {
  const h = () => html('index.html');
  const plain = (s) => s.replace(/&amp;/g, '&').replace(/&#x27;/g, "'");
  it('home <title>, description, og and twitter carry the new copy', () => {
    const t = plain(h().match(/<title>([^<]*)<\/title>/)[1]);
    expect(t).toBe('Events in Truckee & North Lake Tahoe | TruckeeVibes');
    const d = plain(h().match(/<meta name="description" content="([^"]*)"/)[1]);
    expect(d).toBe("Things to do in Truckee and North Lake Tahoe today, tonight and this weekend. Live music, art, kids' events, outdoors, food and drink. Free, no account.");
    expect(d.length).toBeLessThanOrEqual(160);
    expect(plain(meta(h(), 'og:title'))).toBe(t);
    expect(plain(meta(h(), 'og:description'))).toBe(d);
  });
  it('home h1 is the "Events in Truckee this week/weekend" hook', () => {
    const h1 = plain(h().match(/<h1[^>]*>([^<]*)<\/h1>/)[1]);
    expect(['Events in Truckee this week', 'Events in Truckee this weekend']).toContain(h1);
  });
  it('WebSite JSON-LD carries a description; no page explains how the list is made', () => {
    const blocks = [...h().matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    const w = blocks.find((o) => o['@type'] === 'WebSite');
    expect(w.description).toBe('Events in Truckee and North Lake Tahoe: things to do today, this weekend and this week.');
    expect(w.inLanguage).toBe('en-US');
    expect(w.alternateName).toBe('Truckee Vibes');
    for (const rel of ['index.html', 'about/index.html', 'sources/index.html']) expect(html(rel)).not.toContain('gathered from local calendars');
  });
  it('home is indexable: no robots noindex, self canonical', () => {
    expect(h()).not.toMatch(/<meta name="robots" content="[^"]*noindex/);
    expect(canon(h())).toBe(`${SITE}/`);
  });
});

function walkHtml(dir, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkHtml(p, acc);
    else if (e.name.endsWith('.html')) acc.push(p);
  }
  return acc;
}

describe('SEO S8 A4-2 copy and when pages on the plain build (no events) [build-time]', () => {
  it('no built HTML page says "gathered from local calendars"', () => {
    const files = walkHtml(out());
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toContain('gathered from local calendars');
  });
  // AC-SEO-S8-03/04, the empty-window case (the SEO fixture holds only the indexable case): 0 events at build → noindex, follow,
  // left out of sitemap-pages.xml, and still a self-canonical page with its BreadcrumbList.
  for (const path of ['/this-week/', '/this-weekend/']) {
    it(`${path} with an empty window is noindex, follow and not in sitemap-pages.xml`, () => {
      const h = html(`${path.slice(1)}index.html`);
      expect(h.match(/<meta name="robots" content="([^"]*)"/)?.[1]).toBe('noindex, follow');
      expect(canon(h)).toBe(`${SITE}${path}`);
      expect(h).toContain('"@type":"BreadcrumbList"');
      expect(h).toMatch(/<footer[\s\S]*<p class="small foot-when"><a href="\/this-week\/">This week<\/a> · <a href="\/this-weekend\/">This weekend<\/a><\/p>/);
      expect(readFileSync(out('sitemap-pages.xml'), 'utf8')).not.toContain(`${SITE}${path}`);
    });
  }
});
