import type { Metadata } from 'next';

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