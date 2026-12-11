'use client';

import dynamic from 'next/dynamic';
import { SITE_EVENT_DAYS } from '@/lib/data/eventWindow';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import FilterButton from '@/components/filters/FilterButton';
import FinderBar, { type FinderSearch } from '@/components/home/FinderBar';
import { finderCounts } from '@/components/home/finderCounts';
import Hero from '@/components/home/Hero';
import PicksRow from '@/components/home/PicksRow';
import Tiles from '@/components/home/Tiles';
import { supabaseConfigured } from '@/config/public-env';
import type { BuildCounts } from '@/lib/data/firstPaint';
import { applyFilters, matchesWhen, REGION_TZ, withSpan } from '@/lib/filters/predicates';
import { AREA_LABELS, EMPTY_FILTERS, activeFilterCount, filtersToSearch, pageUrl, parseFilters, type FilterState } from '@/lib/filters/state';
import type { Area } from '@/lib/data/types';
import { HOME_TITLE, listTitle } from '@/lib/seo/meta';
import { rangeLabel, whenDays, whenLede, whenTitle, type WhenPage } from '@/lib/seo/when';
import { LISTS, listBySlug, type ListSlug } from '@/lib/lists';
import { orderNights, visibleNights, type RegularNight } from '@/lib/regularNights';
import RegularNights from './RegularNights';
import type { Pick as PickItem } from '@/lib/picks';
import { addDays, formatDay, formatTimes, localDate } from '@/lib/time/pacific';
import { CLOCK_TICK_MS, useClock } from '@/lib/time/useClock';
import DayGroup from './DayGroup';
import { chooseView, homeModel, refreshNotice } from './homeModel';
import { initialLoad, liveFailedLoad, liveLoaded, retryLoad } from './listLoad';
import Crumb from './Crumb';
import { EmptyState, ErrorState, LoadingState, NoResultsState, ScopeEmptyState, WhenEmptyState } from './ListStates';
import Rail from './Rail';
import type { Snapshot, SnapshotSource } from './snapshot';
import { eventPagePath, utmSearch } from './links';
import { SLUG_RE } from '@/lib/seo/routes';
import './shared.css';
import './list.css';

const TZ = REGION_TZ;
/** The date picker reaches this many days ahead (R1c). */
const DATE_WINDOW_DAYS = SITE_EVENT_DAYS;
// The sheets open on interaction only: keep them out of the first-paint bundle.
const FilterSheet = dynamic(() => import('@/components/filters/FilterSheet'));
const EventSheet = dynamic(() => import('./EventSheet'));

interface Props {
  list: ListSlug;
  initialSnapshot: Pick<Snapshot, 'builtAt' | 'events'>;
  counts: BuildCounts;
  /** Our picks, already joined to events at build (src/lib/picks.ts). */
  picks: readonly PickItem[];
  /** SEO S5: `home` (/), `list` (/music/ …), `area` (/area/<slug>/) or `when` (/this-week/, /this-weekend/). */
  mode?: 'home' | 'list' | 'area' | 'when';
  /** Area pages: only this area's events. */
  area?: Area;
  /** Area pages: the hero head (h1 and intro). */
  head?: { title: string; lede: string };
  /** When pages: the time window and page slug (both required in `when` mode). */
  when?: '7d' | 'weekend';
  whenPage?: WhenPage;
}

/** The document title for a list switched in place (All = the home title). */
const titleFor = (slug: ListSlug) => (slug === 'all' ? HOME_TITLE : listTitle(listBySlug(slug) ?? LISTS[0]));

