import FilterControls, { ClearFilters, LandAcknowledgement } from '@/components/filters/FilterControls';
import type { FacetCounts } from '@/components/home/finderCounts';
import type { FilterState } from '@/lib/filters/state';

interface Props {
  counts: FacetCounts | null;
  baseline?: FacetCounts | null;
  filters: FilterState;
  onChange(next: FilterState): void;
  onClear(): void;
  /** A scoped area page already pins the area. */
  areas?: boolean;
}

/** The desktop filter rail (>= 1024 px). */
export default function Rail({ counts, baseline = null, filters, onChange, onClear, areas = true }: Props) {
  return (
    <aside className="rail" aria-label="Filters">
      <div className="filter-heading">
        <h2 className="h2">Filters</h2>
        <ClearFilters state={filters} onClear={onClear} />
      </div>
      <FilterControls state={filters} counts={counts} baseline={baseline} onChange={onChange} areas={areas} />
      <LandAcknowledgement />
    </aside>
  );
}
