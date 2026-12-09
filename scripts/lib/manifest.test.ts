import { describe, expect, it } from 'vitest';
import {
  checkCaps,
  dropOverlaps,
  GONE_ENV_MAX_BYTES,
  parseGoneEnv,
  parseGoneFileList,
  parseManifest,
  validateGoneSlugs,
} from './manifest';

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

describe('Takedown #216 TV_GONE_PAGES (Amendment 12)', () => {
  it('parseGoneEnv unset and empty', () => {
    expect(parseGoneEnv(undefined)).toEqual({ state: 'unset' });
    expect(parseGoneEnv('')).toEqual({ state: 'unset' });
  });

  it('parseGoneEnv v1 with zero, one, and many slugs', () => {
    expect(parseGoneEnv('v1')).toEqual({ state: 'ok', slugs: [] });
    expect(parseGoneEnv('v1 lake-fest-a1b2c3')).toEqual({ state: 'ok', slugs: ['lake-fest-a1b2c3'] });
    expect(parseGoneEnv('v1 alpha-evt-aa0001 beta-evt-aa0002')).toEqual({
      state: 'ok',
      slugs: ['alpha-evt-aa0001', 'beta-evt-aa0002'],
    });
  });

  it.each([
    ['bad prefix', 'v2 lake-fest-a1b2c3'],
    ['bad slug', 'v1 BAD'],
    ['duplicate', 'v1 lake-fest-a1b2c3 lake-fest-a1b2c3'],
    ['over 400 slugs', `v1 ${Array.from({ length: 401 }, (_, i) => `gone-${String(i).padStart(4, '0')}-aa0001`).join(' ')}`],
  ])('parseGoneEnv rejects %s', (_label, value) => {
    expect(() => parseGoneEnv(value)).toThrow('TV_GONE_PAGES: malformed');
  });

  it('parseGoneEnv rejects over 16000 bytes', () => {
    const slug = 'a'.repeat(50) + '-aa0001';
    let v = 'v1';
    while (Buffer.byteLength(`${v} ${slug}`, 'utf8') <= GONE_ENV_MAX_BYTES) v += ` ${slug}`;
    expect(() => parseGoneEnv(v)).toThrow('TV_GONE_PAGES: malformed');
  });

  it('dropOverlaps removes page, redirect, and event overlaps', () => {
    const m = parseManifest({
      ...valid,
      pageTotal: 2,
      redirectTotal: 1,
      pages: [{ slug: 'on-page-slug-aa0001', pageState: 'upcoming' }],
      redirects: [{ slug: 'merge-loser-aa0002', redirectSlug: 'survivor-slug-aa0003' }],
    });
    const { gone, dropped } = dropOverlaps(
      ['on-page-slug-aa0001', 'merge-loser-aa0002', 'only-gone-slug-aa0004', 'feed-slug-aa0005'],
      m,
      ['feed-slug-aa0005'],
    );
    expect(dropped).toBe(3);
    expect(gone).toEqual(['only-gone-slug-aa0004']);
  });

  it('parseGoneFileList rejects junk slugs', () => {
    expect(() => parseGoneFileList([''])).toThrow(/bad gone slug/);
  });

  it('validateGoneSlugs fails closed on overlap (fixture path)', () => {
    const slug = 'overlap-page-slug-aa0001';
    const m = parseManifest({ ...valid, pages: [{ slug, pageState: 'upcoming' }] });
    expect(() => validateGoneSlugs([slug], m)).toThrow(/also in list_event_pages/);
  });
});