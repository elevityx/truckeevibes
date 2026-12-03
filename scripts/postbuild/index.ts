import { existsSync, readFileSync } from 'node:fs';
import { parseManifest } from '../lib/manifest';
import { parseSnapshot } from '../../src/components/list/snapshot';
import { eventRoutes } from '../../src/lib/seo/routes';
import { writeRedirects } from './redirects';
import { stripEventPrefetchPayloads } from './stripEventPrefetch';

const OUT = 'out';
const SNAP = 'public/data/events.json';
const MAN = '.build/event-pages.json';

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
    const { builtAt: _builtAt, ...envelope } = raw;
    man = parseManifest(envelope);
  } catch (e) {
    console.error(`post:export: ${e instanceof Error ? e.message : 'read failed'}`);
    return 1;
  }
  const builtAtMs = Date.parse(snap.builtAt ?? new Date().toISOString());
  const { redirects, warnings } = eventRoutes(snap, man, builtAtMs);
  console.log(
    `post:export: upcomingMissing ${warnings.upcomingMissing} badSlug ${warnings.badSlug} redirectDropped ${warnings.redirectDropped}`,
  );
  writeRedirects(redirects, OUT);
  const stripped = stripEventPrefetchPayloads(OUT);
  if (stripped > 0) console.log(`post:export: stripped ${stripped} event prefetch txt`);
  return 0;
}

process.exitCode = main();