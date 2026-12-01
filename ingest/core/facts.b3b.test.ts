// Spec_Coverage_Gaps_B3 shared facts.ts (A.1 / AC-B3B-09).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { SourceEvent } from '../types';
import { dropContact, hasContact, ownHostUrl, retainedStrings, validClock, validDate } from './facts';

const FACTS_PATH = fileURLToPath(new URL('./facts.ts', import.meta.url));
const FACTS_SHA_B3 = 'ed8f954ceb7875911acb48e3f4e46513b5f9a5d9a0c1648f6cf7018dba1b7a16';

describe('AC-B3B-09 facts.ts matches the spec byte layout', () => {
  it('has the expected sha256 of ingest/core/facts.ts (byte-identical to Part A A.1)', () => {
    const body = readFileSync(FACTS_PATH, 'utf8');
    const sha = createHash('sha256').update(body, 'utf8').digest('hex');
    expect(sha).toBe(FACTS_SHA_B3);
    expect(body).toContain('export function dropContact');
    expect(body).toContain('export function validDate');
  });
});

describe('AC-B3B-06 / contact guard (facts.ts)', () => {
  const base = (over: Partial<SourceEvent> = {}): SourceEvent => ({
    externalKey: 'k1', title: 'Sample Event', startsAt: '2027-01-01T02:00:00Z', allDay: false, timeKnown: true, tz: 'America/Los_Angeles',
    categoriesHint: [], rawSummaryLength: 12, url: 'https://www.example.test/events/sample', ...over,
  });

  it('hasContact detects email, encoded email, phones, mailto and tel', () => {
    expect(hasContact('reach sentinel@example.test')).toBe(true);
    expect(hasContact('sentinel%40example.test')).toBe(true);
    expect(hasContact('(530) 555-0142')).toBe(true);
    expect(hasContact('530.555.0142')).toBe(true);
    expect(hasContact('+1 530 555 0142')).toBe(true);
    expect(hasContact('mailto:help@example.test')).toBe(true);
    expect(hasContact('tel:+15305550142')).toBe(true);
    expect(hasContact('Sample Concert at Example Hall')).toBe(false);
  });

  it('dropContact removes items when contact appears in any retained string', () => {
    const items = [
      base({ title: 'sentinel@example.test' }),
      base({ venueName: 'Call (530) 555-0142' }),
      base({ url: 'https://www.example.test/events/call-530-555-0142' }),
      base({ externalKey: 'sqs:example.test#q=sentinel%40example.test' }),
      base({ title: 'Clean Sample' }),
    ];
    const { items: kept, dropped } = dropContact(items);
    expect(dropped).toBe(4);
    expect(kept).toHaveLength(1);
    expect(kept[0].title).toBe('Clean Sample');
  });

  it('retainedStrings includes decoded url values', () => {
    const rs = retainedStrings(base({ url: 'https://www.example.test/?x=sentinel%40example.test' }));
    expect(rs.some((s) => s.includes('sentinel@example.test'))).toBe(true);
  });
});

describe('validDate / validClock (B3b calendar validation)', () => {
  it('validDate rejects impossible calendar days', () => {
    expect(validDate('2027-02-28')).toBe(true);
    expect(validDate('2027-02-30')).toBe(false);
    expect(validDate('12-05')).toBe(false);
  });
  it('validClock accepts 00:00–23:59', () => {
    expect(validClock('23:59')).toBe(true);
    expect(validClock('23:59:59')).toBe(true);
    expect(validClock('25:00')).toBe(false);
  });
  it('ownHostUrl keeps same-host https links only', () => {
    expect(ownHostUrl('https://www.tahoesnowfest.org/events/x', ['www.tahoesnowfest.org'])).toContain('tahoesnowfest.org');
    expect(ownHostUrl('http://www.tahoesnowfest.org/events/x', ['www.tahoesnowfest.org'])).toBeUndefined();
  });
});