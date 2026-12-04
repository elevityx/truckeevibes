// Prints fixture route warnings and liveness states for seo-build.seotest.mjs (stdout JSON only).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSnapshot } from '@/components/list/snapshot';
import { parseManifest } from './lib/manifest';
import { eventRoutes } from '@/lib/seo/routes';

const ROOT = join(import.meta.dirname, '..');
const snap = parseSnapshot(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/snapshot-seo.json'), 'utf8')));
const man = parseManifest(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/event-pages-seo.json'), 'utf8')));
const builtAtMs = Date.parse(snap.builtAt ?? '1970-01-01T00:00:00.000Z');
const { routes, warnings } = eventRoutes(snap, man, builtAtMs);

const state = (slug: string) => routes.get(slug)?.state ?? null;

process.stdout.write(
  JSON.stringify({
    warnings,
    states: {
      'example-winter-fest-aa0003': state('example-winter-fest-aa0003'),
      'example-market-days-aa0104': state('example-market-days-aa0104'),
      'example-craft-fair-aa0105': state('example-craft-fair-aa0105'),
    },
  }),
);