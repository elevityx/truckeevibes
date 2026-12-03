import type { ListDef } from '@/lib/lists';
import { LISTS, rowList } from '@/lib/lists';
import { interval, REGION_TZ } from '@/lib/filters/predicates';
import { localDate } from '@/lib/time/pacific';
import type { AreaDef } from '@/lib/areas';
import { areaDef } from '@/lib/areas';
import type { EventRoute } from './routes';

/** Why a related row is offered: same venue, same Pacific day in the same area, or next on this event's first list. */
export type RelatedWhy = 'venue' | 'day' | 'list';

export function related(
  r: EventRoute,
  all: Map<string, EventRoute>,
  builtAtMs: number,
): { rows: EventRoute[]; why: RelatedWhy[]; list: ListDef | null; area: AreaDef | null } {
  const tz = REGION_TZ;
  const e = r.event;
  const [selfStart] = interval(e, tz);
  const minStart = Math.max(selfStart, builtAtMs);
  const selfDay = e.allDay && e.startDate ? e.startDate : localDate(selfStart, tz);

  const upcoming = [...all.values()].filter((x) => x.state === 'upcoming' && x.slug !== r.slug);
  const seen = new Set<string>();
  const out: EventRoute[] = [];
  const why: RelatedWhy[] = [];

  const pick = (cands: EventRoute[], limit: number, kind: RelatedWhy) => {
    const sorted = cands
      .filter((x) => !seen.has(x.slug))
      .sort((a, b) => Date.parse(a.event.startsAt) - Date.parse(b.event.startsAt));
    for (const x of sorted) {
      if (out.length >= 6 || limit <= 0) break;
      seen.add(x.slug);
      out.push(x);
      why.push(kind);
      limit--;
    }
  };

  if (e.venue) {
    pick(
      upcoming.filter((x) => x.event.venue === e.venue),
      2,
      'venue',
    );
  }

  if (e.area) {
    pick(
      upcoming.filter((x) => {
        if (!x.event.area || x.event.area !== e.area) return false;
        const day = x.event.allDay && x.event.startDate ? x.event.startDate : localDate(interval(x.event, tz)[0], tz);
        return day === selfDay;
      }),
      2,
      'day',
    );
  }

  const listSlug = rowList(e, 'all');
  const list = listSlug ? (LISTS.find((l) => l.slug === listSlug) ?? null) : null;
  if (list) {
    pick(
      upcoming.filter((x) => {
        const ls = rowList(x.event, 'all');
        if (ls !== list.slug) return false;
        return interval(x.event, tz)[0] >= minStart;
      }),
      6 - out.length,
      'list',
    );
  }

  const area = e.area ? areaDef(e.area) : null;
  return { rows: out.slice(0, 6), why: why.slice(0, 6), list, area };
}