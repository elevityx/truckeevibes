import { describe, expect, it } from 'vitest';
import { areaBySlug } from '@/lib/areas';
import { LISTS, listBySlug } from '@/lib/lists';
import { areaDescription, areaTitle, listDescription, listTitle, pageMeta } from './meta';

describe('AC-SEO-S1-01 pageMeta', () => {
  const base = {
    path: '/music/' as const,
    title: 'Music | TruckeeVibes',
    description: 'Music events in Truckee and North Lake Tahoe.',
  };

  it('sets canonical, openGraph.url, share image and twitter card', () => {
    const m = pageMeta(base);
    expect(m.alternates?.canonical).toBe('/music/');
    expect(m.openGraph?.url).toBe('/music/');
    const imgs = m.openGraph?.images;
    expect(Array.isArray(imgs) ? imgs : imgs ? [imgs] : []).toEqual([
      expect.objectContaining({ url: '/og/site.png', width: 1200, height: 630 }),
    ]);
    const tw = m.twitter;
    expect(tw && 'card' in tw && tw.card).toBe('summary_large_image');
  });

  it('maps robots noindex,follow', () => {
    expect(pageMeta({ ...base, robots: 'noindex,follow' }).robots).toEqual({ index: false, follow: true });
  });

  it('rejects paths without leading or trailing slash or with query', () => {
    for (const path of ['/music', '/music/?a=1', 'music/'] as const) {
      expect(() => pageMeta({ ...base, path })).toThrow(/pageMeta: bad path/);
    }
  });

  it('rejects protocol-relative and backslash paths', () => {
    for (const path of ['//evil.example/', '/music\\evil/'] as const) {
      expect(() => pageMeta({ ...base, path })).toThrow(/pageMeta: bad path/);
    }
  });
});
describe('AC-SEO-S5-04 list and area titles and descriptions', () => {
  const music = listBySlug('music')!;
  const truckee = areaBySlug('truckee')!;

  it('listTitle and areaTitle', () => {
    expect(listTitle(music)).toBe('Live music in Truckee & North Lake Tahoe | TruckeeVibes');
    expect(areaTitle(truckee)).toBe('Things to do in Truckee | TruckeeVibes');
  });

  it('AC-SEO-S8-07 every list seoTitle is at most 60 characters with the suffix', () => {
    for (const l of LISTS.filter((x) => x.slug !== 'all')) {
      expect(listTitle(l).length).toBeLessThanOrEqual(60);
    }
  });

  it('listDescription: lede, count and the last start date; n = 0 is the lede alone', () => {
    expect(listDescription(music, 12, '2026-12-31')).toBe(`${music.lede} 12 upcoming events through Dec 31.`);
    expect(listDescription(music, 0, null)).toBe(music.lede);
  });

  it('A3-4: one event is "1 upcoming event" (singular); two or more are plural', () => {
    expect(listDescription(music, 1, '2026-12-05')).toBe(`${music.lede} 1 upcoming event through Dec 5.`);
    expect(listDescription(music, 2, '2026-12-05')).toBe(`${music.lede} 2 upcoming events through Dec 5.`);
    expect(areaDescription(truckee, 1, '2026-12-05')).toBe(`${truckee.intro} 1 upcoming event through Dec 5.`);
  });

  it('areaDescription: intro, count and the last start date; n = 0 is the intro alone', () => {
    expect(areaDescription(truckee, 19, '2027-01-05')).toBe(`${truckee.intro} 19 upcoming events through Jan 5.`);
    expect(areaDescription(truckee, 0, null)).toBe(truckee.intro);
  });
});
