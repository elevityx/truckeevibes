'use client';

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import WhenRow from '@/components/filters/WhenRow';
import { CalendarIcon, ChevDownIcon, SearchIcon } from '@/components/list/icons';
import { AREAS, AREA_SHORT, activeFilterCount, cleanQuery, type FilterState } from '@/lib/filters/state';
import { chipAreas, type FinderCounts } from './finderCounts';

interface Props {
  filters: FilterState;
  /** Let row activation commit any text still inside the debounce window. */
  flushSearchRef?: Ref<() => void>;
  /** null = counts unknown (empty snapshot, live not loaded): none are shown. */
  counts: FinderCounts | null;
  minDate: string;
  maxDate: string;
  tz: string;
  onChange(next: FilterState): void;
  /** Phone "More areas": opens the filter sheet. */
  onMore(): void;
  /** Phone header B: whether the When panel is open (local state in ListApp). Default false. */
  whenOpen?: boolean;
  onToggleWhen?(): void;
  /** false on when pages (SEO S8): hide When pills and the phone When button. Default true. */
  showWhen?: boolean;
  /** The list index (Tiles), rendered between the phone search row and the desktop search. */
  lists?: ReactNode;
}

const SEARCH_IDLE_MS = 250;

/**
 * The finder (canvas "Find an event"): search, When pills, and the Free / Kids OK switches (desktop) or the sideways chip row (phone).
 * The search text is local state; the URL and the list follow after 250 ms idle.
 */
export default function FinderBar({
  filters,
  flushSearchRef,
  counts,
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
  const commitSearch = useCallback(() => {
    clearTimeout(timer.current);
    const q = pendingQuery.current;
    pendingQuery.current = null;
    if (q !== null && q !== latest.current.q) send.current({ ...latest.current, q });
  }, []);
  useImperativeHandle(flushSearchRef, () => commitSearch, [commitSearch]);

  const onText = (v: string) => {
    setText(v);
    pendingQuery.current = cleanQuery(v);
    clearTimeout(timer.current);
    timer.current = setTimeout(commitSearch, SEARCH_IDLE_MS);
  };

  const num = (n: number | undefined) => (counts && n !== undefined ? <> <span className="n">{n}</span></> : null);
  const toggleArea = (a: string) =>
    onChange({ ...filters, areas: filters.areas.includes(a) ? filters.areas.filter((x) => x !== a) : AREAS.filter((x) => x === a || filters.areas.includes(x)) });
  const nHint = activeFilterCount(filters) - (cleanQuery(filters.q) ? 1 : 0);

  const search = (cls: string) => (
    <label className={cls}>
      <SearchIcon />
      <input
        type="search"
        name="q"
        value={text}
        maxLength={80}
        autoComplete="off"
        placeholder={counts ? `Search ${counts.total} ${counts.total === 1 ? 'event' : 'events'}` : 'Search events'}
        aria-label="Search events"
        onChange={(e) => onText(e.target.value)}
      />
    </label>
  );

  return (
    <section className={`find${whenOpen ? ' open' : ''}`} aria-label="Find an event">
      <div className="srow-p">
        {search('search')}
        {showWhen && (
          <button type="button" className="whenbtn" aria-expanded={whenOpen} aria-controls="find-panel" onClick={() => onToggleWhen?.()}>
            <span className="ic">
              <CalendarIcon />
            </span>
            When
            {!whenOpen && nHint > 0 && (
              <>
                <span className="n whenn"> {nHint}</span>
                <span className="sr-only"> filters on</span>
              </>
            )}
            <span className="cv">
              <ChevDownIcon />
            </span>
          </button>
        )}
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
          </div>
          <div className="chiprow" role="group" aria-label="Quick filters">
            <button type="button" className="chip" aria-pressed={filters.free} onClick={() => onChange({ ...filters, free: !filters.free })}>
              Free{num(counts?.free)}
            </button>
            <button type="button" className="chip" aria-pressed={filters.kids} onClick={() => onChange({ ...filters, kids: !filters.kids })}>
              Kids{num(counts?.kids)}
            </button>
            {chipAreas(counts?.areas ?? {}, filters.areas).map((a) => (
              <button key={a} type="button" className="chip" aria-pressed={filters.areas.includes(a)} onClick={() => toggleArea(a)}>
                {AREA_SHORT[a]}
                {num(counts?.areas[a])}
              </button>
            ))}
            <button type="button" className="chip" aria-haspopup="dialog" onClick={onMore}>
              More areas
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}