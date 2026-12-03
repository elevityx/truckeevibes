import type { Snapshot } from '@/components/list/snapshot';
import type { VibeEvent } from '@/lib/data/types';
import type { Manifest, ManifestFacts } from '../../../scripts/lib/manifest';
import { type EventPageState, pageStateAt } from './liveness';

export const SLUG_RE = /^[a-z0-9-]{3,80}$/;
export const PLACEHOLDER_SLUG = 'none-000000';

export interface EventRoute {
  slug: string;
  state: EventPageState;
  event: VibeEvent;
  fromList: boolean;
}

export interface RouteWarnings {
  badSlug: number;
  upcomingMissing: number;
  redirectDropped: number;
}

function factsToEvent(p: ManifestFacts): VibeEvent {
  return {
    id: '',
    slug: p.slug,
    title: p.title,
    summary: p.summary,
    startsAt: p.startsAt,
    endsAt: p.endsAt,
    allDay: p.allDay,
    startDate: p.startDate,
    endDate: p.endDate,
    timeKnown: p.timeKnown,
    venue: p.venue,
    address: p.address,
    town: p.town,
    area: null,
    lat: p.lat,
    lng: p.lng,
    categories: p.categories,
    priceKind: p.priceKind,
    priceMin: p.priceMin,
    priceMax: p.priceMax,
    age: p.age,
    featured: false,
    url: p.url,
    ticketUrl: null,
    sources: p.sources,
  };
}

export function eventRoutes(
  snapshot: Snapshot,
  manifest: Manifest,
  builtAtMs: number,
): { routes: Map<string, EventRoute>; redirects: { from: string; to: string }[]; warnings: RouteWarnings } {
  const bySlug = new Map(snapshot.events.map((e) => [e.slug, e] as const));
  const routes = new Map<string, EventRoute>();
  const warnings: RouteWarnings = { badSlug: 0, upcomingMissing: 0, redirectDropped: 0 };
  const at = builtAtMs;

  for (const p of manifest.pages) {
    if (!SLUG_RE.test(p.slug) || routes.has(p.slug)) {
      warnings.badSlug++;
      continue;
    }
    if (p.pageState === 'upcoming') {
      const e = bySlug.get(p.slug);
      if (!e) {
        warnings.upcomingMissing++;
        continue;
      }
      routes.set(p.slug, { slug: p.slug, state: pageStateAt(false, e, at), event: e, fromList: true });
    } else {
      const inSnap = bySlug.has(p.slug);
      const e = bySlug.get(p.slug) ?? factsToEvent(p);
      routes.set(p.slug, {
        slug: p.slug,
        state: pageStateAt(p.pageState === 'cancelled', e, at),
        event: e,
        fromList: inSnap,
      });
    }
  }

  const redirects: { from: string; to: string }[] = [];
  const sorted = [...manifest.redirects].sort((a, b) => a.slug.localeCompare(b.slug));
  for (const r of sorted) {
    if (SLUG_RE.test(r.slug) && SLUG_RE.test(r.redirectSlug) && routes.has(r.redirectSlug) && !routes.has(r.slug)) {
      redirects.push({ from: r.slug, to: r.redirectSlug });
    } else {
      warnings.redirectDropped++;
    }
  }

  return { routes, redirects, warnings };
}