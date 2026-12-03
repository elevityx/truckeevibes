import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Snapshot } from '../../src/components/list/snapshot';
import { SITE } from '../../src/lib/seo/meta';
import { pageFamilies, sitemapIndex, urlset } from '../../src/lib/seo/sitemap';
import type { Manifest } from '../lib/manifest';

const MAX_URLS = 50_000;
const MAX_BYTES = 50 * 1024 * 1024;

export function writeSitemaps(outDir: string, snapshot: Snapshot, manifest: Manifest, builtAtMs: number): number {
  const { pages, events } = pageFamilies(snapshot, manifest, builtAtMs);
  const pagesXml = urlset(pages);
  const eventsXml = urlset(events);
  const indexXml = sitemapIndex([`${SITE}/sitemap-pages.xml`, `${SITE}/sitemap-events.xml`]);

  for (const [name, xml, count] of [
    ['sitemap-pages.xml', pagesXml, pages.length] as const,
    ['sitemap-events.xml', eventsXml, events.length] as const,
  ]) {
    if (count > MAX_URLS) {
      console.error(`post:export: ${name} has ${count} URLs (max ${MAX_URLS})`);
      return 1;
    }
    const bytes = Buffer.byteLength(xml, 'utf8');
    if (bytes > MAX_BYTES) {
      console.error(`post:export: ${name} is ${bytes} bytes (max ${MAX_BYTES})`);
      return 1;
    }
    writeFileSync(join(outDir, name), xml);
  }
  writeFileSync(join(outDir, 'sitemap.xml'), indexXml);
  return 0;
}