import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSnapshot } from '@/components/list/snapshot';
import { parseManifest } from '../../../scripts/lib/manifest';
import { isIndexableState } from './liveness';
import {
  breadcrumbJsonLd,
  eventJsonLd,
  jsonLdDates,
  offersJsonLd,
  organizationJsonLd,
  organizerJsonLd,
  placeJsonLd,
  serializeJsonLd,
} from './structuredData';
import { eventRoutes, type EventRoute } from './routes';
import { HOME_NOT_HOST_DOMAIN, HOST_SOURCES, LISTING_SOURCES } from './organizers';

const ROOT = join(import.meta.dirname, '../../..');
const snap = parseSnapshot(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/snapshot-seo.json'), 'utf8')));
const man = parseManifest(JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/event-pages-seo.json'), 'utf8')));
const at = Date.parse('2026-12-04T18:00:00.000Z');
const routes = () => eventRoutes(snap, man, at).routes;
const route = (slug: string): EventRoute => {
  const r = routes().get(slug);
  if (!r) throw new Error(`missing route ${slug}`);
  return r;
};

// U+2028 LINE SEPARATOR and U+2029 PARAGRAPH SEPARATOR in the payload (AC-R2b-05 / AC-SEO-S1-02).
const LS = '\u2028';
const PS = '\u2029';

describe('AC-SEO-S1-02 serializeJsonLd', () => {
  it('escapes XSS-relevant characters and round-trips via JSON.parse', () => {
    const original = { name: `</script><script>alert(1)</script>&${LS}${PS}` };
    const s = serializeJsonLd(original);
    expect(s).not.toMatch(/[<>]/);
    expect(s).not.toContain('&');
    expect(s).not.toMatch(/[\u2028\u2029]/);
    expect(JSON.parse(s)).toEqual(original);
  });
});

describe('breadcrumbJsonLd', () => {
  it('throws breadcrumb: missing path when a non-final item has no path', () => {
    expect(() => breadcrumbJsonLd([{ name: 'Home' }, { name: 'End', path: '/end/' }])).toThrow(
      /breadcrumb: missing path/,
    );
  });

  it('allows the last item without a path', () => {
    const o = breadcrumbJsonLd([
      { name: 'Home', path: '/' },
      { name: 'Current' },
    ]) as { itemListElement: { item?: string }[] };
    expect(o.itemListElement).toHaveLength(2);
    expect(o.itemListElement[0].item).toBe('https://truckeevibes.com/');
    expect(o.itemListElement[1].item).toBeUndefined();
  });
});

describe('organizationJsonLd', () => {
  it('lists the Instagram profile in sameAs', () => {
    expect((organizationJsonLd() as { sameAs: string[] }).sameAs).toEqual(['https://www.instagram.com/truckeevibes/']);
  });

  it('uses the square apple-touch-icon as logo', () => {
    expect((organizationJsonLd() as { logo: string }).logo).toBe('https://truckeevibes.com/apple-touch-icon.png');
  });
});

describe('AC-SEO-S3-02 jsonLdDates', () => {
  it('F1 timed PST start and end', () => {
    const d = jsonLdDates(route('example-free-show-aa0001').event);
    expect(d.startDate).toBe('2026-12-04T19:00:00-08:00');
    expect(d.endDate).toBe('2026-12-04T21:30:00-08:00');
  });

  it('F12 July PDT', () => {
    const d = jsonLdDates(route('example-july-show-aa0012').event);
    expect(d.startDate).toBe('2027-07-09T19:00:00-07:00');
  });

  it('F3 multi-day all-day', () => {
    const d = jsonLdDates(route('example-winter-fest-aa0003').event);
    expect(d.startDate).toBe('2026-12-03');
    expect(d.endDate).toBe('2026-12-04');
  });

  it('one-day all-day uses same start and end date', () => {
    const d = jsonLdDates(route('example-no-school-aa0006').event);
    expect(d.startDate).toBe('2026-12-07');
    expect(d.endDate).toBe('2026-12-07');
  });

  it('F4 time unknown has date-only start', () => {
    const d = jsonLdDates(route('example-time-tbd-aa0004').event);
    expect(d).toEqual({ startDate: '2026-12-06' });
  });

  it('F2 timed without endsAt omits endDate', () => {
    const d = jsonLdDates(route('example-paid-night-aa0002').event);
    expect(d.startDate).toBe('2026-12-05T20:00:00-08:00');
    expect(d.endDate).toBeUndefined();
  });
});

describe('AC-SEO-S3-03 eventEligible', () => {
  const forbid = [
    ['F5 members-only', 'example-members-aa0005'],
    ['F6 schools', 'example-no-school-aa0006'],
    ['F7 no venue', 'example-online-talk-aa0007'],
    ['F8 venue only', 'example-venue-only-aa0008'],
    ['F9 span > 3 days', 'example-long-class-aa0009'],
    ['M1 ended', 'example-ended-show-aa0101'],
    ['M3 cancelled-ended', 'example-cancelled-old-aa0103'],
  ] as const;

  it.each(forbid)('%s → null', (_label, slug) => {
    const r = route(slug);
    if (slug !== 'example-ended-show-aa0101' && slug !== 'example-cancelled-old-aa0103') {
      expect(isIndexableState(r.state)).toBe(true);
      // F7 is the no-venue rule; every other indexable case (F5, F6, F8, F9) has a venue, so null comes from its own rule.
      if (slug !== 'example-online-talk-aa0007') {
        expect(r.event.venue).toBeTruthy();
      }
      if (slug === 'example-venue-only-aa0008') {
        expect(r.event.venue).toBe('Example Room');
        expect(r.event.address).toBeNull();
        expect(r.event.town).toBeNull();
      }
    }
    expect(eventJsonLd(r)).toBeNull();
  });

  it('F3 and 5-day all-day are eligible', () => {
    expect(eventJsonLd(route('example-winter-fest-aa0003'))).not.toBeNull();
    expect(eventJsonLd(route('example-market-days-aa0104'))).not.toBeNull();
  });

  it('M2 cancelled uses EventCancelled', () => {
    const o = eventJsonLd(route('example-cancelled-aa0102')) as { eventStatus: string };
    expect(o.eventStatus).toBe('https://schema.org/EventCancelled');
  });
});

describe('AC-SEO-S3-04 eventJsonLd properties', () => {
  // Spec_SEO A5 lifts image, organizer and paid offers; these stay banned (facts we never hold).
  const banned = ['eventAttendanceMode', 'performer', 'previousStartDate', 'availability', 'validFrom'];

  it('F2 NV region and F1 CA', () => {
    const f2 = eventJsonLd(route('example-paid-night-aa0002')) as {
      location: { address: { addressRegion?: string }; name: string };
    };
    expect(f2.location.address.addressRegion).toBe('NV');
    const f1 = eventJsonLd(route('example-free-show-aa0001')) as {
      location: { address: { addressRegion?: string }; name: string };
      offers: { price: number; priceCurrency: string; url?: string };
    };
    expect(f1.location.address.addressRegion).toBe('CA');
    expect(f1.location.name).toBe('Example Hall');
    expect(f1.offers).toEqual({ '@type': 'Offer', price: 0, priceCurrency: 'USD', url: 'https://example.org/tickets/1' });
  });

  it('F11 omits addressRegion', () => {
    const o = eventJsonLd(route('example-no-area-aa0011')) as {
      location: { address: { addressRegion?: string } };
    };
    expect(o.location.address.addressRegion).toBeUndefined();
  });

  it('M4 free manifest offers without url', () => {
    const o = eventJsonLd(route('example-market-days-aa0104')) as {
      offers?: { url?: string; price?: number };
    };
    expect(o.offers?.url).toBeUndefined();
    expect(o.offers?.price).toBe(0);
  });

  it('A5-3 F2 paid 15–20 with tickets: lowest price, USD, ticket url', () => {
    expect((eventJsonLd(route('example-paid-night-aa0002')) as { offers?: unknown }).offers).toEqual({
      '@type': 'Offer',
      price: 15,
      priceCurrency: 'USD',
      url: 'https://example.org/tickets/2',
    });
  });

  it('A5-3 donation and unknown price: url-only offer with a ticket link, none without (supersedes A2-8)', () => {
    const f1 = route('example-free-show-aa0001');
    for (const priceKind of ['donation', 'unknown'] as const) {
      const withTicket = eventJsonLd({ ...f1, event: { ...f1.event, priceKind } }) as { offers?: unknown } | null;
      expect(withTicket!.offers).toEqual({ '@type': 'Offer', url: 'https://example.org/tickets/1' });
      const none = eventJsonLd({ ...f1, event: { ...f1.event, priceKind, ticketUrl: null } }) as { offers?: unknown } | null;
      expect(none).not.toBeNull();
      expect(none!.offers).toBeUndefined();
    }
  });

  it('no Event object anywhere in the fixture carries a banned key, at any depth (A2-8)', () => {
    const hits: string[] = [];
    const sweep = (v: unknown, path: string) => {
      if (Array.isArray(v)) v.forEach((x, i) => sweep(x, `${path}[${i}]`));
      else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          if (banned.includes(k)) hits.push(`${path}.${k}`);
          sweep(x, `${path}.${k}`);
        }
      }
    };
    let n = 0;
    for (const [slug, r] of routes()) {
      const o = eventJsonLd(r);
      if (!o) continue;
      n++;
      sweep(o, slug);
    }
    expect(n).toBeGreaterThanOrEqual(20);
    expect(hits).toEqual([]);
  });

  it('never includes banned keys; geo only with both coordinates', () => {
    for (const slug of ['example-free-show-aa0001', 'example-online-talk-aa0007']) {
      const o = eventJsonLd(route(slug));
      if (!o) continue;
      for (const k of banned) expect(o).not.toHaveProperty(k);
    }
    const noCoords = placeJsonLd(route('example-online-talk-aa0007').event) as { geo?: unknown };
    expect(noCoords.geo).toBeUndefined();
    const withCoords = placeJsonLd(route('example-free-show-aa0001').event) as { geo?: { latitude: number } };
    expect(withCoords.geo?.latitude).toBeDefined();
  });
});
describe('AC-SEO-A5-02 offersJsonLd', () => {
  const base = { priceKind: 'unknown' as const, priceMin: null, ticketUrl: null };
  it('free without a ticket link → price 0 only', () => {
    expect(offersJsonLd({ ...base, priceKind: 'free' })).toEqual({ '@type': 'Offer', price: 0, priceCurrency: 'USD' });
  });
  it('paid with a price but no ticket link → price only', () => {
    expect(offersJsonLd({ ...base, priceKind: 'paid', priceMin: 25 })).toEqual({ '@type': 'Offer', price: 25, priceCurrency: 'USD' });
  });
  it('paid with no price and no ticket link → none (never a made-up price)', () => {
    expect(offersJsonLd({ ...base, priceKind: 'paid' })).toBeNull();
    expect(offersJsonLd({ ...base, priceKind: 'paid', priceMin: 0 })).toBeNull();
  });
  it('paid with no price but a ticket link → url only', () => {
    expect(offersJsonLd({ ...base, priceKind: 'paid', ticketUrl: 'https://example.org/t' })).toEqual({
      '@type': 'Offer',
      url: 'https://example.org/t',
    });
  });
  it('unsafe ticket link is dropped', () => {
    expect(offersJsonLd({ ...base, ticketUrl: 'javascript:alert(1)' })).toBeNull();
  });
  it('withUrl false (cancelled page) drops the ticket url', () => {
    expect(offersJsonLd({ ...base, priceKind: 'free', ticketUrl: 'https://example.org/t' }, false)).toEqual({
      '@type': 'Offer',
      price: 0,
      priceCurrency: 'USD',
    });
    expect(offersJsonLd({ ...base, ticketUrl: 'https://example.org/t' }, false)).toBeNull();
  });
  it('unknown price, no ticket → none', () => {
    expect(offersJsonLd(base)).toBeNull();
  });
});

