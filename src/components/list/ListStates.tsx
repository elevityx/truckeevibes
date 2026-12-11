import type { ReactNode } from 'react';
import type { VibeEvent, When } from '@/lib/data/types';
import { activeFilterCount, type FilterState } from '@/lib/filters/state';
import { addDays, dayLabel, formatTimes, localDate, weekdayName } from '@/lib/time/pacific';
import { DayHead } from './DayGroup';
import MessageCard from './MessageCard';
import Skeleton from './Skeleton';

/** Loading: the live read is pending and the snapshot is empty. */
export function LoadingState({ calendars }: { calendars: number }) {
  return (
    <div className="state">
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} />
      ))}
      <p className="small" role="status">
        {calendars > 0 ? `Checking ${calendars} ${calendars === 1 ? 'calendar' : 'calendars'}…` : 'Checking the calendars…'}
      </p>
    </div>
  );
}

/** Empty: nothing upcoming in the whole list. */
export function EmptyState({ builtAt, now, tz }: { builtAt: string | null; now: number; tz: string }) {
  const todayStr = localDate(now, tz);
  return (
    <div className="state">
      <MessageCard title="Nothing listed yet">
        <p>
          The calendars we read have nothing for the next 30 days. That usually means our morning read failed, not that the town is quiet. Organizers: add your calendar.
        </p>
        <a className="btn" href="/sources/#add">Add your calendar</a>
      </MessageCard>
      {builtAt && (
        <p className="small">
          Last checked {localDate(Date.parse(builtAt), tz) === todayStr ? 'today' : dayLabel(builtAt, tz)}, {formatTimes(builtAt, null, tz)} Pacific.
        </p>
      )}
    </div>
  );
}

/** SEO S8: the when-page window has nothing listed and no user filter is active. */
export function WhenEmptyState({ range }: { range: string }) {
  return (
    <div className="state">
      <MessageCard title={`Nothing listed for ${range} yet`}>
        <a className="btn" href="/">
          See everything coming up
        </a>
      </MessageCard>
    </div>
  );
}

/** Empty for one list or area (SEO A3-6): the page's own rows are none while the region has some, so no filter is to blame. */
export function ScopeEmptyState({ title }: { title: string }) {
  return (
    <div className="state">
      <MessageCard title={title}>
        <p>Nothing is coming up here in the calendars we read. Organizers: add your calendar.</p>
        <a className="btn" href="/sources/#add">Add your calendar</a>
      </MessageCard>
    </div>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One-day When values name the day; the rest are "Nothing matches yet". */
/** The local date a one-day When names, or null. */
function dayDate(when: When | null, now: number, tz: string): string | null {
  if (!when) return null;
  const today = localDate(now, tz);
  if (typeof when === 'object') return when.date;
  if (when === 'today' || when === 'tonight') return today;
  if (when === 'tomorrow') return addDays(today, 1);
  return null;
}

function dayTitle(when: When | null, now: number, tz: string): string | null {
  if (!when) return null;
  const today = localDate(now, tz);
  if (typeof when === 'object') return weekdayName(when.date);
  if (when === 'today' || when === 'tonight') return weekdayName(today);
  if (when === 'tomorrow') return weekdayName(addDays(today, 1));
  return null;
}

export function noResultsCopy(f: FilterState, listEvents: readonly VibeEvent[], now: number, tz: string): { title: string; body: string; showSeven: boolean } {
  if (f.q) {
    return {
      title: `No events match “${f.q}”`,
      body: activeFilterCount(f) > 1
        ? 'Clearing the search keeps your other filters.'
        : 'Try a different event name, venue or town.',
      showSeven: false,
    };
  }
  const day = dayTitle(f.when, now, tz);
  const clauses: string[] = [];
  const showSeven = f.when !== null && f.when !== '7d';
  if (showSeven) clauses.push('Try Next 7 days');
  if (f.free && !listEvents.some((e) => e.priceKind === 'free')) {
    clauses.push('turn off Free: every event we have this month is missing a price, so Free hides all of them');
  }
  if (f.areas.length > 0 && clauses.length === 0) clauses.push('clear the area filter');
  const body = clauses.length > 0 ? `${cap(clauses.join(', or '))}.` : 'Try clearing a filter.';
  return { title: day ? `Nothing listed for ${day} yet` : 'Nothing matches yet', body, showSeven };
}

/** No results: filters are active and nothing matches. */
export function NoResultsState({
  filters, listEvents, now, tz, onShow7d, onClear, onClearSearch,
}: { filters: FilterState; listEvents: readonly VibeEvent[]; now: number; tz: string; onShow7d(): void; onClear(): void; onClearSearch(): void }) {
  const c = noResultsCopy(filters, listEvents, now, tz);
  const n = activeFilterCount(filters);
  const date = dayDate(filters.when, now, tz);
  return (
    <div className="state" style={filters.q ? { overflowWrap: 'anywhere' } : undefined}>
      {date && <DayHead date={date} count={0} today={false} tz={tz} />}
      <MessageCard title={c.title}>
        <p>{c.body}</p>
        {filters.q && <button type="button" className="btn" onClick={onClearSearch}>Clear search</button>}
        {c.showSeven && (
          <button type="button" className="btn" onClick={onShow7d}>Show Next 7 days</button>
        )}
      </MessageCard>
      {!filters.q && n > 0 && (
        <button type="button" className="btn ghost wide" onClick={onClear}>Clear filters ({n})</button>
      )}
    </div>
  );
}

/** Error: the live read failed and there are no rows to show (the build snapshot is empty). */
export function ErrorState({ builtAt, now, tz, onRetry }: { builtAt: string | null; now: number; tz: string; onRetry(): void }): ReactNode {
  const todayStr = localDate(now, tz);
  const morning = builtAt ? localDate(Date.parse(builtAt), tz) === todayStr : false;
  const when = !builtAt ? 'the last update' : morning ? 'this morning' : dayLabel(builtAt, tz);
  return (
    <div className="state">
      <MessageCard title="Couldn't load the list" tone="danger">
        <p>Check your connection and try again. If it keeps failing, the fault is ours: the last good list is from {when}.</p>
        <button type="button" className="btn" onClick={onRetry}>Try again</button>
      </MessageCard>
    </div>
  );
}
