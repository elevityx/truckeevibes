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