describe('AC-SEO-A5-01 organizerJsonLd', () => {
  const homes = new Map([
    ['Host A', 'https://host-a.example/events'],
    ['Lister', 'https://lister.example/'],
    ['Host B', 'javascript:alert(1)'],
  ]);
  const hosts = { 'Host A': 'Host A Org', 'Host B': 'Host B Org' };
  it('host source → name and its own page', () => {
    expect(organizerJsonLd({ sources: ['Host A'] }, homes, hosts)).toEqual({
      '@type': 'Organization',
      name: 'Host A Org',
      url: 'https://host-a.example/events',
    });
  });
  it('a listing source is skipped; the first host source in order wins', () => {
    expect(organizerJsonLd({ sources: ['Lister', 'Host A', 'Host B'] }, homes, hosts)).toMatchObject({ name: 'Host A Org' });
    expect(organizerJsonLd({ sources: ['Host B', 'Host A'] }, homes, hosts)).toMatchObject({ name: 'Host B Org' });
  });
  it('no host source, or no sources → null (fail closed)', () => {
    expect(organizerJsonLd({ sources: ['Lister'] }, homes, hosts)).toBeNull();
    expect(organizerJsonLd({ sources: [] }, homes, hosts)).toBeNull();
    expect(organizerJsonLd({ sources: ['toString'] }, homes, hosts)).toBeNull();
  });
  it('url left out when the home is missing or unsafe', () => {
    expect(organizerJsonLd({ sources: ['Host B'] }, homes, hosts)).toEqual({ '@type': 'Organization', name: 'Host B Org' });
    expect(organizerJsonLd({ sources: ['Host A'] }, new Map(), hosts)).toEqual({ '@type': 'Organization', name: 'Host A Org' });
  });
  it('a host whose homepage is on another site (rec1, tahoe.com) → name only', () => {
    const h = new Map([['Truckee Donner Recreation & Park District programs', 'https://secure.rec1.com/CA/tdrpd/catalog']]);
    expect(organizerJsonLd({ sources: ['Truckee Donner Recreation & Park District programs'] }, h)).toEqual({
      '@type': 'Organization',
      name: 'Truckee Donner Recreation & Park District',
    });
    for (const s of HOME_NOT_HOST_DOMAIN) expect(Object.hasOwn(HOST_SOURCES, s)).toBe(true);
  });
  it('cancelled event: offer keeps the price, drops the ticket url', () => {
    const f1 = route('example-free-show-aa0001');
    const o = eventJsonLd({ ...f1, state: 'cancelled' }) as { offers?: unknown };
    expect(o.offers).toEqual({ '@type': 'Offer', price: 0, priceCurrency: 'USD' });
  });
  it('the real map: Alibi and an RMU curated night; listing sources never in it', () => {
    expect(organizerJsonLd({ sources: ['Alibi Ale Works (Truckee)'] })).toMatchObject({ name: 'Alibi Ale Works' });
    expect(organizerJsonLd({ sources: ['RMU Truckee: Trivia Night'] })).toMatchObject({ name: 'RMU Truckee' });
    expect(organizerJsonLd({ sources: ['Truckee Chamber of Commerce'] })).toBeNull();
    for (const s of LISTING_SOURCES) expect(Object.hasOwn(HOST_SOURCES, s)).toBe(false);
  });
  it('eventJsonLd: fixture source is not a host → no organizer; injected host → organizer with url', () => {
    const f1 = route('example-free-show-aa0001');
    expect(eventJsonLd(f1)).not.toHaveProperty('organizer');
    const o = eventJsonLd(f1, {
      sourceHomes: new Map([['Example Source A', 'https://example.org/calendars/a/']]),
      hosts: { 'Example Source A': 'Example Org' },
    }) as { organizer?: unknown };
    expect(o.organizer).toEqual({ '@type': 'Organization', name: 'Example Org', url: 'https://example.org/calendars/a/' });
  });
});

describe('AC-SEO-A5-03 image on every Event block', () => {
  it('site share card, absolute', () => {
    let n = 0;
    for (const r of routes().values()) {
      const o = eventJsonLd(r) as { image?: string[] } | null;
      if (!o) continue;
      n++;
      expect(o.image).toEqual(['https://truckeevibes.com/og/site.png']);
    }
    expect(n).toBeGreaterThanOrEqual(20);
  });
});
