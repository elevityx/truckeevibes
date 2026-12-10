import { getSupabase } from '@/lib/supabase/client';
import { toDataError } from './errors';
import { mapEvent, type EventRow } from './mapEvent';
import type { VibeEvent } from './types';
import { listSourcesPublic } from './sources';
import { afterEvent, allEventRows, EVENT_ROW_CAP, SITE_EVENT_DAYS, type EventCursor } from './eventWindow';

export { EVENT_ROW_CAP } from './eventWindow';

const RETRY_DAYS = 60;

async function fetchRows(days: number, after?: EventCursor): Promise<EventRow[]> {
  const request = getSupabase().rpc('list_events', { p_days: days });
  const { data, error } = await (after
    ? request.or(afterEvent(after)).order('starts_at').order('id').limit(EVENT_ROW_CAP)
    : request);
  if (error) throw error;
  return Array.isArray(data) ? (data as EventRow[]) : [];
}

/**
 * The full site window pages through every published row. Legacy short-window callers retain their fallback to
 * 60 days and report `truncated`. A window that is already 60 days or less is not retried.
 */
export async function listEventsWithMeta(days: number = SITE_EVENT_DAYS): Promise<{ events: VibeEvent[]; truncated: boolean }> {
  try {
    if (days > 120) {
      const all = await allEventRows(after => fetchRows(days, after));
      return { events: all.map(mapEvent), truncated: false };
    }
    let rows = await fetchRows(days);
    let truncated = false;
    if (rows.length >= EVENT_ROW_CAP) {
      truncated = true;
      console.warn(`list_events hit the ${EVENT_ROW_CAP}-row cap for ${days} days`);
      if (days > RETRY_DAYS) rows = await fetchRows(RETRY_DAYS);
    }
    return { events: rows.map(mapEvent), truncated };
  } catch (e) {
    throw toDataError(e);
  }
}

export async function listEvents(days: number = SITE_EVENT_DAYS): Promise<VibeEvent[]> {
  return (await listEventsWithMeta(days)).events;
}

/** The public source list (name, homepage, status). */
export const listSources = listSourcesPublic;
