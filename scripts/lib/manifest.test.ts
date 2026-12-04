import { describe, expect, it } from 'vitest';
import { checkCaps, parseManifest } from './manifest';

const valid = {
  v: 1,
  pageTotal: 1,
  redirectTotal: 0,
  pageCapHit: false,
  redirectCapHit: false,
  pages: [{ slug: 'example-event-01', pageState: 'upcoming' }],
  redirects: [],
};

const ended = {
  slug: 'ex-ended-aa0001',
  pageState: 'ended',
  title: 'Example Ended',
  summary: 'Summary',
  startsAt: '2026-12-01T02:00:00.000Z',
  endsAt: null,
  allDay: false,
  startDate: null,
  endDate: null,
  timeKnown: true,
  venue: 'Example Hall',
  address: '1 Example St',
  town: 'Truckee',
  lat: null,
  lng: null,
  categories: ['music'],
  priceKind: 'unknown',
  priceMin: null,
  priceMax: null,
  age: 'unknown',
  url: 'https://example.org/1',
  sources: ['Example Source A'],
};

describe('AC-SEO-S2-01 manifest parse and caps', () => {
  it('parses a valid envelope', () => {
    const m = parseManifest(valid);
    expect(m.pages).toHaveLength(1);
  });

  it.each([
    ['top-level array', []],
    ['missing key', { ...valid, v: undefined }],
    ['v: 2', { ...valid, v: 2 }],
    ['non-integer total', { ...valid, pageTotal: 1.5 }],
    ['unknown pageState', { ...valid, pages: [{ slug: 'x', pageState: 'bogus' }] }],
    ['upcoming extra key', { ...valid, pages: [{ slug: 'x', pageState: 'upcoming', extra: 1 }] }],
    ['ended missing town', { ...valid, pages: [{ ...ended, town: undefined }] }],
  ])('throws manifest: bad envelope for %s', (_label, body) => {
    expect(() => parseManifest(body)).toThrow(/manifest: bad envelope/);
  });

  it('pageCapHit throws the cap message', () => {
    expect(() => checkCaps({ ...parseManifest(valid), pageCapHit: true, pageTotal: 3001 })).toThrow(
      'manifest: page cap 3000 reached (3001); raise it by migration',
    );
  });

  it('redirectCapHit throws the cap message', () => {
    expect(() => checkCaps({ ...parseManifest(valid), redirectCapHit: true, redirectTotal: 1001 })).toThrow(
      'manifest: redirect cap 1000 reached (1001); raise it by migration',
    );
  });

  it('pageTotal 2101 with 2000 pages throws truncated', () => {
    const pages = Array.from({ length: 2000 }, (_, i) => ({ slug: `e-${i}`, pageState: 'upcoming' as const }));
    expect(() =>
      checkCaps({
        ...parseManifest({ ...valid, pageTotal: 2101, pages }),
      }),
    ).toThrow('manifest: truncated response (2000/2101)');
  });
});