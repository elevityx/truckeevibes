'use client';

import { useState, type MouseEvent, type ReactNode } from 'react';
import { CalendarInvite } from '@/components/newsletter/NewsletterEntry';
import { useNlEnrollment } from '@/components/newsletter/useNlEnrollment';
import type { VibeEvent } from '@/lib/data/types';
import { mainList, type ListSlug } from '@/lib/lists';
import { addDays, dayLabel, localDate, longDay, monthDay, startOfDay, weekdayName } from '@/lib/time/pacific';
import DateChip from './DateChip';
import './day-shortcuts.css';
import { EventRow } from './EventRow';
import { isPlainClick } from './links';

// A day shortcut moves within the current list without adding a Back step. The href still works without JS.
function jumpToDay(event: MouseEvent<HTMLAnchorElement>) {
  if (!isPlainClick(event)) return;
  const heading = document.getElementById(event.currentTarget.hash.slice(1));
  if (!heading) return;
  event.preventDefault();
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: 'start', behavior: 'instant' });
}

/** The Later section shows this many rows before "Show the rest". */
export const LATER_ROWS = 6;
const DAYS = 7;

export interface PlannedDay {
  date: string;
  events: VibeEvent[];
}

export interface DayPlan {
  /** Today through today + 6: all seven when fillEmpty, otherwise only days with events. */
  days: PlannedDay[];
  /** After the seven days: the day groups, the event total and the last start date. */
  later: { groups: PlannedDay[]; total: number; last: string | null };
}

/**
 * Group already-filtered events by Pacific day. A multi-day event that started earlier counts on today. `fillEmpty` keeps the days
 * with nothing (list "All", no filter active).
 */
export function planDays(events: readonly VibeEvent[], o: { now: number; tz: string; fillEmpty: boolean }): DayPlan {
  const today = localDate(o.now, o.tz);
  const sorted = [...events].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const by = new Map<string, VibeEvent[]>();
  for (const e of sorted) {
    const d = localDate(Date.parse(e.startsAt), o.tz);
    const k = d < today ? today : d;
    (by.get(k) ?? by.set(k, []).get(k)!).push(e);
  }
  const week = Array.from({ length: DAYS }, (_, i) => addDays(today, i));
  const days = week.filter((d) => o.fillEmpty || by.has(d)).map((date) => ({ date, events: by.get(date) ?? [] }));
  const laterDates = [...by.keys()].filter((d) => d > week[DAYS - 1]).sort();
  const groups = laterDates.map((date) => ({ date, events: by.get(date)! }));
  return { days, later: { groups, total: groups.reduce((n, g) => n + g.events.length, 0), last: laterDates.at(-1) ?? null } };
}

interface Props {
  /** Already filtered, all-day events already spanned (see withSpan). */
  events: VibeEvent[];
  tz: string;
  now: number;
  /** true = list "All" with no filter active: every one of the next seven days is shown. */
  fillEmpty: boolean;
  /** Ids of Our picks: their rows carry the "Our pick" tag. */
  pickedIds?: ReadonlySet<string>;
  /** The picked list (row tones). Default 'all'. */
  active?: ListSlug;
  /** Include the signup invitation in the standard calendar feed. */
  newsletterInvite?: boolean;
  onOpen(id: string): void;
}

export function DayHead({ date, count, today, tz, children }: { date: string; count: number; today: boolean; tz: string; children?: ReactNode }) {
  const iso = new Date(startOfDay(date, tz) + 12 * 3_600_000).toISOString();
  return (
    <div className={children ? 'dayh with-shortcuts' : 'dayh'}>
      {children}
      <DateChip iso={iso} tz={tz} variant="day" today={today} />
      <h2 className="gh" id={`events-${date}`} tabIndex={-1}>
        <span className="dsk">{today ? `Today · ${longDay(iso, tz)}` : longDay(iso, tz)}</span>
        <span className="phn">{today ? `Today · ${dayLabel(iso, tz)}` : dayLabel(iso, tz)}</span>
      </h2>
      <span className="cnt">{count}</span>
    </div>
  );
}

