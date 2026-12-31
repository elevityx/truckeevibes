import { publicEnv, supabaseConfigured } from '@/config/public-env';
import { getSupabase } from '@/lib/supabase/client';
import { toDataError } from './errors';

/** Relative object key under the public event-media bucket (validated in SQL and again here). */
const EVENT_MEDIA_PATH = /^v1\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png)$/i;

export interface EventMediaItem {
  path: string;
  width: number;
  height: number;
  alt: string | null;
  /** Built only from NEXT_PUBLIC_SUPABASE_URL plus a validated path. */
  src: string;
}

interface RawItem {
  path?: unknown;
  width?: unknown;
  height?: unknown;
  alt?: unknown;
}

/** Map the public_event_media RPC envelope to safe display rows. */
export function mapEventMediaResponse(raw: unknown): EventMediaItem[] {
  if (typeof raw !== 'object' || raw === null || !('items' in raw)) return [];
  const items = (raw as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  const out: EventMediaItem[] = [];
  for (const row of items) {
    if (out.length >= 3) break;
    const r = row as RawItem;
    const path = typeof r.path === 'string' ? r.path : '';
    const src = eventMediaObjectUrl(publicEnv.supabaseUrl, path);
    if (!src) continue;
    const width = typeof r.width === 'number' && Number.isFinite(r.width) ? Math.round(r.width) : 0;
    const height = typeof r.height === 'number' && Number.isFinite(r.height) ? Math.round(r.height) : 0;
    if (width < 1 || height < 1 || width > 16_000 || height > 16_777_216) continue;
    const alt = r.alt === null || r.alt === undefined ? null : typeof r.alt === 'string' && r.alt.length <= 160 ? r.alt : null;
    out.push({ path, width, height, alt, src });
  }
  return out;
}

/** Fail-closed URL for a moderated derivative in the event-media bucket. */
export function eventMediaObjectUrl(supabaseUrl: string, path: string): string | null {
  if (!EVENT_MEDIA_PATH.test(path)) return null;
  let base: string;
  try {
    const u = new URL(supabaseUrl);
    if (u.protocol !== 'https:') return null;
    base = u.origin;
  } catch {
    return null;
  }
  return `${base}/storage/v1/object/public/event-media/${path}`;
}

const cache = new Map<string, Promise<EventMediaItem[]>>();

/** Lazy read for one published event; list views must not call this per row. */
export async function fetchEventMedia(eventId: string): Promise<EventMediaItem[]> {
  if (!supabaseConfigured()) return [];
  let pending = cache.get(eventId);
  if (!pending) {
    pending = (async () => {
      const { data, error } = await getSupabase().rpc('public_event_media', { p_event_id: eventId });
      if (error) throw error;
      return mapEventMediaResponse(data);
    })().catch((e) => {
      cache.delete(eventId);
      throw toDataError(e);
    });
    cache.set(eventId, pending);
  }
  return pending;
}