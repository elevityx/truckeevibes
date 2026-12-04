import { absolute, SITE } from './meta';

export function serializeJsonLd(o: unknown): string {
  return JSON.stringify(o)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function websiteJsonLd(): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'TruckeeVibes',
    url: `${SITE}/`,
  };
}

export function organizationJsonLd(): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'TruckeeVibes',
    url: `${SITE}/`,
    logo: `${SITE}/apple-touch-icon.png`,
  };
}

export function breadcrumbJsonLd(items: { name: string; path?: string }[]): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => {
      if (i < items.length - 1 && !item.path) throw new Error('breadcrumb: missing path');
      const el: Record<string, unknown> = {
        '@type': 'ListItem',
        position: i + 1,
        name: item.name,
      };
      if (i < items.length - 1 && item.path) el.item = absolute(item.path);
      return el;
    }),
  };
}