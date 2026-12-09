import { readBuildSnapshot } from '@/lib/data/snapshotFile';
import { readManifest } from '@/lib/data/manifestFile';
import { eventRoutes } from './routes';

let cache: (ReturnType<typeof eventRoutes> & { builtAtMs: number; sourceHomes: Map<string, string> }) | null = null;

export function loadEventBuild() {
  if (!cache) {
    const snap = readBuildSnapshot();
    const man = readManifest();
    const builtAtMs = Date.parse(snap.builtAt ?? new Date().toISOString());
    const table = eventRoutes(snap, man, builtAtMs);
    const gone = new Set(man.gone ?? []);
    for (const slug of gone) table.routes.delete(slug);
    // Spec_SEO A5-1: source name → homepageUrl, for the Event block's organizer url.
    const sourceHomes = new Map(snap.sources.map((x) => [x.name, x.homepageUrl] as const));
    cache = { ...table, builtAtMs, sourceHomes };
  }
  return cache;
}