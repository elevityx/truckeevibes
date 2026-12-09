import { existsSync, readFileSync } from 'node:fs';
import { EMPTY_MANIFEST, parseGoneFileList, parseManifest, type Manifest } from '../../../scripts/lib/manifest';

/** The build manifest. A missing file is the empty manifest; a file that exists but does not parse throws (SEO A2-5: fail closed,
 *  so `next build` stops instead of exporting no event pages). */
export function readManifest(path = '.build/event-pages.json'): Manifest {
  if (!existsSync(path)) return EMPTY_MANIFEST;
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const envelope = { ...(raw as Record<string, unknown>) };
    const gone = parseGoneFileList(envelope.gone);
    delete envelope.builtAt;
    delete envelope.gone;
    return { ...parseManifest(envelope), gone };
  }
  return parseManifest(raw);
}
