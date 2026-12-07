import { REGION_TZ } from '@/lib/filters/predicates';
import { wallClock } from '@/lib/time/pacific';

export type NightDay = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export const NIGHT_DAYS: readonly NightDay[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const NIGHT_DAY_LABEL: Record<NightDay, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };

export interface RegularNight {
  weekday: NightDay; start: string | null; end: string | null; label: string; detail: string | null;
  venue: string; town: string; area: string; hostUrl: string;
}

const PACIFIC_DAY: readonly NightDay[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function pacificNightDay(now: number): NightDay {
  return PACIFIC_DAY[wallClock(now, REGION_TZ).weekday];
}

function clock12(hh: number, mm: number): string {
  const h = hh % 12 || 12;
  const ampm = hh < 12 ? 'am' : 'pm';
  return mm ? `${h}:${String(mm).padStart(2, '0')} ${ampm}` : `${h} ${ampm}`;
}

function parseHm(s: string): { h: number; m: number } {
  const [h, m] = s.split(':').map(Number);
  return { h, m };
}

export function nightTime(start: string | null, end: string | null): string {
  if (!start) return '';
  const s = parseHm(start);
  const sStr = clock12(s.h, s.m);
  if (!end) return `from ${sStr}`;
  const e = parseHm(end);
  const eStr = clock12(e.h, e.m);
  const sHalf = s.h < 12;
  const eHalf = e.h < 12;
  if (sHalf === eHalf) {
    const sCore = sStr.replace(/ am| pm/, '');
    const eCore = eStr.replace(/ am| pm/, '');
    if (sCore === eCore.split(' ')[0]) return `${sCore}–${eStr}`;
    if (s.m === 0 && s.h !== 0) return `${sStr.replace(/ am| pm/, '')}–${eStr}`;
    return `${sStr}–${eStr}`;
  }
  return `${sStr}–${eStr}`;
}

const DAY_ORDER = Object.fromEntries(NIGHT_DAYS.map((d, i) => [d, i])) as Record<NightDay, number>;

export function orderNights(rows: readonly RegularNight[]): RegularNight[] {
  return [...rows].sort((a, b) => {
    const dw = DAY_ORDER[a.weekday] - DAY_ORDER[b.weekday];
    if (dw !== 0) return dw;
    const st = (a.start ?? '').localeCompare(b.start ?? '');
    if (st !== 0) return st;
    const v = a.venue.localeCompare(b.venue);
    if (v !== 0) return v;
    return a.label.localeCompare(b.label);
  });
}

export function visibleNights(rows: readonly RegularNight[], areas: readonly string[]): RegularNight[] {
  if (!areas.length) return [...rows];
  const set = new Set(areas);
  return rows.filter((r) => set.has(r.area));
}