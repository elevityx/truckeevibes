import type { EventRoute } from '@/lib/seo/routes';
import type { RelatedWhy } from '@/lib/seo/related';
import type { ListDef } from '@/lib/lists';
import type { AreaDef } from '@/lib/areas';
import { ChevIcon } from '@/components/list/icons';
import { timeText } from '@/components/list/when';
import { REGION_TZ } from '@/lib/filters/predicates';
import { dayLabel, startOfDay } from '@/lib/time/pacific';

const WHY: Record<Exclude<RelatedWhy, 'list'>, string> = { venue: 'Same place', day: 'Same day, same area' };

/** "Sat Dec 5 · 9 pm · Truckee" (all-day rows use their first local day). */
function rowMeta(r: EventRoute): string {
  const e = r.event;
  const tz = REGION_TZ;
  const iso = e.allDay && e.startDate ? new Date(startOfDay(e.startDate, tz) + 12 * 3_600_000).toISOString() : e.startsAt;
  return [dayLabel(iso, tz), timeText(e, tz), e.town].filter(Boolean).join(' · ');
}

/** "More like this" / "Coming up instead" (mockup aside.side): one row card per event with why it is offered. Plain links only. */
export default function Related({
  heading,
  rows,
  why,
  list,
  listCount,
  area,
}: {
  heading: string;
  rows: EventRoute[];
  why: RelatedWhy[];
  list: ListDef | null;
  listCount: number;
  area: AreaDef | null;
}) {
  if (rows.length === 0 && !list && !area) return null;
  return (
    <aside className="ep-side" aria-labelledby="ep-related-h">
      <h2 id="ep-related-h" className="gh ep-rel-h">
        {heading}
      </h2>
      {rows.length > 0 && (
        <ul className="rows">
          {rows.map((r, i) => (
            <li key={r.slug}>
              <a className="ep-rrow" href={`/e/${r.slug}/`}>
                <span className="ep-rtext">
                  <span className="ep-why">{why[i] === 'list' ? `Next in ${list?.label ?? ''}` : WHY[why[i]]}</span>
                  <span className="ep-rtitle">{r.event.title}</span>
                  <span className="ep-rmeta meta">{rowMeta(r)}</span>
                </span>
                <span className="ep-chev" aria-hidden="true">
                  <ChevIcon />
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {(list || area) && (
        <p className="ep-more">
          {list && <a href={list.path}>{`See all ${list.label} (${listCount})`}</a>}
          {area && <a href={`/area/${area.slug}/`}>{`Everything in ${area.label}`}</a>}
        </p>
      )}
    </aside>
  );
}
