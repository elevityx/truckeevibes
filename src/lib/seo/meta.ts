import type { Metadata } from 'next';
import type { AreaDef } from '@/lib/areas';
import type { ListDef } from '@/lib/lists';
import { monthDay } from '@/lib/time/pacific';

export const SITE = 'https://truckeevibes.com';

export const SHARE_IMAGE = {
  url: '/og/site.png',
  width: 1200,
  height: 630,
  alt: 'TruckeeVibes: everything happening around Truckee and North Lake Tahoe, on one list',
} as const;

export type Robots = 'index' | 'noindex,follow' | 'noindex,nofollow';

export function absolute(path: string): string {
  return SITE + path;
}

export function pageMeta(p: { path: string; title: string; description: string; robots?: Robots }): Metadata {
  const { path, title, description, robots } = p;
  if (
    !path.startsWith('/') ||
    path.startsWith('//') ||
    !path.endsWith('/') ||
    path.includes('?') ||
    path.includes('#') ||
    path.includes('\\')
  ) {
    throw new Error('pageMeta: bad path');
  }
  const meta: Metadata = {
    title: { absolute: title },
    description,
    alternates: { canonical: path },
    openGraph: {
      type: 'website',
      url: path,
      siteName: 'TruckeeVibes',
      title,
      description,
      images: [SHARE_IMAGE],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [SHARE_IMAGE.url],
    },
  };
  if (robots === 'noindex,follow') meta.robots = { index: false, follow: true };
  else if (robots === 'noindex,nofollow') meta.robots = { index: false, follow: false };
  return meta;
}
/** The home page title (also restored by the in-place list switch when it returns to All). */
export const HOME_TITLE = 'Events in Truckee & North Lake Tahoe | TruckeeVibes';

/** "Live music in Truckee & North Lake Tahoe | TruckeeVibes" (SEO S8 D8). */
export function listTitle(l: Pick<ListDef, 'seoTitle'>): string {
  return l.seoTitle + ' | TruckeeVibes';
}

/** "Things to do in Truckee | TruckeeVibes" */
export function areaTitle(a: Pick<AreaDef, 'label'>): string {
  return 'Things to do in ' + a.label + ' | TruckeeVibes';
}

function withCount(lead: string, n: number, last: string | null): string {
  return n > 0 && last ? `${lead} ${n} upcoming ${n === 1 ? 'event' : 'events'} through ${monthDay(last)}.` : lead;
}

/** The list lede, then "{n} upcoming events through {Mon D}." ("1 upcoming event", A3-4); n = 0: the lede alone. */
export function listDescription(l: Pick<ListDef, 'lede'>, n: number, last: string | null): string {
  return withCount(l.lede, n, last);
}

/** The area intro, then "{n} upcoming events through {Mon D}." ("1 upcoming event", A3-4); n = 0: the intro alone. */
export function areaDescription(a: Pick<AreaDef, 'intro'>, n: number, last: string | null): string {
  return withCount(a.intro, n, last);
}
