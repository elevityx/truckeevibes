'use client';

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import WhenRow, { hasWhenShortcut, whenLabel } from '@/components/filters/WhenRow';
import { CalendarIcon, ChevDownIcon, FilterIcon, SearchIcon, XIcon } from '@/components/list/icons';
import { CATEGORY_LABELS } from '@/lib/categories';
import { AREAS, AREA_LABELS, AREA_SHORT, cleanQuery, type FilterState } from '@/lib/filters/state';
import { chipAreas, type FinderCounts } from './finderCounts';

export interface FinderSearch {
  flush(): void;
  reset(q: string): void;
  focus(): void;
}

interface Props {
  filters: FilterState;
  searchRef?: Ref<FinderSearch>;
  /** null = counts unknown (empty snapshot, live not loaded): none are shown. */
  counts: Partial<FinderCounts> | null;
  /** Incomplete snapshots cannot establish that an area has no matches. */
  areaCounts?: Record<string, number> | null;
  areaBaseline?: Record<string, number> | null;
  showAreas?: boolean;
  minDate: string;
  maxDate: string;
  tz: string;
  onChange(next: FilterState): void;
  onMore(from: HTMLButtonElement): void;
  /** Phone header B: whether the When panel is open (local state in ListApp). Default false. */
  whenOpen?: boolean;
  onToggleWhen?(): void;
  /** false on when pages (SEO S8): hide When pills and the phone When button. Default true. */
  showWhen?: boolean;
  /** The list index (Tiles), rendered between the phone search row and the desktop search. */
  lists?: ReactNode;
}

const SEARCH_IDLE_MS = 250;

function activeChips(filters: FilterState, showWhen: boolean, tz: string) {
  const chips: { key: string; label: string; clear: Partial<FilterState>; phoneOnly?: boolean }[] = [];
  if (showWhen && filters.when) chips.push({ key: 'when', label: whenLabel(filters.when, tz), clear: { when: null }, phoneOnly: hasWhenShortcut(filters.when) });
  if (filters.free) chips.push({ key: 'free', label: 'Free only', clear: { free: false } });
  if (filters.kids) chips.push({ key: 'kids', label: 'Kids OK', clear: { kids: false } });
  for (const area of filters.areas) {
    chips.push({ key: `area:${area}`, label: AREA_LABELS[area], clear: { areas: filters.areas.filter((a) => a !== area) } });
  }
  for (const cat of filters.cats) {
    chips.push({ key: `cat:${cat}`, label: CATEGORY_LABELS[cat], clear: { cats: filters.cats.filter((c) => c !== cat) } });
  }
  return chips;
}

/**
 * The finder (canvas "Find an event"): search, When pills, and the Free / Kids OK switches (desktop) or the sideways chip row (phone).
 * The search text is local state; the URL and the list follow after 250 ms idle.
 */