/** The day-by-day list: seven day groups, then "Later". */
const NO_PICKS: ReadonlySet<string> = new Set();

export default function DayGroup({ events, tz, now, fillEmpty, pickedIds = NO_PICKS, newsletterInvite = false, onOpen }: Props) {
  const [all, setAll] = useState(false);
  const { preview, enrollOpen } = useNlEnrollment(newsletterInvite && events.length > 0);
  const plan = planDays(events, { now, tz, fillEmpty });
  const today = localDate(now, tz);
  const jumpDays = plan.days.filter((day) => day.events.length > 0).slice(0, 3);
  const limit = all ? Infinity : LATER_ROWS;
  const later = plan.later.groups.map((g, i) => {
    const before = plan.later.groups.slice(0, i).reduce((n, x) => n + x.events.length, 0);
    return { ...g, rows: g.events.slice(0, Math.max(0, limit - before)) };
  });
  const rest = plan.later.total - later.reduce((n, g) => n + g.rows.length, 0);
  let inviteDate: string | undefined;
  let invitePosition = Math.min(3, events.length - rest);
  if (newsletterInvite && (preview || enrollOpen === true) && invitePosition > 0) {
    const visible = [...plan.days, ...later.map(({ date, rows }) => ({ date, events: rows }))];
    for (const group of visible) {
      if (invitePosition <= group.events.length) {
        inviteDate = group.date;
        break;
      }
      invitePosition -= group.events.length;
    }
  }
  const eventRows = (rows: VibeEvent[]) => (
    <ul className="rows" role="list">
      {rows.map((event) => (
        <li key={event.id}>
          <EventRow e={event} tz={tz} picked={pickedIds.has(event.id)} tone={mainList(event) ?? 'other'} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
  const renderDayRows = (date: string, rows: VibeEvent[]) => {
    if (date !== inviteDate) return eventRows(rows);
    return (
      <>
        {eventRows(rows.slice(0, invitePosition))}
        <CalendarInvite />
        {invitePosition < rows.length && eventRows(rows.slice(invitePosition))}
      </>
    );
  };
  const shortcuts = jumpDays.length > 1 ? (
    <nav className="day-shortcuts" aria-label="Jump to a day">
      {jumpDays.map(({ date }) => (
        <a key={date} href={`#events-${date}`} onClick={jumpToDay} aria-label={`Jump to ${weekdayName(date)}, ${monthDay(date)}`}>
          <strong>{date === today ? 'Today' : weekdayName(date).slice(0, 3)}</strong>
          <span>{monthDay(date)}</span>
        </a>
      ))}
    </nav>
  ) : null;
  return (
    <div className="days">
      {plan.days.map((d, index) => (
        <div key={d.date} className="day">
          <DayHead date={d.date} count={d.events.length} today={d.date === today} tz={tz}>
            {index === 0 ? shortcuts : null}
          </DayHead>
          {d.events.length === 0 ? (
            <p className="small">
              Nothing listed yet. Organizers: <a href="/sources/#add">add your calendar</a>.
            </p>
          ) : renderDayRows(d.date, d.events)}
        </div>
      ))}
      {plan.later.total > 0 && (
        <div className="later">
          <div className="later-h">
            <h2 className="gh">Later</h2>
            <span className="small">
              {plan.later.total} more through {monthDay(plan.later.last!)}
            </span>
            <span className="later-rule" aria-hidden="true" />
          </div>
          {later
            .filter((g) => g.rows.length > 0)
            .map((g) => (
              <div key={g.date} className="day">
                <DayHead date={g.date} count={g.events.length} today={false} tz={tz} />
                {renderDayRows(g.date, g.rows)}
              </div>
            ))}
          {rest > 0 && (
            <button type="button" className="btn ghost" onClick={() => setAll(true)}>
              Show the rest ({rest} more)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
