// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSnapshot } from '@/components/list/snapshot';
import { REGION_TZ } from '@/lib/filters/predicates';
import { toUtc } from '@/lib/time/pacific';
import { matchesWhen } from '@/lib/filters/predicates';
import { isOnAt } from './liveness';
import { whenRoutes } from './routes';
import { rangeLabel, whenDays, whenDescription, whenTitle } from './when';

const ROOT = join(import.meta.dirname, '../../..');
const snap = parseSnapshot(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/snapshot-seo.json'), 'utf8')));

function pt(ymd: string, hm: string): number {
  const r = toUtc(ymd, hm, REGION_TZ);
  if (r === 'dst_gap') throw new Error('dst gap');
  return Date.parse(r);
}

function words(s: string): number {
  return s.split(/\s+/).filter(Boolean).length;
}

describe('AC-SEO-S8-01 whenDays and rangeLabel', () => {
  const origTz = process.env.TZ;
  let localeSpy: { mockRestore(): void } | undefined;
  const RealDTF = Intl.DateTimeFormat;

  beforeEach(() => {
    process.env.TZ = 'UTC';
    // A non-ISO default locale: any Intl.DateTimeFormat built without an explicit locale formats as de-DE ("6.12.2026").
    localeSpy = vi
      .spyOn(Intl, 'DateTimeFormat')
      .mockImplementation(function (loc?: string | string[], o?: Intl.DateTimeFormatOptions) {
        return new RealDTF(loc ?? 'de-DE', o);
      } as never);
    expect(new Intl.DateTimeFormat(undefined, { timeZone: 'UTC' }).format(Date.UTC(2026, 11, 6))).toBe('6.12.2026');
  });

  afterEach(() => {
    process.env.TZ = origTz;
    localeSpy?.mockRestore();
  });

  it('whenDays this-week Sun 2026-12-06 10:00 PT', () => {
    expect(whenDays('this-week', pt('2026-12-06', '10:00'))).toEqual(['2026-12-06', '2026-12-12']);
  });

  it('whenDays this-weekend across the week', () => {
    const cases: [string, string, [string, string]][] = [
      ['2026-12-07', '00:00', ['2026-12-11', '2026-12-13']],
      ['2026-12-10', '23:59', ['2026-12-11', '2026-12-13']],
      ['2026-12-11', '14:59', ['2026-12-11', '2026-12-13']],
      ['2026-12-11', '15:00', ['2026-12-11', '2026-12-13']],
      ['2026-12-12', '12:00', ['2026-12-11', '2026-12-13']],
      ['2026-12-13', '23:59', ['2026-12-11', '2026-12-13']],
      ['2026-12-14', '00:00', ['2026-12-18', '2026-12-20']],
    ];
    for (const [d, t, out] of cases) expect(whenDays('this-weekend', pt(d, t))).toEqual(out);
  });

  it('rangeLabel month and year crossings', () => {
    expect(rangeLabel('2026-12-31', '2027-01-06')).toBe('Dec 31\u2013Jan 6');
    expect(rangeLabel('2027-07-30', '2027-08-01')).toBe('Jul 30\u2013Aug 1');
    expect(rangeLabel('2026-12-06', '2026-12-12')).toBe('Dec 6\u201312');
  });

  it('DST this-week from Sat 2027-03-13', () => {
    expect(whenDays('this-week', pt('2027-03-13', '10:00'))).toEqual(['2027-03-13', '2027-03-19']);
  });

  it('weekend containing 2026-11-01', () => {
    expect(whenDays('this-weekend', pt('2026-11-01', '12:00'))).toEqual(['2026-10-30', '2026-11-01']);
  });
});

describe('AC-SEO-S8-02 whenTitle, whenDescription, whenRoutes', () => {
  it('whenTitle samples', () => {
    expect(whenTitle('this-week', pt('2026-12-06', '10:00'))).toBe('Events in Truckee this week (Dec 6\u201312) | TruckeeVibes');
    expect(whenTitle('this-weekend', pt('2026-12-07', '09:00'))).toBe(
      'Events in Truckee this weekend (Dec 11\u201313) | TruckeeVibes',
    );
  });

  it('whenDescription n = 0, 1, 12 for this-week', () => {
    const now = pt('2026-12-06', '10:00');
    const z = 'Things to do in Truckee and North Lake Tahoe this week, Dec 6\u201312';
    expect(whenDescription('this-week', 0, now)).toBe(`${z}. Free, no account.`);
    expect(whenDescription('this-week', 1, now)).toBe(`${z}: 1 event. Free, no account.`);
    expect(whenDescription('this-week', 12, now)).toBe(`${z}: 12 events. Free, no account.`);
    for (const n of [0, 1, 12]) {
      const d = whenDescription('this-week', n, now);
      expect(d.length).toBeLessThanOrEqual(160);
      for (const sentence of d.split(/(?<=[.!?])\s+/)) expect(words(sentence)).toBeLessThanOrEqual(20);
    }
  });

  it('whenRoutes at Sun 2026-12-06 10:00 PT matches whenWindow(7d)', () => {
    const at = pt('2026-12-06', '10:00');
    const ended930 = {
      ...snap.events[0],
      id: 'w-end-930',
      slug: 'w-end-930',
      startsAt: toUtc('2026-12-06', '08:00', REGION_TZ) as string,
      endsAt: toUtc('2026-12-06', '09:30', REGION_TZ) as string,
      allDay: false,
      startDate: null,
      endDate: null,
    };
    const ends1030 = {
      ...snap.events[0],
      id: 'w-end-1030',
      slug: 'w-end-1030',
      startsAt: toUtc('2026-12-06', '08:00', REGION_TZ) as string,
      endsAt: toUtc('2026-12-06', '10:30', REGION_TZ) as string,
      allDay: false,
      startDate: null,
      endDate: null,
    };
    const more = { ...snap, events: [...snap.events, ended930, ends1030] };
    const row = whenRoutes(more, at).find((r) => r.page === 'this-week')!;
    const live = more.events.filter((e) => isOnAt(e, at) && matchesWhen(e, '7d', at));
    expect(live.some((e) => e.id === 'w-end-930')).toBe(false);
    expect(live.some((e) => e.id === 'w-end-1030')).toBe(true);
    expect(row.count).toBe(live.length);
  });
});