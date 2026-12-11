// The counts the FinderBar shows: each is the number of rows in the list with every OTHER filter applied.
import type { VibeEvent } from '@/lib/data/types';
import { areaCounts, kindCounts } from '@/lib/data/firstPaint';
import { rankedChoices } from '@/lib/filters/choices';
import { REGION_TZ, applyFilters } from '@/lib/filters/predicates';
import { AREAS, EMPTY_FILTERS, type FilterState } from '@/lib/filters/state';

export interface FacetCounts {
  areas: Record<string, number>;
  kinds: Record<string, number>;
}

export interface FinderCounts extends FacetCounts {
  today: number;
  weekend: number;
  d7: number;
  free: number;
  kids: number;
  /** Upcoming rows in the list, no filter: the search placeholder. */
  total: number;
}

export function finderCounts(listEvents: readonly VibeEvent[], f: FilterState, now: number, tz: string = REGION_TZ): FinderCounts {
  const n = (over: Partial<FilterState>) => applyFilters(listEvents, { ...f, ...over }, now, tz).length;
  return {
    today: n({ when: 'today' }),
    weekend: n({ when: 'weekend' }),
    d7: n({ when: '7d' }),
    free: n({ free: true }),
    kids: n({ kids: true }),
    areas: areaCounts(applyFilters(listEvents, { ...f, areas: [] }, now, tz)),
    kinds: kindCounts(applyFilters(listEvents, { ...f, cats: [] }, now, tz)),
    total: applyFilters(listEvents, EMPTY_FILTERS, now, tz).length,
  };
}

/** The phone shortcuts show the top two areas and available selections, in count order. */
export function chipAreas(
  counts: Record<string, number> | null,
  selected: readonly string[],
  baseline: Record<string, number> | null = null,
): readonly string[] {
  const ranked = rankedChoices(AREAS, counts, baseline);
  return ranked.filter((area, index) => selected.includes(area) || (counts !== null && index < 2));
}
