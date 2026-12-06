import type { Snapshot } from '@/components/list/snapshot';
import { SITE } from '@/lib/seo/meta';
import type { Manifest } from '../../../scripts/lib/manifest';
import { isIndexableState } from './liveness';
import { STATIC_PAGES, areaRoutes, eventRoutes, listRoutes, whenRoutes } from './routes';

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;').replace(/"/g, '&quot;');
}

export function urlset(paths: string[]): string {
  const body = paths.map((p) => `  <url><loc>${escapeXml(p)}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

export function sitemapIndex(files: string[]): string {
  const body = files.map((f) => `  <sitemap><loc>${escapeXml(f)}</loc></sitemap>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`;
}

export function pageFamilies(
  snapshot: Snapshot,
  manifest: Manifest,
  builtAt: number,
): { pages: string[]; events: string[] } {
  const pages = [...STATIC_PAGES.map((p) => SITE + p)];
  for (const r of listRoutes(snapshot, builtAt)) {
    if (r.indexable) pages.push(SITE + r.path);
  }
  for (const r of areaRoutes(snapshot, builtAt)) {
    if (r.indexable) pages.push(SITE + r.path);
  }
  for (const r of whenRoutes(snapshot, builtAt)) {
    if (r.indexable) pages.push(SITE + r.path);
  }
  pages.sort();

  const events: string[] = [];
  const { routes } = eventRoutes(snapshot, manifest, builtAt);
  for (const route of routes.values()) {
    if (isIndexableState(route.state)) events.push(SITE + `/e/${route.slug}/`);
  }
  events.sort();

  return { pages, events };
}