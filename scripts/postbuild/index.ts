import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseManifest } from '../lib/manifest';
import { parseSnapshot } from '../../src/components/list/snapshot';
import { eventRoutes, PLACEHOLDER_SLUG } from '../../src/lib/seo/routes';
import { writeRedirects } from './redirects';
import { writeSitemaps } from './sitemaps';
import { stripEventPrefetchPayloads } from './stripEventPrefetch';

const OUT = 'out';
const SNAP = 'public/data/events.json';
const MAN = '.build/event-pages.json';
const BUILD_INFO = 'public/build-info.json';

function main(): number {
  if (!existsSync(OUT)) {
    console.error('post:export: out/ missing; run next build first');
    return 1;
  }
  let snap;
  let man;
  try {
    snap = parseSnapshot(JSON.parse(readFileSync(SNAP, 'utf8')) as unknown);
    const raw = JSON.parse(readFileSync(MAN, 'utf8')) as Record<string, unknown>;
    const gone = Array.isArray(raw.gone) ? (raw.gone as string[]) : [];
  delete raw.builtAt;
    delete raw.gone;
    man = { ...parseManifest(raw), gone };
  } catch (e) {
    console.error(`post:export: ${e instanceof Error ? e.message : 'read failed'}`);
    return 1;
  }
  const builtAtMs = Date.parse(snap.builtAt ?? new Date().toISOString());
  const { redirects, warnings } = eventRoutes(snap, man, builtAtMs);
  console.log(
    `post:export: upcomingMissing ${warnings.upcomingMissing} badSlug ${warnings.badSlug} redirectDropped ${warnings.redirectDropped}`,
  );
  // A2-5 fail closed: the export must hold at least as many event pages as the snapshot counted (build-info.json), and the
  // empty-database placeholder only when that count is zero. Otherwise every indexed /e/ URL would 404 after the deploy.
  let eventPages: number;
  try {
    const info = JSON.parse(readFileSync(BUILD_INFO, 'utf8')) as { eventPages?: unknown };
    if (typeof info.eventPages !== 'number' || !Number.isInteger(info.eventPages) || info.eventPages < 0) throw new Error('bad eventPages');
    eventPages = info.eventPages;
  } catch (e) {
    console.error(`post:export: ${BUILD_INFO} unreadable (${e instanceof Error ? e.message : 'error'})`);
    return 1;
  }
  const eDir = join(OUT, 'e');
  const dirs = existsSync(eDir) ? readdirSync(eDir).filter((d) => existsSync(join(eDir, d, 'index.html'))) : [];
  const built = dirs.filter((d) => d !== PLACEHOLDER_SLUG).length;
  if (built < eventPages) {
    console.error(`post:export: ${built} event pages in out/e, build-info says ${eventPages}`);
    return 1;
  }
  if (eventPages > 0 && dirs.includes(PLACEHOLDER_SLUG)) {
    console.error(`post:export: placeholder out/e/${PLACEHOLDER_SLUG}/ emitted although build-info says ${eventPages} event pages`);
    return 1;
  }
  writeRedirects({ merge: redirects, gone: man.gone ?? [] }, OUT);
  const stripped = stripEventPrefetchPayloads(OUT);
  if (stripped > 0) console.log(`post:export: stripped ${stripped} event prefetch txt`);
  const site = writeSitemaps(OUT, snap, man, builtAtMs);
  if (site !== 0) return site;
  return 0;
}

process.exitCode = main();