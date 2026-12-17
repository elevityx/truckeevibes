import type { Snapshot } from '@/components/list/snapshot';
import type { VibeEvent } from '@/lib/data/types';
import { AREA_DEFS, AREA_MIN, type AreaDef } from '@/lib/areas';
import { matchesWhen, REGION_TZ } from '@/lib/filters/predicates';
import { WHEN_PAGES, type WhenPage } from './when';
import { LISTS, type ListSlug } from '@/lib/lists';
import { localDate } from '@/lib/time/pacific';
import type { Manifest, ManifestFacts } from '../../../scripts/lib/manifest';
import { type EventPageState, isOnAt, pageStateAt } from './liveness';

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
/** SEO S5: one per list except All. `count` = events still on at build matching the list; `indexable` = count >= 1. */
export interface ListRoute {
  slug: Exclude<ListSlug, 'all'>;
  path: string;
  count: number;
  /** Pacific date (YYYY-MM-DD) of the last start, or null. */
  last: string | null;
  indexable: boolean;
}

/** SEO S5: one per area. `count` = events still on at build in the area; `indexable` = count >= AREA_MIN (owner Q1: 10). */
export interface AreaRoute {
  def: AreaDef;
  path: string;
  count: number;
  last: string | null;
  indexable: boolean;
}

export const STATIC_PAGES = ['/', '/about/', '/sources/', '/submit/', '/bot/', '/privacy/', '/developers/'] as const;

function tally(events: readonly VibeEvent[]): { count: number; last: string | null } {
  let last: string | null = null;
  for (const e of events) {
    const d = localDate(Date.parse(e.startsAt), REGION_TZ);
    if (last === null || d > last) last = d;
  }
  return { count: events.length, last };
}

const liveAt = (snapshot: Snapshot, builtAtMs: number) => snapshot.events.filter((e) => isOnAt(e, builtAtMs));

/** All 7 lists (All excluded), in LISTS order. */
export function listRoutes(snapshot: Snapshot, builtAtMs: number): ListRoute[] {
  const live = liveAt(snapshot, builtAtMs);
  return LISTS.filter((l) => l.slug !== 'all').map((l) => {
    const t = tally(live.filter((e) => l.match(e)));
    return { slug: l.slug as Exclude<ListSlug, 'all'>, path: l.path, ...t, indexable: t.count >= 1 };
  });
}

/** All 7 areas, in AREA_DEFS order. */
export function areaRoutes(snapshot: Snapshot, builtAtMs: number): AreaRoute[] {
  const live = liveAt(snapshot, builtAtMs);
  return AREA_DEFS.map((def) => {
    const t = tally(live.filter((e) => e.area === def.area));
    return { def, path: `/area/${def.slug}/`, ...t, indexable: t.count >= AREA_MIN };
  });
}

/** SEO S8: `/this-week/` and `/this-weekend/`. */
export interface WhenRoute {
  page: WhenPage;
  path: string;
  count: number;
  indexable: boolean;
}

export function whenRoutes(snapshot: Snapshot, builtAtMs: number): WhenRoute[] {
  const live = liveAt(snapshot, builtAtMs);
  return WHEN_PAGES.map((def) => {
    const count = live.filter((e) => matchesWhen(e, def.when, builtAtMs)).length;
    return { page: def.slug, path: def.path, count, indexable: count >= 1 };
  });
}
