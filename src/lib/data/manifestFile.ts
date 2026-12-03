import { existsSync, readFileSync } from 'node:fs';
import { EMPTY_MANIFEST, parseManifest, type Manifest } from '../../../scripts/lib/manifest';

export function readManifest(path = '.build/event-pages.json'): Manifest {
  try {
    if (!existsSync(path)) return EMPTY_MANIFEST;
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return parseManifest(raw);
  } catch {
    return EMPTY_MANIFEST;
  }
}