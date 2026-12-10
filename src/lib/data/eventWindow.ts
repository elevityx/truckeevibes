import type { EventRow } from './mapEvent';

/** Published dates may already be on hand even when their calendar month was never requested. */
export const SITE_EVENT_DAYS = 366;
export const EVENT_ROW_CAP = 2000;

export type EventCursor = Pick<EventRow, 'starts_at' | 'id'>;

/** PostgREST keyset filter matching the SQL order, including events with identical starting times. */
export function afterEvent(cursor: EventCursor): string {
  if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/.test(cursor.starts_at)
      || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(cursor.id)) throw new Error('Invalid event cursor');
  return `starts_at.gt.${cursor.starts_at},and(starts_at.eq.${cursor.starts_at},id.gt.${cursor.id})`;
}

export async function allEventRows(fetchPage: (after?: EventCursor) => Promise<EventRow[]>): Promise<EventRow[]> {
  const byId = new Map<string, EventRow>();
  let after: EventCursor | undefined;
  for (;;) {
    const page = await fetchPage(after);
    for (const event of page) byId.set(event.id, event);
    if (page.length < EVENT_ROW_CAP) return [...byId.values()];
    const last = page[page.length - 1];
    if (after?.starts_at === last.starts_at && after.id === last.id) throw new Error('Event pagination stalled');
    after = last;
  }
}
