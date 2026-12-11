'use client';

import Sheet from '@/components/ui/Sheet';
import type { FacetCounts } from '@/components/home/finderCounts';
import type { FilterState } from '@/lib/filters/state';
import FilterControls, { ClearFilters, LandAcknowledgement } from './FilterControls';

interface Props {
  state: FilterState;
  counts: FacetCounts | null;
  baseline: FacetCounts | null;
  resultCount: number;
  onChange(next: FilterState): void;
  onClear(): void;
  onClose(): void;
  returnFocusTo?: HTMLElement | null;
  /** A scoped area page already pins the area. */
  areas?: boolean;
}

export default function FilterSheet({ state, counts, baseline, resultCount, onChange, onClear, onClose, returnFocusTo, areas = true }: Props) {
  return (
    <Sheet
      label="Filters"
      onClose={onClose}
      onReturnFocus={returnFocusTo ? () => returnFocusTo.focus({ preventScroll: true }) : undefined}
    >
      <div className="sheet-in filter-sheet">
        <div className="filter-heading">
          <h2 className="etitle">Filters</h2>
          <ClearFilters state={state} onClear={onClear} />
          <button type="button" className="filter-close" aria-label="Close filters" onClick={onClose}>Close</button>
        </div>
        <FilterControls state={state} counts={counts} baseline={baseline} onChange={onChange} areas={areas} />
        <button type="button" className="btn primary filter-show" onClick={onClose}>
          Show {resultCount} {resultCount === 1 ? 'event' : 'events'}
        </button>
        <LandAcknowledgement />
      </div>
    </Sheet>
  );
}
