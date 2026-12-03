import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSnapshot } from '@/components/list/snapshot';
import type { VibeEvent } from '@/lib/data/types';
import { eventDescription, eventTitle } from './eventMeta';

const ROOT = join(import.meta.dirname, '../../..');
const snap = parseSnapshot(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/snapshot-seo.json'), 'utf8')));
const ev = (slug: string): VibeEvent => {
  const e = snap.events.find((x) => x.slug === slug);
  if (!e) throw new Error(`missing ${slug}`);
  return e;
};

describe('AC-SEO-S3-01 eventTitle and eventDescription', () => {
  it('F1 Example Free Show title and description', () => {
    const e = ev('example-free-show-aa0001');
    expect(eventTitle(e)).toBe('Example Free Show · Fri Dec 4 · Truckee | TruckeeVibes');
    expect(eventDescription(e)).toBe(
      '7–9:30 pm at Example Hall, Truckee. Free. Everything happening around Truckee and North Tahoe, on one list.',
    );
  });

  it('paid with ticketUrl uses Tickets on the organizer site', () => {
    const e = ev('example-paid-night-aa0002');
    expect(eventDescription(e)).toContain("Tickets on the organizer's site.");
    expect(eventDescription(e)).not.toContain(' Free.');
  });

  it('time not listed starts with At ', () => {
    const e = ev('example-time-tbd-aa0004');
    expect(eventDescription(e)).toMatch(/^At /);
  });

  it('all-day starts with All day at ', () => {
    const e = ev('example-winter-fest-aa0003');
    expect(eventDescription(e)).toMatch(/^All day at /);
  });

  it('no venue uses in {town}', () => {
    const e: VibeEvent = { ...ev('example-online-talk-aa0007'), venue: null, address: null, town: 'Truckee' };
    expect(eventDescription(e)).toMatch(/ in Truckee\./);
  });

  it('town null with area uses area label in title', () => {
    const e: VibeEvent = {
      ...ev('example-paid-night-aa0002'),
      town: null,
      area: 'incline_crystal_bay',
    };
    expect(eventTitle(e)).toContain('Incline & Crystal Bay');
  });

  it('town and area null uses North Tahoe in title', () => {
    const e = ev('example-online-talk-aa0007');
    expect(eventTitle(e)).toContain('North Tahoe');
  });
});