/** The public list: first paint from the build snapshot, then the live read. Filters and the open event live in the URL. */
export default function ListApp({ list, initialSnapshot, counts, picks, mode = 'home', area, head, when, whenPage }: Props) {
  // The first render uses the build time as "now" so server and hydration agree; the real clock takes over right after mount.
  const builtMs = initialSnapshot.builtAt ? Date.parse(initialSnapshot.builtAt) : 0;
  const now = useClock(CLOCK_TICK_MS, builtMs);
  const [load, setLoad] = useState(() => initialLoad(initialSnapshot, supabaseConfigured()));
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [active, setActive] = useState<ListSlug>(list);
  const [eventId, setEventId] = useState<string | null>(null);
  const [filterOpener, setFilterOpener] = useState<HTMLButtonElement | null>(null);
  const [toast, setToast] = useState('');
  const [whenOpen, setWhenOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [liveSources, setLiveSources] = useState<SnapshotSource[] | null>(null);
  const ready = useRef(false);
  const sheetOrigin = useRef<{ key: string; opener: HTMLElement; x: number; y: number } | null>(null);
  const closingSheet = useRef(false);
  const searchRef = useRef<FinderSearch>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // The floating Filters button only appears once the finder has scrolled out of view (it would sit on the first screen's content).
  const finderRef = useRef<HTMLDivElement>(null);
  const [finderInView, setFinderInView] = useState(true);
  const [nights, setNights] = useState<RegularNight[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const nightsLoaded = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const el = finderRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => setFinderInView(entries.some((e) => e.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Filters and ?event= come from the URL after mount (the static export has no search string at build time).
  useEffect(() => {
    const t = setTimeout(() => {
      setHydrated(true);
      const s = new URLSearchParams(window.location.search).get('e');
      if (s && SLUG_RE.test(s)) {
        location.replace(eventPagePath(s) + utmSearch(window.location.search));
        return;
      }
      const parsed = parseFilters(window.location.search);
      const id = new URLSearchParams(window.location.search).get('event');
      if (mode === 'when') {
        const cleared = { ...parsed, when: null };
        setFilters(cleared);
        if (parsed.when) window.history.replaceState(null, '', pageUrl(window.location.href, cleared, id));
      } else setFilters(parsed);
      setEventId(id);
      ready.current = true;
    }, 0);
    const onPop = () => {
      closingSheet.current = false;
      const parsed = parseFilters(window.location.search);
      searchRef.current?.reset(parsed.q);
      setFilters(mode === 'when' ? { ...parsed, when: null } : parsed);
      setEventId(new URLSearchParams(window.location.search).get('event'));
      // SEO S5: Back/Forward across in-place list switches (pushState) restores the list from the path.
      if (mode !== 'area' && mode !== 'when') {
        const slug = LISTS.find((l) => l.path === window.location.pathname)?.slug ?? list;
        setActive(slug);
        document.title = titleFor(slug);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => {
      clearTimeout(t);
      window.removeEventListener('popstate', onPop);
    };
  }, [list, mode]);

  useEffect(() => {
    if (active !== 'food-drink' || !supabaseConfigured() || nightsLoaded.current) return;
    nightsLoaded.current = true;
    import('@/lib/data')
      .then((m) => m.listRegularNights())
      .then((r) => mounted.current && setNights(orderNights(r)))
      .catch(() => { nightsLoaded.current = false; });
  }, [active]);

  // SEO S8: keep document.title on the same clock as the lede; static-export metadata can rewrite <title> after hydration.
  useEffect(() => {
    if (mode !== 'when' || !whenPage) return;
    const el = document.querySelector('title');
    const sync = () => {
      const t = whenTitle(whenPage, now);
      if (document.title !== t) document.title = t;
      if (el && el.textContent !== t) el.textContent = t;
    };
    sync();
    const mo = el ? new MutationObserver(sync) : null;
    if (el && mo) mo.observe(el, { childList: true, characterData: true, subtree: true });
    return () => mo?.disconnect();
  }, [mode, whenPage, now]);

  const heroHead =
    head && (mode === 'when' && whenPage && now > 0 ? { title: head.title, lede: whenLede(whenPage, now) } : head);

  // The snapshot is already state; the live read only reconciles it. A retry (attempt > 0) always tries.
  useEffect(() => {
    if (!supabaseConfigured() && attempt === 0) return;
    let alive = true;
    // Loaded on demand: the data layer (and the Supabase client) stays out of the first-paint bundle.
    import('@/lib/data/public')
      .then((m) => m.listEventsWithMeta())
      .then((r) => alive && setLoad((c) => liveLoaded(c, r)))
      .catch(() => alive && setLoad(liveFailedLoad));
    return () => {
      alive = false;
    };
  }, [attempt]);

  // DR8: the hero's calendar count reconciles with the live source list, like Sources and About. A failure keeps the build value.
  useEffect(() => {
    if (!supabaseConfigured()) return;
    let alive = true;
    import('@/lib/data')
      .then((m) => m.listSourcesPublic())
      .then((r) => alive && r.length > 0 && setLiveSources(r))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const writeUrl = useCallback(
    (f: FilterState, id: string | null) => {
      const s = mode === 'when' ? { ...f, when: null } : f;
      const origin = id ? window.history.state?.tvSheetOrigin : null;
      window.history.replaceState(origin ? { tvSheetOrigin: origin } : null, '', pageUrl(window.location.href, s, id));
    },
    [mode],
  );

  const filtersRef = useRef(filters);
  const setF = useCallback(
    (f: FilterState) => {
      filtersRef.current = f;
      setFilters(f);
      writeUrl(f, eventId);
    },
    [eventId, writeUrl],
  );
  const clearFilters = () => {
    searchRef.current?.reset('');
    setF(EMPTY_FILTERS);
  };
  // Stable, so the memoized rows do not re-render on every filter change.
  useEffect(() => {
    filtersRef.current = filters;
  }, [filters]);
  const open = useCallback((id: string, from?: HTMLElement) => {
    if (from) {
      searchRef.current?.flush();
      // Keep the exact result URL in the entry underneath the sheet, including its hash and campaign parameters.
      const key = crypto.randomUUID();
      sheetOrigin.current = { key, opener: from, x: window.scrollX, y: window.scrollY };
      window.history.pushState({ tvSheetOrigin: key }, '', pageUrl(window.location.href, filtersRef.current, id));
    } else {
      // “Also on” changes the occurrence inside the current sheet.
      writeUrl(filtersRef.current, id);
    }
    setEventId(id);
  }, [writeUrl]);

  const closeEvent = () => {
    if (sheetOrigin.current && window.history.state?.tvSheetOrigin === sheetOrigin.current.key) {
      if (!closingSheet.current) {
        closingSheet.current = true;
        window.history.back();
      }
    } else {
      // A shared link or a reloaded sheet has no known opener in this document.
      writeUrl(filtersRef.current, null);
      setEventId(null);
    }
  };

  const restoreResultsFocus = () => {
    const origin = sheetOrigin.current;
    const from = origin?.opener;
    // Live data can rebuild a day group while the sheet is open. Prefer the same kind of link if its DOM node changed.
    const href = from?.getAttribute('href');
    const opener = from?.isConnected ? from : href && rootRef.current?.querySelector<HTMLElement>(
      `a.${from?.matches('.drow') ? 'drow' : 'pick'}[href="${CSS.escape(href)}"]`,
    );
    if (opener && origin) {
      const restoreRow = () => {
        opener.focus({ preventScroll: true });
        if (window.scrollX !== origin.x || window.scrollY !== origin.y) {
          window.scrollTo({ left: origin.x, top: origin.y, behavior: 'instant' });
        }
      };
      restoreRow();
      // History traversal may focus a shared day fragment after React closes the sheet.
      const url = window.location.href;
      const day = document.getElementById(window.location.hash.slice(1));
      if (day?.matches('.dayh h2[id]')) {
        const input = new AbortController();
        const cancel = () => input.abort();
        window.addEventListener('pointerdown', cancel, { capture: true, signal: input.signal });
        window.addEventListener('keydown', cancel, { capture: true, signal: input.signal });
        requestAnimationFrame(() => {
          if (!input.signal.aborted && document.activeElement === day && window.location.href === url && opener.isConnected) {
            restoreRow();
          }
          input.abort();
        });
      }
    } else {
      const heading = rootRef.current?.querySelector<HTMLElement>('h1');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus();
      }
    }
  };

  useEffect(() => {
    if (rootRef.current) rootRef.current.dataset.hydrated = '1';
  }, []);

  const def = listBySlug(active) ?? LISTS[0];
  const events = useMemo(() => load.events.map((e) => withSpan(e, TZ)), [load.events]);
  const upcoming = useMemo(() => applyFilters(events, EMPTY_FILTERS, now, TZ), [events, now]);
  const listEvents = useMemo(
    () =>
      upcoming.filter(
        (e) => def.match(e) && (!area || e.area === area) && (mode !== 'when' || !when || matchesWhen(e, when, now, TZ)),
      ),
    [upcoming, def, area, mode, when, now],
  );
  const shown = useMemo(
    () => applyFilters(listEvents, mode === 'when' ? { ...filters, when: null } : filters, now, TZ),
    [listEvents, filters, now, mode],
  );
  const selected = useMemo(() => (eventId ? events.find((e) => e.id === eventId) ?? null : null), [events, eventId]);
  const today = localDate(now, TZ);
  const nActive = activeFilterCount(filters);
  // Our picks: once the live rows arrive, a pick whose event is gone drops out. The row shows on the unfiltered home list only.
  const livePicks = useMemo(() => {
    if (load.source !== 'live') return picks;
    const ids = new Set(events.map((e) => e.id));
    return picks.filter((p) => ids.has(p.event.id));
  }, [load.source, picks, events]);
  const pickedIds = useMemo(() => new Set(livePicks.map((p) => p.event.id)), [livePicks]);
  const pickLine = eventId ? livePicks.find((p) => p.event.id === eventId)?.line ?? null : null;

  // Build-time hero/list counts cover the full snapshot. The interactive filters use the scoped rows.
  const model = homeModel({ load, counts, liveSources, now });
  const snapshotTotal = area ? counts.areas[area]
    : mode === 'when' ? (when === 'weekend' ? counts.hero.nw : counts.hero.n7)
    : counts.lists[list];
  // First paint embeds only some rows on large or long-running lists. Its scope total can prove when it has every row.
  const snapshotComplete = useMemo(
    () => load.source === 'snapshot' && builtMs > 0 &&
      applyFilters(events, EMPTY_FILTERS, builtMs, TZ).length === snapshotTotal,
    [load.source, builtMs, events, snapshotTotal],
  );
  // A complete All-events homepage contains every switched list. A list, area or date export covers only its original scope.
  const snapshotCoversList = active === list || (mode === 'home' && list === 'all' && !area && !when);
  const facetsKnown = load.source === 'live'
    ? !load.truncated
    : snapshotComplete && snapshotCoversList && (mode !== 'when' || localDate(builtMs, TZ) === today);
  const listLast = listEvents.reduce<string | null>((m, e) => {
    const d = localDate(Date.parse(e.startsAt), TZ);
    return m === null || d > m ? d : m;
  }, null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  const asOf = load.builtAt ? `${formatDay(load.builtAt, TZ)} · ${formatTimes(load.builtAt, null, TZ)}` : null;
  const empty = events.length === 0;

  // SEO S5 (home and list pages): a plain tile click switches the list in place (clicking the active tile goes back to All), the URL
  // becomes that list's page (with the current filters) and the title follows. Modified clicks follow the link (Tiles).
  const selectList = useCallback(
    (s: ListSlug) => {
      const next = active === s ? 'all' : s;
      setActive(next);
      const search = filtersToSearch(filtersRef.current);
      window.history.pushState(null, '', (listBySlug(next) ?? LISTS[0]).path + (search ? `?${search}` : ''));
      document.title = titleFor(next);
    },
    [active],
  );

  const finder = useMemo(() => finderCounts(listEvents, filters, now, TZ), [listEvents, filters, now]);
  const buildFacets = load.source === 'snapshot' && builtMs > 0 && counts.hero.total > 0 ? counts : null;
  const unfilteredBuildHome = !nActive && mode === 'home' && active === 'all';
  const facetCounts = facetsKnown ? finder : unfilteredBuildHome ? buildFacets : null;
  // Build counts cover the whole catalog. A sliced first paint cannot supply per-filter totals.
  const currentBuildDay = builtMs > 0 && localDate(builtMs, TZ) === today;
  const scopeTotal = active === list ? snapshotTotal : !area && mode !== 'when' ? counts.lists[active] : undefined;
  const snapshotFinder = buildFacets && (mode !== 'when' || currentBuildDay) ? {
    total: scopeTotal,
    ...(unfilteredBuildHome && currentBuildDay ? { d7: counts.hero.n7, weekend: counts.hero.nw } : {}),
  } : null;
  const finderDisplay = model.known && facetsKnown ? finder : snapshotFinder;

  const restoreFilterFocus = () => {
    if (filterOpener?.isConnected && filterOpener.getClientRects().length) {
      filterOpener.focus({ preventScroll: true });
      return;
    }
    const triggers = finderRef.current?.querySelectorAll<HTMLButtonElement>('.finder-filters-btn');
    const visible = triggers && Array.from(triggers).find((button) => button.getClientRects().length > 0);
    if (visible) visible.focus();
    else searchRef.current?.focus();
  };

  // A3-6: the view comes from this page's own rows (the list, and the area on an area page), not the whole region.
  const view = chooseView({ load, empty, upcoming: listEvents.length, shown: shown.length });
  // A3-5/A3-9: empty-day filler and the picks row belong to the unfiltered All list on home and list pages.
  const homeAll = (mode === 'home' || mode === 'list') && active === 'all' && nActive === 0;
  const showNights = active === 'food-drink' && (mode === 'home' || mode === 'list') && !filters.when && !filters.q && !filters.free && !filters.kids && filters.cats.length === 0;
  const whenRange =
    mode === 'when' && whenPage ? rangeLabel(...whenDays(whenPage, now, TZ)) : null;
  let body;
  if (view === 'loading') body = <LoadingState calendars={model.activeSources} />;
  else if (view === 'error') {
    body = (
      <ErrorState
        builtAt={load.builtAt}
        now={now}
        tz={TZ}
        onRetry={() => {
          setLoad(retryLoad);
          setAttempt((n) => n + 1);
        }}
      />
    );
  } else if (view === 'empty') {
    body =
      mode === 'when' && whenRange ? (
        <WhenEmptyState range={whenRange} />
      ) : area ? (
        <ScopeEmptyState title={`Nothing listed in ${AREA_LABELS[area]} yet`} />
      ) : active !== 'all' ? (
        <ScopeEmptyState title={`Nothing on the ${def.label} list yet`} />
      ) : (
        <EmptyState builtAt={load.builtAt} now={now} tz={TZ} />
      );
  } else if (view === 'noresults') {
    body = (
      <NoResultsState
        filters={filters}
        listEvents={listEvents}
        now={now}
        tz={TZ}
        onShow7d={() => setF({ ...filters, when: '7d' })}
        onClear={clearFilters}
        onClearSearch={() => {
          searchRef.current?.reset('');
          setF({ ...filtersRef.current, q: '' });
          searchRef.current?.focus();
        }}
      />
    );
  } else
    body = (
      <DayGroup
        events={shown}
        tz={TZ}
        now={now}
        fillEmpty={homeAll}
        pickedIds={pickedIds}
        active={active}
        newsletterInvite={mode === 'home' || mode === 'list'}
        onOpen={open}
      />
    );

  return (
    <div ref={rootRef} className={`lp${active === 'all' ? '' : ' is-list'}`}>
      <div className="wrap">
        {/* A3-1: list and area pages only (never home, even after an in-place switch). On All (URL /) the crumb keeps its box, hidden. */}
        {mode === 'area' && area ? (
          <Crumb items={[{ name: 'Home', path: '/' }, { name: AREA_LABELS[area] }]} />
        ) : mode === 'when' && head ? (
          <Crumb items={[{ name: 'Home', path: '/' }, { name: head.title }]} />
        ) : mode === 'list' ? (
          active === 'all' ? <Crumb items={[{ name: 'Home' }]} hidden /> : <Crumb items={[{ name: 'Home', path: '/' }, { name: def.label }]} />
        ) : null}
        <Hero
          now={now}
          list={def}
          listCount={listEvents.length}
          listLast={listLast}
          hero={model.hero}
          activeSources={model.activeSources}
          picksOn={picks.length > 0}
          ghosts={mode === 'home'}
          head={heroHead}
        />
        <div ref={finderRef}>
          <FinderBar
            filters={filters}
            searchRef={searchRef}
            counts={finderDisplay}
            areaCounts={facetCounts?.areas ?? null}
            areaBaseline={buildFacets?.areas ?? null}
            showAreas={mode !== 'area'}
            minDate={today}
            maxDate={addDays(today, DATE_WINDOW_DAYS)}
            tz={TZ}
            onChange={setF}
            onMore={setFilterOpener}
            whenOpen={whenOpen}
            onToggleWhen={() => setWhenOpen((o) => !o)}
            showWhen={mode !== 'when'}
            lists={
              <Tiles
                counts={model.tileCounts}
                active={active}
                onSelect={selectList}
                linkMode={mode === 'area' || mode === 'when' ? 'navigate' : 'switch'}
              />
            }
          />
        </div>
        {showNights && <RegularNights nights={visibleNights(nights, filters.areas)} now={hydrated ? now : null} />}
        {homeAll && view === 'list' && <PicksRow picks={livePicks} tz={TZ} onOpen={open} />}
      </div>

      <div className="wrap cols">
        <Rail counts={facetCounts} baseline={buildFacets} filters={filters} onChange={setF} onClear={clearFilters} areas={mode !== 'area'} />
        <div className="col">
          {refreshNotice(load, empty) && (
            <p className="notice" role="status">
              Showing events as of {asOf ?? 'the last update'}. We could not reach the server, so this list may be out of date.
            </p>
          )}
          {load.truncated && !load.liveFailed && (
            <p className="notice" role="status">Showing the next 60 days of events.</p>
          )}
          {body}
        </div>
      </div>

      <FilterButton count={nActive} hidden={view !== 'list' || finderInView} onClick={setFilterOpener} />
      {filterOpener && <FilterSheet state={filters} counts={facetCounts} baseline={buildFacets} resultCount={shown.length} onChange={setF} onClear={clearFilters} onClose={() => setFilterOpener(null)} onReturnFocus={restoreFilterFocus} areas={mode !== 'area'} />}
      {selected && (
        <EventSheet
          event={selected}
          events={events}
          now={now}
          tz={TZ}
          pickLine={pickLine}
          onOpenEvent={open}
          onClose={closeEvent}
          onToast={setToast}
          onReturnFocus={restoreResultsFocus}
        />
      )}
      {toast && <div className="ltoast" role="status">{toast}</div>}
    </div>
  );
}
