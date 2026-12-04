import { describe, expect, it } from 'vitest';
import { pageMeta } from './meta';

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