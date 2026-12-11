'use client';

import { useId, useState, type ReactNode } from 'react';
import { CATEGORY_LABELS, CATEGORY_SLUGS } from '@/lib/categories';
import type { Area } from '@/lib/data/types';
import { rankedChoices } from '@/lib/filters/choices';
import { AREAS, AREA_LABELS, activeFilterCount, type FilterState } from '@/lib/filters/state';
import type { FacetCounts } from '@/components/home/finderCounts';

interface Props {
  state: FilterState;
  counts: FacetCounts | null;
  baseline?: FacetCounts | null;
  onChange(next: FilterState): void;
  /** A scoped area page already pins the area. */
  areas?: boolean;
}

export function ClearFilters({ state, onClear }: { state: FilterState; onClear(): void }) {
  const active = activeFilterCount(state) > 0;
  return (
    <button type="button" className="filter-clear" aria-disabled={!active} onClick={() => { if (active) onClear(); }}>
      Clear all
    </button>
  );
}

function Foldout({ name, summary, initiallyOpen = false, children }: {
  name: string;
  summary: string;
  initiallyOpen?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <section className="filter-fold">
      <button type="button" className="filter-fold-toggle" aria-expanded={open} aria-controls={id} aria-labelledby={`${id}-name`} aria-describedby={`${id}-summary`} onClick={() => setOpen(!open)}>
        <span className="filter-fold-text">
          <strong id={`${id}-name`}>{name}</strong>
          <span id={`${id}-summary`}>{summary}</span>
        </span>
        <span className="filter-fold-mark" aria-hidden="true">{open ? '−' : '+'}</span>
      </button>
      <div id={id} role="group" aria-labelledby={`${id}-name`} hidden={!open}>
        {open && children}
      </div>
    </section>
  );
}

function Choices<T extends string>({ choices, selected, counts, baseline, labels, empty, onToggle }: {
  choices: readonly T[];
  selected: readonly T[];
  counts: Record<string, number> | null;
  baseline: Record<string, number> | null;
  labels: Readonly<Record<T, string>>;
  empty: string;
  onToggle(choice: T): void;
}) {
  const available = rankedChoices(choices, counts, baseline);
  const unavailable = selected.filter((choice) => !available.includes(choice));
  return (
    <>
      {unavailable.map((choice) => (
        <button key={choice} type="button" className="filter-remove" onClick={(event) => {
          const toggle = event.currentTarget.closest('.filter-fold')?.querySelector<HTMLButtonElement>('.filter-fold-toggle');
          if (document.activeElement === event.currentTarget) toggle?.focus();
          onToggle(choice);
        }}>
          Remove {labels[choice]}
        </button>
      ))}
      {available.length === 0 ? <p className="small filter-empty">{empty}</p> : (
        <ul className="filter-choices">
          {available.map((choice) => (
            <li key={choice}>
              <label className="filter-choice">
                <input type="checkbox" checked={selected.includes(choice)} onChange={() => onToggle(choice)} />
                <span className="bx" aria-hidden="true" />
                <span>{labels[choice]}</span>
                {counts && <span className="n">{counts[choice]}</span>}
              </label>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const selectedLabels = (values: readonly string[], labels: Readonly<Record<string, string>>, empty: string) =>
  values.map((value) => labels[value]).join(', ') || empty;

/** The same foldout controls in the desktop rail and phone sheet. */
export default function FilterControls({ state, counts, baseline, onChange, areas = true }: Props) {
  const toggleArea = (a: Area) =>
    onChange({ ...state, areas: state.areas.includes(a) ? state.areas.filter((x) => x !== a) : AREAS.filter((x) => x === a || state.areas.includes(x)) });
  const toggleCat = (c: string) =>
    onChange({ ...state, cats: state.cats.includes(c) ? state.cats.filter((x) => x !== c) : CATEGORY_SLUGS.filter((x) => x === c || state.cats.includes(x)) });
  const options = [state.free ? 'Free events only' : '', state.kids ? 'Kids OK' : ''].filter(Boolean);
  return (
    <div className="fctl">
      {areas && (
        <Foldout name="Area" summary={selectedLabels(state.areas, AREA_LABELS, 'All areas')} initiallyOpen>
          <Choices choices={AREAS} selected={state.areas} counts={counts?.areas ?? null} baseline={baseline?.areas ?? null} labels={AREA_LABELS} empty="No matching areas." onToggle={toggleArea} />
        </Foldout>
      )}
      <Foldout name="Kind" summary={selectedLabels(state.cats, CATEGORY_LABELS, 'All kinds')} initiallyOpen={!areas}>
        <Choices choices={CATEGORY_SLUGS} selected={state.cats} counts={counts?.kinds ?? null} baseline={baseline?.kinds ?? null} labels={CATEGORY_LABELS} empty="No matching kinds." onToggle={toggleCat} />
      </Foldout>
      <Foldout name="Options" summary={options.join(', ') || 'Any event'}>
        <button type="button" className="sw" role="switch" aria-checked={state.free} onClick={() => onChange({ ...state, free: !state.free })}>
          <span className="tr" aria-hidden="true" />
          <span>Free events only</span>
        </button>
        <button type="button" className="sw" role="switch" aria-checked={state.kids} onClick={() => onChange({ ...state, kids: !state.kids })}>
          <span className="tr" aria-hidden="true" />
          <span>Kids OK</span>
        </button>
      </Foldout>
    </div>
  );
}

export function LandAcknowledgement() {
  return <p className="small filter-ack">Truckee sits on the ancestral homeland of the Washoe (Wašiw) people.</p>;
}
