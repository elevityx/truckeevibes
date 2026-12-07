import { safeWebsite } from '@/components/list/links';
import type { VibeEvent } from '@/lib/data/types';
import { AREA_REGION } from '@/lib/areas';
import { INSTAGRAM_URL } from '@/lib/social';
import { interval, REGION_TZ } from '@/lib/filters/predicates';
import { addDays, isoWithOffset, localDate } from '@/lib/time/pacific';
import { isIndexableState } from './liveness';
import { absolute, SITE } from './meta';
import type { EventRoute } from './routes';

const DAY_MS = 86_400_000;
const SCHEMA = 'https://schema.org';

function firstSegment(address: string): string {
  const i = address.indexOf(',');
  return i >= 0 ? address.slice(0, i).trim() : address.trim();
}

export function jsonLdDates(e: VibeEvent): { startDate: string; endDate?: string } {
  const tz = REGION_TZ;
  if (e.allDay && e.startDate) {
    const end =
      e.endDate && e.endDate > e.startDate ? addDays(e.endDate, -1) : e.startDate;
    return end === e.startDate
      ? { startDate: e.startDate, endDate: e.startDate }
      : { startDate: e.startDate, endDate: end };
  }
  if (!e.timeKnown) {
    return { startDate: localDate(Date.parse(e.startsAt), tz) };
  }
  const startDate = isoWithOffset(e.startsAt, tz);
  if (!e.endsAt) return { startDate };
  return { startDate, endDate: isoWithOffset(e.endsAt, tz) };
}

export function placeJsonLd(e: VibeEvent): object {
  const addr: Record<string, unknown> = { '@type': 'PostalAddress', addressCountry: 'US' };
  if (e.address) addr.streetAddress = firstSegment(e.address);
  if (e.town) addr.addressLocality = e.town;
  if (e.area && AREA_REGION[e.area]) addr.addressRegion = AREA_REGION[e.area];
  const place: Record<string, unknown> = {
    '@type': 'Place',
    name: e.venue,
    address: addr,
  };
  if (e.lat !== null && e.lng !== null) {
    place.geo = { '@type': 'GeoCoordinates', latitude: e.lat, longitude: e.lng };
  }
  return place;
}

export function eventEligible(r: EventRoute): boolean {
  if (!isIndexableState(r.state)) return false;
  const e = r.event;
  if (!e.venue) return false;
  if (!e.address && !e.town) return false;
  if (e.categories.includes('members-only') || e.categories.includes('schools')) return false;
  if (e.allDay && e.startDate) return true;
  const [s, end] = interval(e, REGION_TZ);
  return end - s <= 3 * DAY_MS;
}

export function eventJsonLd(r: EventRoute): object | null {
  if (!eventEligible(r)) return null;
  const e = r.event;
  const dates = jsonLdDates(e);
  const body: Record<string, unknown> = {
    '@context': SCHEMA,
    '@type': 'Event',
    name: e.title,
    ...dates,
    eventStatus:
      r.state === 'cancelled'
        ? `${SCHEMA}/EventCancelled`
        : `${SCHEMA}/EventScheduled`,
    location: placeJsonLd(e),
    description: e.summary,
  };
  if (e.priceKind === 'free') {
    const offer: Record<string, unknown> = { '@type': 'Offer', price: 0, priceCurrency: 'USD' };
    const ticket = safeWebsite(e.ticketUrl);
    if (ticket) offer.url = ticket;
    body.offers = offer;
  }
  return body;
}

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
    alternateName: 'Truckee Vibes',
    url: `${SITE}/`,
    description: 'Events in Truckee and North Lake Tahoe: things to do today, this weekend and this week.',
    inLanguage: 'en-US',
  };
}

export function organizationJsonLd(): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'TruckeeVibes',
    url: `${SITE}/`,
    logo: `${SITE}/apple-touch-icon.png`,
    sameAs: [INSTAGRAM_URL],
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