export default function FinderBar({
  filters,
  searchRef,
  counts,
  areaCounts = counts?.areas ?? null,
  areaBaseline = null,
  showAreas = true,
  minDate,
  maxDate,
  tz,
  onChange,
  onMore,
  whenOpen = false,
  onToggleWhen,
  showWhen = true,
  lists,
}: Props) {
  const [text, setText] = useState(filters.q);
  const section = useRef<HTMLElement>(null);
  const latest = useRef(filters);
  const send = useRef(onChange);
  useEffect(() => {
    latest.current = filters;
    send.current = onChange;
  });
  // An outside change (the URL arriving after mount, "Clear filters", back/forward) replaces what is typed.
  const [seenQ, setSeenQ] = useState(filters.q);
  if (seenQ !== filters.q) {
    setSeenQ(filters.q);
    if (cleanQuery(text) !== filters.q) setText(filters.q);
  }
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const pendingQuery = useRef<string | null>(null);
  const takePendingSearch = useCallback(() => {
    clearTimeout(timer.current);
    const q = pendingQuery.current;
    pendingQuery.current = null;
    return q;
  }, []);
  const commitSearch = useCallback(() => {
    const q = takePendingSearch();
    if (q !== null && q !== latest.current.q) send.current({ ...latest.current, q });
  }, [takePendingSearch]);
  const resetSearch = useCallback((q: string) => {
    takePendingSearch();
    setText(q);
  }, [takePendingSearch]);
  const focusSearch = useCallback(() => {
    const inputs = section.current?.querySelectorAll<HTMLInputElement>('input[type="search"]');
    Array.from(inputs ?? []).find((input) => input.getClientRects().length > 0)?.focus();
  }, []);
  useImperativeHandle(searchRef, () => ({ flush: commitSearch, reset: resetSearch, focus: focusSearch }), [commitSearch, resetSearch, focusSearch]);

  const onText = (v: string) => {
    setText(v);
    pendingQuery.current = cleanQuery(v);
    clearTimeout(timer.current);
    timer.current = setTimeout(commitSearch, SEARCH_IDLE_MS);
  };

  const num = (n: number | undefined) => (n !== undefined ? <> <span className="n">{n}</span></> : null);
  const toggleArea = (a: string) =>
    onChange({ ...filters, areas: filters.areas.includes(a) ? filters.areas.filter((x) => x !== a) : AREAS.filter((x) => x === a || filters.areas.includes(x)) });
  const chips = activeChips(filters, showWhen, tz);
  const removeChip = (button: HTMLButtonElement, clear: Partial<FilterState>) => {
    // Commit pending typing together with this change so neither update can overwrite the other.
    const q = takePendingSearch() ?? filters.q;
    if (document.activeElement === button) {
      const neighbor = [button.nextElementSibling, button.previousElementSibling]
        .find((node) => node instanceof HTMLButtonElement && getComputedStyle(node).display !== 'none');
      if (neighbor instanceof HTMLButtonElement) neighbor.focus();
      else focusSearch();
    }
    onChange({ ...filters, q, ...clear });
  };
  const clearSearch = () => {
    resetSearch('');
    if (filters.q) onChange({ ...filters, q: '' });
    focusSearch();
  };

  const search = (cls: string) => (
    <div className={cls}>
      <label className="search-field">
        <SearchIcon />
        <input
          type="search"
          name="q"
          value={text}
          maxLength={80}
          autoComplete="off"
          placeholder={counts?.total !== undefined ? `Search ${counts.total} ${counts.total === 1 ? 'event' : 'events'}` : 'Search events'}
          aria-label="Search events"
          onChange={(e) => onText(e.target.value)}
        />
      </label>
      {text && <button type="button" className="search-clear" aria-label="Clear search" onClick={clearSearch}><XIcon /></button>}
    </div>
  );
  const filtersButton = (cls: string) => (
    <button type="button" className={cls} aria-haspopup="dialog" onClick={(event) => onMore(event.currentTarget)}>
      <FilterIcon /> Filters
    </button>
  );

  return (
    <section ref={section} className={`find${whenOpen ? ' open' : ''}`} aria-label="Find an event">
      <div className="srow-p">
        {search('search')}
        {showWhen && (
          <button type="button" className="whenbtn" aria-expanded={whenOpen} aria-controls="find-panel" onClick={() => onToggleWhen?.()}>
            <span className="ic">
              <CalendarIcon />
            </span>
            When
            <span className="cv">
              <ChevDownIcon />
            </span>
          </button>
        )}
        {filtersButton('finder-filters-btn')}
      </div>
      {lists}
      {search('search srch-d')}
      <div id="find-panel" className="fpanel">
        {showWhen && (
          <div className="band b-dates">
            <p className="band-lbl" aria-hidden="true">
              When
            </p>
            <WhenRow
              when={filters.when}
              minDate={minDate}
              maxDate={maxDate}
              tz={tz}
              counts={counts}
              onChange={(w) => onChange({ ...filters, when: w })}
            />
          </div>
        )}
        <div className="band b-filters">
          <p className="band-lbl" aria-hidden="true">
            Quick filters
          </p>
          <div className="switches">
            <button type="button" className="sw" role="switch" aria-checked={filters.free} onClick={() => onChange({ ...filters, free: !filters.free })}>
              <span className="tr" aria-hidden="true" />
              <span className="lab">
                Free only{num(counts?.free)}
              </span>
            </button>
            <button type="button" className="sw" role="switch" aria-checked={filters.kids} onClick={() => onChange({ ...filters, kids: !filters.kids })}>
              <span className="tr" aria-hidden="true" />
              <span className="lab">
                Kids OK{num(counts?.kids)}
              </span>
            </button>
            {filtersButton('finder-filters-btn finder-filters-tablet')}
          </div>
          <div className="chiprow" role="group" aria-label="Quick filters">
            <button type="button" className="chip" aria-pressed={filters.free} onClick={() => onChange({ ...filters, free: !filters.free })}>
              Free{num(counts?.free)}
            </button>
            <button type="button" className="chip" aria-pressed={filters.kids} onClick={() => onChange({ ...filters, kids: !filters.kids })}>
              Kids{num(counts?.kids)}
            </button>
            {showAreas && chipAreas(areaCounts, filters.areas, areaBaseline).map((a) => (
              <button key={a} type="button" className="chip" aria-pressed={filters.areas.includes(a)} onClick={() => toggleArea(a)}>
                {AREA_SHORT[a]}
                {num(areaCounts?.[a])}
              </button>
            ))}
            <button type="button" className="chip" aria-haspopup="dialog" onClick={(event) => onMore(event.currentTarget)}>
              {showAreas ? 'More areas' : 'More filters'}
            </button>
          </div>
        </div>
      </div>
      {chips.length > 0 && (
        <div className={`active-filters${chips.every(({ phoneOnly }) => phoneOnly) ? ' finder-phone-only' : ''}`} role="group" aria-label="Active filters">
          {chips.map(({ key, label, clear, phoneOnly }) => (
            <button
              key={key}
              type="button"
              className={phoneOnly ? 'finder-phone-only' : undefined}
              aria-label={`Remove ${label} filter`}
              onClick={(event) => removeChip(event.currentTarget, clear)}
            >
              <span>{label}</span>
              <XIcon />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
