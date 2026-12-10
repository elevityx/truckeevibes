// Spec_Coverage_Gaps_B3 Part A (AC-B3A-10, AC-B3A-11): manual HTML mappers.
import { describe, expect, it } from 'vitest';
import { fixture } from '../testing/fakes';
import { ManualLayout } from './manual';
import { mapAlterra, mapParksCa } from './manualHtml';

const NOW = new Date('2027-01-04T20:00:00Z');
const PAL = JSON.parse(fixture('alterra/palisades.cfg.json')) as Record<string, unknown>;
const PARKS = JSON.parse(fixture('parks_ca/page503.cfg.json')) as Record<string, unknown>;

describe('AC-B3A-10 mapAlterra', () => {
  it('parses palisades.html with expected drop codes and keeps 3-day timed row timed', () => {
    const r = mapAlterra(fixture('alterra/palisades.html'), PAL, NOW);
    expect(r.dropped.date_unparsed).toBeGreaterThanOrEqual(2);
    expect(r.dropped.card_unparsed).toBeGreaterThanOrEqual(2);
    const threeDay = r.items.find((i) => i.title.includes('Sample Three Day Timed'));
    expect(threeDay?.allDay).toBe(false);
    expect(threeDay?.endsAt).toBeTruthy();
    expect(r.items.every((i) => !i.title.includes('Camps and Clinics Only') || i.externalKey)).toBe(true);
    for (const i of r.items) expect(i.allDay).toBeDefined();
  });
  it('carries a projected opening and its revised date from the same single-page announcement', () => {
    function read(day: string) {
      const item = { name: 'Projected Opening Day', allDay: true, startDate: `09/${day}/2027`, endDate: `09/${day}/2027`,
        startDateDateTime: `2027-09-${day}T00:00:00`, endDateDateTime: `2027-09-${day}T00:00:00`,
        targetUrl: '/events-and-activities/events-calendar/projected-opening' };
      return mapAlterra(`<var class="results hidden">${JSON.stringify([item])}</var>`, PAL, NOW).items;
    }
    const [old] = read('04');
    const [updated] = read('11');
    expect(old).toMatchObject({ title: 'Projected Opening Day', startDate: '2027-09-04', allDay: true });
    expect(updated).toMatchObject({ externalKey: old.externalKey, startDate: '2027-09-11' });
  });
  it('2027-02-30 and T25:00:00 count as date_unparsed', () => {
    const r = mapAlterra(fixture('alterra/palisades.html'), PAL, NOW);
    expect(r.dropped.date_unparsed).toBeGreaterThanOrEqual(2);
  });
  it('no-results.html and two-results.html throw ManualLayout', () => {
    expect(() => mapAlterra(fixture('alterra/no-results.html'), PAL, NOW)).toThrow(ManualLayout);
    expect(() => mapAlterra(fixture('alterra/two-results.html'), PAL, NOW)).toThrow(ManualLayout);
  });
  it('empty results array -> ok 0 items', () => {
    const html = '<var class="results hidden" aria-hidden="true">[]</var>';
    const r = mapAlterra(html, PAL, NOW);
    expect(r.items).toHaveLength(0);
  });
});

describe('AC-B3A-11 mapParksCa', () => {
  it('keeps three all-day items with parks_ca keys and config link', () => {
    const r = mapParksCa(fixture('parks_ca/page503.html'), PARKS, NOW);
    expect(r.items.length).toBe(3);
    for (const i of r.items) {
      expect(i.allDay).toBe(true);
      expect(i.url).toBe(PARKS.link);
      expect(i.externalKey).toMatch(/^parks_ca:503#/);
    }
  });
  it('2026-02-30 is date_unparsed; two time tags -> card_unparsed', () => {
    const r = mapParksCa(fixture('parks_ca/page503.html'), PARKS, NOW);
    expect(r.dropped.date_unparsed).toBeGreaterThanOrEqual(1);
    expect(r.dropped.card_unparsed).toBeGreaterThanOrEqual(1);
  });
  it('page503-empty.html -> ok 0', () => {
    const r = mapParksCa(fixture('parks_ca/page503-empty.html'), PARKS, NOW);
    expect(r.items).toHaveLength(0);
  });
  it('>50% malformed cards throws ManualLayout', () => {
    const bad = '<h4>Upcoming Events</h4><ul class="list-unstyled"><li><time datetime="2027-02-30">Feb 30</time>: <a href="#">Bad</a></li></ul>';
    expect(() => mapParksCa(bad, PARKS, NOW)).toThrow(ManualLayout);
  });

  it('page503-noheading.html -> ManualLayout', () => {
    expect(() => mapParksCa(fixture('parks_ca/page503-noheading.html'), PARKS, NOW)).toThrow(ManualLayout);
  });
});