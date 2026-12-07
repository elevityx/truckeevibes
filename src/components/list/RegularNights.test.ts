// Spec_Food_Drink_S3 AC18 (#192): RegularNights static markup. Failing-first: ./RegularNights does not exist yet.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RegularNight } from '@/lib/regularNights';
import RegularNights from './RegularNights';

const n = (over: Partial<RegularNight>): RegularNight => ({ weekday: 'mon', start: '15:00', end: '17:00', label: 'Monday Glass', detail: null, venue: 'Uncorked', town: 'Olympic Valley', area: 'olympic_valley_northstar', hostUrl: 'https://p.test/uncorked', ...over });
const NIGHTS = [n({}), n({ weekday: 'tue', label: 'Taco Tuesday', venue: 'Tacos Jalisco', town: 'Truckee', start: null, end: null, hostUrl: 'https://t.test/tacos' }), n({ weekday: 'mon', label: 'Second Monday', hostUrl: 'https://p.test/two' })];
const html = (nights: RegularNight[], now: number | null) => renderToStaticMarkup(createElement(RegularNights, { nights, now }));

describe('AC18 RegularNights', () => {
  it('empty nights render nothing', () => expect(html([], Date.parse('2026-12-08T07:59:00Z'))).toBe(''));
  it('now null (server render): no "Tonight" and no is-tonight', () => {
    const h = html(NIGHTS, null);
    expect(h).not.toContain('Tonight');
    expect(h).not.toContain('is-tonight');
  });
  it('now = Monday 07:59Z Pacific: exactly the Monday items carry is-tonight and Tonight', () => {
    const h = html(NIGHTS, Date.parse('2026-12-08T07:59:00Z'));
    expect((h.match(/is-tonight/g) ?? []).length).toBe(2);
    expect((h.match(/>Tonight</g) ?? []).length).toBe(2);
    expect(h).toMatch(/<li class="rn-item is-tonight">(?:(?!<\/li>).)*Monday Glass/s);
    expect(h).not.toMatch(/<li class="rn-item is-tonight">(?:(?!<\/li>).)*Taco Tuesday/s);
  });
  it('one minute later (Tuesday) Tonight moves to the Tuesday item only', () => {
    const h = html(NIGHTS, Date.parse('2026-12-08T08:00:00Z'));
    expect((h.match(/>Tonight</g) ?? []).length).toBe(1);
    expect(h).toMatch(/<li class="rn-item is-tonight">(?:(?!<\/li>).)*Taco Tuesday/s);
  });
  it('structure: section, heading, sub line, list, day, label, where, time, link', () => {
    const h = html(NIGHTS, null);
    expect(h).toContain('<section class="rn" aria-labelledby="rn-h">');
    expect(h).toContain('<h2 id="rn-h" class="rn-h">Regular nights</h2>');
    expect(h).toContain("Weekly specials local spots list on their own sites. Not events: check the venue&#x27;s page before you go.");
    expect(h).toContain('<ul class="rn-list">');
    expect(h).toContain('<span class="rn-day">Mon</span>');
    expect(h).toContain('<span class="rn-label">Monday Glass</span>');
    expect(h).toContain('<span class="rn-where">Uncorked, Olympic Valley</span>');
    expect(h).toContain('3–5 pm');
  });
  it('every link opens in a new tab with noopener noreferrer and an aria-label', () => {
    const h = html(NIGHTS, null);
    const links = [...h.matchAll(/<a [^>]*class="rn-link"[^>]*>/g)].map((m) => m[0]);
    expect(links).toHaveLength(3);
    for (const l of links) {
      expect(l).toContain('target="_blank"');
      expect(l).toContain('rel="noopener noreferrer"');
    }
    expect(h).toContain('aria-label="Venue page: Monday Glass at Uncorked (opens in a new tab)"');
    expect(h).toContain('>Venue page</a>');
  });
});
