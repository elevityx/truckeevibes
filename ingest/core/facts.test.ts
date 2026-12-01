// Spec_Coverage_Gaps_B3 Part A (AC-B3A-08, AC-B3A-10 helpers): facts-only guard and calendar validation.
import { describe, expect, it } from 'vitest';
import { dropContact, hasContact, ownHostUrl, retainedStrings, validClock, validDate } from './facts';
import { fixture } from '../testing/fakes';
import type { SourceEvent } from '../types';

const item = (over: Partial<SourceEvent> = {}): SourceEvent => ({
  externalKey: 'k1', title: 'Sample Event', startsAt: '2027-01-04T20:00:00Z', allDay: false, timeKnown: true, tz: 'America/Los_Angeles',
  venueName: 'Hall', address: '10 Main', town: 'Truckee', lat: 39.33, lng: -120.18,
  url: 'https://www.palisadestahoe.com/events/x', categoriesHint: [], ...over,
} as SourceEvent);

describe('AC-B3A-08 validDate / validClock', () => {
  it('rejects impossible calendar days', () => {
    expect(validDate('2027-02-30')).toBe(false);
    expect(validDate('2026-12-32')).toBe(false);
    expect(validDate('2027-01-04')).toBe(true);
  });
  it('rejects invalid clocks', () => {
    expect(validClock('T25:00:00')).toBe(false);
    expect(validClock('24:00:00')).toBe(false);
    expect(validClock('18:00:00')).toBe(true);
    expect(validClock('18:00')).toBe(true);
  });
});

describe('AC-B3A-08 hasContact', () => {
  const clean = [
    'Sample Event', 'The Village', '1750 Village East Rd', 'https://www.palisadestahoe.com/events/x',
    'alterra:www.palisadestahoe.com#2027-01-04|sample',
  ];
  it('is false for sentinel-free fixture strings', () => {
    // A.14 plants exactly these contact sentinels in palisades.html (AC-B3A-09); everything else in the file is contact-free.
    const planted = ['sentinel@example.test', 'call-530-555-0142', 'sentinel%40example.test', 'Call 530-555-0142'];
    const raw = fixture('alterra/palisades.html');
    for (const p of planted) expect(raw).toContain(p);
    const html = planted.reduce((h, p) => h.split(p).join('x'), raw);
    expect(hasContact(html)).toBe(false);
    for (const s of clean) expect(hasContact(s)).toBe(false);
  });
  it('detects email, percent-encoded email, phones, mailto and tel', () => {
    expect(hasContact('sentinel@example.test')).toBe(true);
    expect(hasContact('https://x.test/?c=sentinel%40example.test')).toBe(true);
    expect(hasContact('(530) 555-0142')).toBe(true);
    expect(hasContact('530.555.0142')).toBe(true);
    expect(hasContact('+1 530 555 0142')).toBe(true);
    expect(hasContact('tel:+15305550142')).toBe(true);
    expect(hasContact('mailto:help@example.test')).toBe(true);
  });
});

describe('AC-B3A-08 retainedStrings', () => {
  it('includes url, externalKey, seriesUid and decoded url variants', () => {
    const e = item({
      externalKey: 'key:x', seriesUid: 'alterra:foo|bar', categoriesHint: ['music'],
      url: 'https://www.palisadestahoe.com/events?q=sentinel%40example.test',
    });
    const rs = retainedStrings(e);
    expect(rs).toContain(e.url);
    expect(rs.some((s) => s.includes('sentinel@example.test'))).toBe(true);
  });
});

describe('AC-B3A-08 dropContact', () => {
  it('drops items with contact in any retained string field', () => {
    const items = [
      item({ title: 'ok' }),
      item({ title: 'bad', externalKey: 'sentinel@example.test' }),
      item({ title: 'bad2', seriesUid: 'call-530-555-0142' }),
      item({ title: 'bad3', url: 'https://www.palisadestahoe.com/call-530-555-0142' }),
    ];
    const { items: kept, dropped } = dropContact(items);
    expect(kept).toHaveLength(1);
    expect(dropped).toBe(3);
  });
});

describe('AC-B3A-08 ownHostUrl', () => {
  it('keeps https on allowed host only', () => {
    const hosts = ['www.palisadestahoe.com'];
    expect(ownHostUrl('https://www.palisadestahoe.com/x', hosts)).toBe('https://www.palisadestahoe.com/x');
    expect(ownHostUrl('https://evil.test/x', hosts)).toBeUndefined();
    expect(ownHostUrl('http://www.palisadestahoe.com/x', hosts)).toBeUndefined();
  });
});
