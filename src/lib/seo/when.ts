import { REGION_TZ, whenWindow } from '@/lib/filters/predicates';
import { addDays, localDate, monthDay } from '@/lib/time/pacific';

export type WhenPage = 'this-week' | 'this-weekend';

export const WHEN_PAGES: readonly {
  slug: WhenPage;
  path: string;
  when: '7d' | 'weekend';
  h1: string;
  titleLead: string;
  descLead: string;
}[] = [
  {
    slug: 'this-week',
    path: '/this-week/',
    when: '7d',
    h1: 'Truckee events this week',
    titleLead: 'Events in Truckee this week',
    descLead: 'Things to do in Truckee and North Lake Tahoe this week',
  },
  {
    slug: 'this-weekend',
    path: '/this-weekend/',
    when: 'weekend',
    h1: 'Truckee events this weekend',
    titleLead: 'Events in Truckee this weekend',
    descLead: 'Things to do in Truckee and North Lake Tahoe this weekend',
  },
];

const EN_DASH = '\u2013';

export function whenDef(p: WhenPage) {
  const d = WHEN_PAGES.find((x) => x.slug === p);
  if (!d) throw new RangeError(`when: bad page ${p}`);
  return d;
}

/** [firstDay, lastDay] as Pacific YYYY-MM-DD. this-week: today..today+6. this-weekend: Friday..Sunday of whenWindow('weekend', now). */
export function whenDays(p: WhenPage, now: number, tz: string = REGION_TZ): [string, string] {
  if (p === 'this-week') {
    const today = localDate(now, tz);
    return [today, addDays(today, 6)];
  }
  const [ws] = whenWindow('weekend', now, tz);
  const fri = localDate(ws, tz);
  return [fri, addDays(fri, 2)];
}

/** "Dec 6–12" | "Dec 31–Jan 6": monthDay(first) + en dash + (same month ? day : monthDay(last)). Pure string parts, no Intl. */
export function rangeLabel(first: string, last: string): string {
  const f = monthDay(first);
  if (first.slice(0, 7) === last.slice(0, 7)) {
    return `${f}${EN_DASH}${Number(last.slice(8, 10))}`;
  }
  return `${f}${EN_DASH}${monthDay(last)}`;
}

export function whenTitle(p: WhenPage, now: number, tz: string = REGION_TZ): string {
  const def = whenDef(p);
  const [a, b] = whenDays(p, now, tz);
  return `${def.titleLead} (${rangeLabel(a, b)}) | TruckeeVibes`;
}

export function whenDescription(p: WhenPage, n: number, now: number, tz: string = REGION_TZ): string {
  const def = whenDef(p);
  const [a, b] = whenDays(p, now, tz);
  const range = rangeLabel(a, b);
  if (n === 0) return `${def.descLead}, ${range}. Free, no account.`;
  const word = n === 1 ? '1 event' : `${n} events`;
  return `${def.descLead}, ${range}: ${word}. Free, no account.`;
}

export function whenLede(p: WhenPage, now: number, tz: string = REGION_TZ): string {
  const [a, b] = whenDays(p, now, tz);
  return `${rangeLabel(a, b)} in Truckee, Donner Lake, Tahoe City, Olympic Valley, Kings Beach and Incline Village.`;
}