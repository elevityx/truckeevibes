import { safeWebsite } from '@/components/list/links';
import type { VibeEvent } from '@/lib/data/types';
import { AREA_REGION } from '@/lib/areas';
import { INSTAGRAM_URL } from '@/lib/social';
import { interval, REGION_TZ } from '@/lib/filters/predicates';
import { addDays, isoWithOffset, localDate } from '@/lib/time/pacific';
import { isIndexableState } from './liveness';
import { absolute, SHARE_IMAGE, SITE } from './meta';
import { HOME_NOT_HOST_DOMAIN, HOST_SOURCES } from './organizers';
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

/** Build-time facts the Event block may use beyond the route (A5). `sourceHomes`: snapshot source name → homepageUrl. */
export interface EventJsonLdContext {
  sourceHomes?: ReadonlyMap<string, string>;
  hosts?: Readonly<Record<string, string>>;
}

/** A5-1: the first of the event's sources that hosts its own events; none → null (fail closed). */
export function organizerJsonLd(
  e: Pick<VibeEvent, 'sources'>,
  homes: ReadonlyMap<string, string> = new Map(),
  hosts: Readonly<Record<string, string>> = HOST_SOURCES,
): object | null {
  for (const src of e.sources) {
    if (!Object.hasOwn(hosts, src)) continue;
    const org: Record<string, unknown> = { '@type': 'Organization', name: hosts[src] };
    const home = HOME_NOT_HOST_DOMAIN.includes(src) ? undefined : homes.get(src);
    const url = home ? safeWebsite(home) : null;
    if (url) org.url = url;
    return org;
  }
  return null;
}

/** A5-3: a price we hold (free = 0, paid = lowest price) and/or a ticket URL; nothing invented. */
export function offersJsonLd(
  e: Pick<VibeEvent, 'priceKind' | 'priceMin' | 'ticketUrl'>,
  withUrl = true,
): object | null {
  const offer: Record<string, unknown> = { '@type': 'Offer' };
  let price: number | null = null;
  if (e.priceKind === 'free') price = 0;
  else if (e.priceKind === 'paid' && e.priceMin !== null && e.priceMin > 0) price = e.priceMin;
  if (price !== null) {
    offer.price = price;
    offer.priceCurrency = 'USD';
  }
  const ticket = withUrl ? safeWebsite(e.ticketUrl) : null;
  if (ticket) offer.url = ticket;
  return price !== null || ticket ? offer : null;
}

export function eventJsonLd(r: EventRoute, ctx: EventJsonLdContext = {}): object | null {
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
    // A5-2: no per-event image is held; the site share card (1200×630).
    image: [absolute(SHARE_IMAGE.url)],
  };
  // A cancelled page shows no Tickets link (SD5), so its offer carries no url.
  const offers = offersJsonLd(e, r.state !== 'cancelled');
  if (offers) body.offers = offers;
  const organizer = organizerJsonLd(e, ctx.sourceHomes, ctx.hosts);
  if (organizer) body.organizer = organizer;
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