// Spec_Food_Drink_S3 AC16 (#192): pure helpers for the Regular nights strip. Failing-first: ./regularNights does not exist yet.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NIGHT_DAYS, NIGHT_DAY_LABEL, nightTime, orderNights, pacificNightDay, visibleNights, type RegularNight } from './regularNights';

const row = (over: Partial<RegularNight> = {}): RegularNight => ({ weekday: 'tue', start: null, end: null, label: 'L', detail: null, venue: 'V', town: 'Truckee', area: 'truckee', hostUrl: 'https://v.test/', ...over });

describe('constants', () => {
  it('days run Monday to Sunday with short labels', () => {
    expect(NIGHT_DAYS).toEqual(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
    expect(NIGHT_DAY_LABEL.mon).toBe('Mon');
    expect(NIGHT_DAY_LABEL.sun).toBe('Sun');
  });
});

describe('AC16 pacificNightDay (time-switched UI rule)', () => {
  const cases: Array<[string, string]> = [
    ['2026-12-08T07:59:00Z', 'mon'],
    ['2026-12-08T08:00:00Z', 'tue'],
    ['2027-03-15T06:59:00Z', 'sun'],
    ['2027-03-15T07:00:00Z', 'mon'],
  ];
  for (const [iso, day] of cases) it(`${iso} -> ${day}`, () => expect(pacificNightDay(Date.parse(iso))).toBe(day));

  describe('with Intl.DateTimeFormat stubbed to default to ar-EG', () => {
    const Real = Intl.DateTimeFormat;
    afterEach(() => { Intl.DateTimeFormat = Real; vi.resetModules(); });
    it('still holds, every construction passes an explicit locale, and the result comes from formatToParts', async () => {
      vi.resetModules();
      const constructed: Array<unknown> = [];
      let partsCalls = 0;
      class Stub extends Real {
        constructor(locale?: string | string[], opts?: Intl.DateTimeFormatOptions) { constructed.push(locale); super(locale ?? 'ar-EG', opts); }
        formatToParts(d?: Date | number) { partsCalls++; return super.formatToParts(d); }
      }
      Intl.DateTimeFormat = Stub as never;
      const m = await import('./regularNights');
      for (const [iso, day] of cases) expect(m.pacificNightDay(Date.parse(iso)), iso).toBe(day);
      expect(constructed.length).toBeGreaterThan(0);
      for (const l of constructed) expect(l).toBeTruthy();
      expect(partsCalls).toBeGreaterThan(0);
    });
  });
});

describe('AC16 nightTime', () => {
  const cases: Array<[string | null, string | null, string]> = [
    [null, null, ''],
    ['15:00', null, 'from 3 pm'],
    ['15:00', '17:00', '3–5 pm'],
    ['11:30', '14:00', '11:30 am–2 pm'],
    ['12:00', '21:00', '12–9 pm'],
    ['00:00', null, 'from 12 am'],
    ['17:00', '21:30', '5–9:30 pm'],
  ];
  for (const [s, e, out] of cases) it(`(${s}, ${e}) -> '${out}'`, () => expect(nightTime(s, e)).toBe(out));
});

describe('AC16 orderNights and visibleNights', () => {
  it('orders by Mon..Sun, then start (null first), venue, label', () => {
    const rows = [
      row({ weekday: 'sun', label: 'a' }), row({ weekday: 'mon', start: '17:00', label: 'b' }), row({ weekday: 'mon', start: null, label: 'c' }),
      row({ weekday: 'mon', start: '17:00', venue: 'A Venue', label: 'd' }), row({ weekday: 'mon', start: '17:00', label: 'a' }),
    ];
    expect(orderNights(rows).map((r) => `${r.weekday}:${r.label}`)).toEqual(['mon:c', 'mon:d', 'mon:a', 'mon:b', 'sun:a']);
  });
  it('does not mutate its input', () => {
    const rows = [row({ weekday: 'sun' }), row({ weekday: 'mon' })];
    orderNights(rows);
    expect(rows.map((r) => r.weekday)).toEqual(['sun', 'mon']);
  });
  it('visibleNights: no areas -> all; areas -> only matching rows', () => {
    const rows = [row({ area: 'truckee', label: 'x' }), row({ area: 'incline_crystal_bay', label: 'y' })];
    expect(visibleNights(rows, [])).toHaveLength(2);
    expect(visibleNights(rows, ['incline_crystal_bay']).map((r) => r.label)).toEqual(['y']);
    expect(visibleNights(rows, ['kings_beach_north_shore'])).toEqual([]);
  });
});
