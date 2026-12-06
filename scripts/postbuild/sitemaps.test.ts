import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The sitemap protocol caps one file at 50,000 URLs (AC: post:export exits 1 above it, writes nothing for that family).
const fam = vi.hoisted(() => ({ pages: [] as string[], events: [] as string[] }));
vi.mock('../../src/lib/seo/sitemap', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/seo/sitemap')>()),
  pageFamilies: () => fam,
}));

import { writeSitemaps } from './sitemaps';

const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://truckeevibes.com/e/example-${i}-aa0000/`);
const dirs: string[] = [];
const out = () => {
  const d = mkdtempSync(join(tmpdir(), 'tv-sitemaps-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('AC-SEO-S6 sitemap size guard', () => {
  it('50,000 URLs pass and write all three files', () => {
    fam.pages = urls(1);
    fam.events = urls(50_000);
    const d = out();
    expect(writeSitemaps(d, {} as never, {} as never, 0)).toBe(0);
    for (const f of ['sitemap.xml', 'sitemap-pages.xml', 'sitemap-events.xml']) expect(existsSync(join(d, f)), f).toBe(true);
  });

  it('50,001 URLs exit 1 and write neither the events file nor the index', () => {
    fam.pages = urls(1);
    fam.events = urls(50_001);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const d = out();
    expect(writeSitemaps(d, {} as never, {} as never, 0)).toBe(1);
    expect(err).toHaveBeenCalledWith(expect.stringContaining('sitemap-events.xml has 50001 URLs'));
    expect(existsSync(join(d, 'sitemap-events.xml'))).toBe(false);
    expect(existsSync(join(d, 'sitemap.xml'))).toBe(false);
  });
});
