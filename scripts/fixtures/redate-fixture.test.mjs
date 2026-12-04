import { describe, expect, it } from 'vitest';
import { dayShift, redate } from './redate-fixture.mjs';

describe('redate-fixture (Lighthouse input)', () => {
  it('counts whole Pacific days from the fixture build day', () => {
    expect(dayShift('2026-10-15T13:04:00Z', Date.parse('2026-10-15T23:00:00Z'))).toBe(0);
    expect(dayShift('2026-10-15T13:04:00Z', Date.parse('2026-12-02T07:30:00Z'))).toBe(47); // 23:30 Dec 1 Pacific
    expect(dayShift('2026-10-15T13:04:00Z', Date.parse('2026-12-02T08:30:00Z'))).toBe(48); // 00:30 Dec 2 Pacific
  });
  it('manifest fact dates shift like the snapshot; upcoming slug-only pages stay unchanged', () => {
    const manifest = {
      v: 1,
      pages: [
        { slug: 'a', pageState: 'upcoming' },
        {
          slug: 'b',
          pageState: 'ended',
          startsAt: '2026-10-17T07:00:00.000Z',
          endsAt: null,
          startDate: '2026-10-17',
          endDate: '2026-10-18',
        },
      ],
    };
    const r = redate({ builtAt: '2026-10-15T13:04:00Z', events: [] }, { weekOf: '2026-10-15', picks: [] }, 47, manifest);
    expect(r.manifest.pages[0]).toEqual({ slug: 'a', pageState: 'upcoming' });
    expect(r.manifest.pages[1].startsAt).toBe('2026-12-03T07:00:00.000Z');
    expect(r.manifest.pages[1].startDate).toBe('2026-12-03');
    expect(r.manifest.pages[1].endDate).toBe('2026-12-04');
  });

  it('moves builtAt, event times, all-day dates and the picks week by the same days, and nothing else', () => {
    const snap = {
      builtAt: '2026-10-15T13:04:00Z',
      sources: [{ name: 'A' }],
      events: [
        { id: 'a', startsAt: '2026-10-16T00:00:00.000Z', endsAt: null, startDate: null, endDate: null, title: 'T' },
        { id: 'b', startsAt: '2026-10-17T07:00:00.000Z', endsAt: '2026-10-17T09:00:00.000Z', startDate: '2026-10-17', endDate: '2026-10-18' },
      ],
    };
    const r = redate(snap, { weekOf: '2026-10-15', picks: [{ eventId: 'a' }] }, 47);
    expect(r.snapshot.builtAt).toBe('2026-12-01T13:04:00.000Z');
    expect(r.snapshot.events[0]).toEqual({ id: 'a', startsAt: '2026-12-02T00:00:00.000Z', endsAt: null, startDate: null, endDate: null, title: 'T' });
    expect(r.snapshot.events[1].endsAt).toBe('2026-12-03T09:00:00.000Z');
    expect([r.snapshot.events[1].startDate, r.snapshot.events[1].endDate]).toEqual(['2026-12-03', '2026-12-04']);
    expect(r.snapshot.sources).toEqual([{ name: 'A' }]);
    expect(r.picks).toEqual({ weekOf: '2026-12-01', picks: [{ eventId: 'a' }] });
  });
});
