import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSnapshot } from '@/components/list/snapshot';
import { SITE } from '@/lib/seo/meta';
import { parseManifest } from '../../../scripts/lib/manifest';
import { pageFamilies, sitemapIndex, urlset } from './sitemap';

const ROOT = join(import.meta.dirname, '../../..');
const OUT = join(ROOT, 'out');

const snap = parseSnapshot(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/snapshot-seo.json'), 'utf8')));
const man = parseManifest(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/event-pages-seo.json'), 'utf8')));
const at = Date.parse('2026-12-04T18:00:00.000Z');

describe('AC-SEO-S6-01 urlset and sitemapIndex', () => {
  it('XML-escapes & < > \' " in loc', () => {
    const xml = urlset(["https://example.com/a&b", "https://example.com/c<d", "https://example.com/e>f", "https://example.com/g'h", 'https://example.com/i"j']);
    expect(xml).toContain('<loc>https://example.com/a&amp;b</loc>');
    expect(xml).toContain('<loc>https://example.com/c&lt;d</loc>');
    expect(xml).toContain('<loc>https://example.com/e&gt;f</loc>');
    expect(xml).toContain('<loc>https://example.com/g&apos;h</loc>');
    expect(xml).toContain('<loc>https://example.com/i&quot;j</loc>');
  });

  it('emits no lastmod, changefreq or priority', () => {
    const xml = urlset([`${SITE}/`]);
    expect(xml).not.toMatch(/<lastmod>/);
    expect(xml).not.toMatch(/changefreq/);
    expect(xml).not.toMatch(/priority/);
    expect(xml).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
  });

  it('sitemapIndex lists sitemap-pages and sitemap-events', () => {
    const xml = sitemapIndex([`${SITE}/sitemap-pages.xml`, `${SITE}/sitemap-events.xml`]);
    expect(xml).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    expect(xml).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain(`<loc>${SITE}/sitemap-pages.xml</loc>`);
    expect(xml).toContain(`<loc>${SITE}/sitemap-events.xml</loc>`);
    expect(xml).not.toMatch(/<lastmod>/);
  });
});

describe('AC-SEO-S6-01 pageFamilies on SEO fixture', () => {
  const { pages, events } = pageFamilies(snap, man, at);

  it('pages include static routes and indexable list/area routes only', () => {
    for (const path of ['/', '/about/', '/sources/', '/bot/', '/privacy/', '/developers/']) {
      expect(pages).toContain(`${SITE}${path}`);
    }
    expect(pages).not.toContain(`${SITE}/admin/`);
    for (const path of ['/art/', '/music/', '/21-plus/', '/family/', '/food-drink/', '/area/truckee/']) {
      expect(pages).toContain(`${SITE}${path}`);
    }
    for (const path of ['/outdoors/', '/kids/', '/area/donner-lake/']) {
      expect(pages).not.toContain(`${SITE}${path}`);
    }
  });

  it('events include indexable states only (M2, M4); exclude M1, M3, M5 and placeholder', () => {
    expect(events).toContain(`${SITE}/e/example-cancelled-aa0102/`);
    expect(events).toContain(`${SITE}/e/example-market-days-aa0104/`);
    for (const slug of ['example-ended-show-aa0101', 'example-cancelled-old-aa0103', 'example-craft-fair-aa0105', 'none-000000']) {
      expect(events).not.toContain(`${SITE}/e/${slug}/`);
    }
  });
});

describe('AC-SEO-S6-03 sitemaps in out/ [build-time: needs npm run build]', () => {
  const locs = (xml: string) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

  it('out/sitemap.xml is a sitemap index; pages urlset has static routes and not /admin/', () => {
    const indexPath = join(OUT, 'sitemap.xml');
    expect(existsSync(indexPath), 'out/sitemap.xml').toBe(true);
    const index = readFileSync(indexPath, 'utf8');
    expect(index).toContain('<sitemapindex');
    expect(locs(index)).toEqual([`${SITE}/sitemap-pages.xml`, `${SITE}/sitemap-events.xml`]);
    const pages = readFileSync(join(OUT, 'sitemap-pages.xml'), 'utf8');
    for (const path of ['/', '/about/', '/sources/', '/bot/', '/privacy/', '/developers/']) {
      expect(pages).toContain(`<loc>${SITE}${path}</loc>`);
    }
    expect(pages).not.toContain('/admin/');
  });

  it('out/sitemap-events.xml is a valid urlset; empty when the build has no event pages', () => {
    const events = readFileSync(join(OUT, 'sitemap-events.xml'), 'utf8');
    expect(events).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    expect(events).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    // A no-env build has eventPages 0 (empty urlset); a fixture build (test:seo) leaves real pages in out/.
    const info = JSON.parse(readFileSync(join(OUT, 'build-info.json'), 'utf8')) as { eventPages?: number };
    if (!info.eventPages) expect(locs(events)).toEqual([]);
    else for (const u of locs(events)) expect(u).toMatch(new RegExp(`^${SITE}/e/[a-z0-9-]+/$`));
  });

  it('public/sitemap.xml is gone', () => {
    expect(existsSync(join(ROOT, 'public/sitemap.xml'))).toBe(false);
  });
});

describe('AC-SEO-S6-04 IndexNow key [build-time: needs npm run build]', () => {
  it('public and out share a 32-char hex key file named after the key', () => {
    const keys = readdirSync(join(ROOT, 'public')).filter((f) => /^[0-9a-f]{32}\.txt$/.test(f));
    expect(keys.length).toBe(1);
    const key = keys[0]!.slice(0, -4);
    const pub = readFileSync(join(ROOT, 'public', keys[0]!), 'utf8');
    expect(pub).toMatch(/^[0-9a-f]{32}$/);
    expect(pub).toBe(key);
    expect(existsSync(join(OUT, keys[0]!))).toBe(true);
    expect(readFileSync(join(OUT, keys[0]!), 'utf8')).toBe(key);
  });
});