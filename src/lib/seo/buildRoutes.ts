import { readBuildSnapshot } from '@/lib/data/snapshotFile';
import { readManifest } from '@/lib/data/manifestFile';
import { eventRoutes } from './routes';

let cache: ReturnType<typeof eventRoutes> & { builtAtMs: number } | null = null;

export function loadEventBuild() {
  if (!cache) {
    const snap = readBuildSnapshot();
    const man = readManifest();
    const builtAtMs = Date.parse(snap.builtAt ?? new Date().toISOString());
    const table = eventRoutes(snap, man, builtAtMs);
    const gone = new Set(man.gone ?? []);
    for (const slug of gone) table.routes.delete(slug);
    cache = { ...table, builtAtMs };
  }
  return cache;
}