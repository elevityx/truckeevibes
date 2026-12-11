import { FilterIcon } from '@/components/list/icons';

/** "Filters (n)": opens the bottom sheet on phones. n is the same active-filter count "Clear filters (n)" shows. Hidden while `hidden`. */
export default function FilterButton({ count, onClick, hidden = false }: { count: number; onClick(from: HTMLButtonElement): void; hidden?: boolean }) {
  if (hidden) return null;
  return (
    <button type="button" className="btn fbtn" onClick={(event) => onClick(event.currentTarget)} aria-haspopup="dialog">
      <FilterIcon />
      Filters{count > 0 ? ` (${count})` : ''}
    </button>
  );
}
