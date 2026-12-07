import { existsSync, readFileSync } from 'node:fs';
import { EMPTY_MANIFEST, parseManifest, type Manifest } from '../../../scripts/lib/manifest';

function readGone(raw: Record<string, unknown>): string[] {
  const gone = raw.gone;
  if (gone === undefined) return [];
  if (!Array.isArray(gone) || !gone.every((s) => typeof s === 'string')) {
    throw new Error('manifest: bad gone array');
  }
  return gone;
}

/** The build manifest. A missing file is the empty manifest; a file that exists but does not parse throws (SEO A2-5: fail closed,
 *  so `next build` stops instead of exporting no event pages). */
export function readManifest(path = '.build/event-pages.json'): Manifest {
  if (!existsSync(path)) return EMPTY_MANIFEST;
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const envelope = { ...(raw as Record<string, unknown>) };
    const gone = readGone(envelope);
    delete envelope.builtAt;
    delete envelope.gone;
    return { ...parseManifest(envelope), gone };
  }
  return parseManifest(raw);
}
