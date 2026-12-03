import { existsSync, readFileSync } from 'node:fs';
import { EMPTY_MANIFEST, parseManifest, type Manifest } from '../../../scripts/lib/manifest';

export function readManifest(path = '.build/event-pages.json'): Manifest {
  try {
    if (!existsSync(path)) return EMPTY_MANIFEST;
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const { builtAt: _builtAt, ...envelope } = raw as Record<string, unknown>;
      return parseManifest(envelope);
    }
    return parseManifest(raw);
  } catch {
    return EMPTY_MANIFEST;
  }
}