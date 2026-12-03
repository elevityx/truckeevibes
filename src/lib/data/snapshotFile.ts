// Build/server only: reads the snapshot that scripts/build-snapshot.ts wrote. Never import this from a client component.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSnapshot, type Snapshot } from '@/components/list/snapshot';
import type { VibeEvent } from './types';

export const SNAPSHOT_PATH = 'public/data/events.json';

const KEYS: (keyof VibeEvent)[] = [
  'id', 'slug', 'title', 'summary', 'startsAt', 'endsAt', 'allDay', 'startDate', 'endDate', 'timeKnown', 'venue', 'address', 'town',
  'area', 'lat', 'lng', 'categories', 'priceKind', 'priceMin', 'priceMax', 'age', 'featured', 'url', 'ticketUrl', 'sources',
];

/** Copy exactly the VibeEvent keys, so nothing else in the file can reach the page. */
function pickVibeEvent(e: VibeEvent): VibeEvent {
  const out: Record<string, unknown> = {};
  for (const k of KEYS) out[k] = e[k];
  return out as unknown as VibeEvent;
}

/** The build snapshot, parsed and field-whitelisted. A missing file gives the empty snapshot; a file that exists but is not valid JSON
 *  or has no `events` array throws (SEO A2-5: fail closed, so the build stops instead of shipping empty pages). */
export function readBuildSnapshot(path: string = join(process.cwd(), SNAPSHOT_PATH)): Snapshot {
  if (!existsSync(path)) return { builtAt: null, events: [], sources: [] };
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { events?: unknown }).events)) {
    throw new Error(`readBuildSnapshot: ${path} is not a snapshot`);
  }
  const s = parseSnapshot(raw);
  return { builtAt: s.builtAt, events: s.events.map(pickVibeEvent), sources: s.sources };
}
