import DateChip from '@/components/list/DateChip';
import { DirIcon, TicketIcon, WebIcon } from '@/components/list/icons';
import {
  directionsUrl,
  googleCalendarUrl,
  hasPlace,
  safeWebsite,
} from '@/components/list/links';
import { ACCESS_TAG_LABELS, CATEGORY_LABELS } from '@/lib/categories';
import type { VibeEvent } from '@/lib/data/types';
import { LISTS, rowList } from '@/lib/lists';
import { type EventPageState } from '@/lib/seo/liveness';
import { related } from '@/lib/seo/related';
import type { EventRoute } from '@/lib/seo/routes';
import JsonLd from '@/lib/seo/JsonLd';
import { breadcrumbJsonLd, eventJsonLd } from '@/lib/seo/structuredData';
import { interval, REGION_TZ } from '@/lib/filters/predicates';
import { isFar, sheetWhenLine } from '@/components/list/when';
import { addDays, localDate, startOfDay } from '@/lib/time/pacific';
import FactList from './FactList';
import IcsIsland from './IcsIsland';
import Related from './Related';
import ShareIsland from './ShareIsland';
import StatusBanner from './StatusBanner';
// SEO A2-1: the date chip, facts, actions and tag rules the list sheet uses; then this page's own layout.
import '@/components/list/shared.css';
import './event.css';

const DAY_MS = 86_400_000;

function hostOf(url: string): string {
  return new URL(url).hostname.replace(/^www\./, '');
}

/** The head's date chips: the start, plus the last day for a run over several days (A2-3, spec "2× DateChip"). */
function chipDates(e: VibeEvent, tz: string): string[] {
  const noon = (ymd: string) => new Date(startOfDay(ymd, tz) + 12 * 3_600_000).toISOString();
  if (e.allDay && e.startDate) {
    const last = e.endDate && e.endDate > e.startDate ? addDays(e.endDate, -1) : e.startDate;
    return last > e.startDate ? [noon(e.startDate), noon(last)] : [noon(e.startDate)];
  }
  const [s, end] = interval(e, tz);
  if (e.endsAt && end - s >= DAY_MS && localDate(end - 1, tz) !== localDate(s, tz)) return [e.startsAt, new Date(end - 1).toISOString()];
  return [e.startsAt];
}

function EventTags({ e, state }: { e: VibeEvent; state: EventPageState }) {
  const cats = e.categories.slice(0, 2).map((c) => CATEGORY_LABELS[c]).filter(Boolean);
  return (
    <p className="etags">
      {cats.map((c) => (
        <span key={c} className="tg">
          {c}
        </span>
      ))}
      {e.age === '21_plus' && <span className="tg t21">21+</span>}
      {e.age === '18_plus' && <span className="tg t21">18+</span>}
      {e.priceKind === 'free' && <span className="tg free">Free</span>}
      {e.categories.includes('members-only') && (
        <span className="tg members">{ACCESS_TAG_LABELS['members-only']}</span>
      )}
      {isFar(e) && <span className="tg drive">Worth the drive</span>}
      {(state === 'cancelled' || state === 'cancelled-ended') && <span className="tg cx">Cancelled</span>}
    </p>
  );
}

/** Mockup .acts: the organizer link full width, Add to calendar / Tickets / Directions two-up, Share full width, then Google Calendar. */
function EventActions({ route }: { route: EventRoute }) {
  const { state, event: e, slug } = route;
  const tz = REGION_TZ;
  if (state === 'ended' || state === 'cancelled-ended') return null;

  const organizer = safeWebsite(e.url) ?? safeWebsite(e.ticketUrl);
  const tickets = safeWebsite(e.ticketUrl);
  const more = organizer && (
    <a className="btn ep-primary" href={organizer} target="_blank" rel="nofollow noopener">
      <WebIcon />
      {`More info at ${hostOf(organizer)}`}
    </a>
  );

  if (state === 'cancelled') {
    return (
      <div className="eacts ep-acts">
        {more}
        <ShareIsland slug={slug} title={e.title} />
      </div>
    );
  }

  return (
    <>
      <div className="eacts ep-acts">
        {more}
        <IcsIsland e={e} />
        {tickets && tickets !== organizer && (
          <a className="btn ghost" href={tickets} target="_blank" rel="nofollow noopener">
            <TicketIcon />
            Tickets
          </a>
        )}
        {hasPlace(e) && (
          <a className="btn ghost" href={directionsUrl(e)} target="_blank" rel="noopener noreferrer">
            <DirIcon />
            Directions
          </a>
        )}
        <ShareIsland slug={slug} title={e.title} />
      </div>
      <p className="elinks ep-links">
        <a href={googleCalendarUrl(e, tz)} target="_blank" rel="noopener noreferrer">
          Google Calendar
        </a>
      </p>
    </>
  );
}

export default function EventPage({
  route,
  allRoutes,
  builtAtMs,
}: {
  route: EventRoute;
  allRoutes: Map<string, EventRoute>;
  builtAtMs: number;
}) {
  const { state, event: e } = route;
  const tz = REGION_TZ;
  const rel = related(route, allRoutes, builtAtMs);
  const listSlug = rowList(e, 'all');
  const list = listSlug ? LISTS.find((l) => l.slug === listSlug) : null;
  const crumb: { name: string; path?: string }[] = [{ name: 'Home', path: '/' }];
  if (list) crumb.push({ name: list.label, path: list.path });
  crumb.push({ name: e.title });
  let listCount = 0;
  if (rel.list) for (const r of allRoutes.values()) if (r.state === 'upcoming' && rel.list.match(r.event)) listCount++;

  const relatedHeading =
    state === 'upcoming' || state === 'cancelled' ? 'More like this' : 'Coming up instead';

  const ld = eventJsonLd(route);

  return (
    <div className="ep-page">
      <JsonLd data={breadcrumbJsonLd(crumb)} />
      {ld && <JsonLd data={ld} />}
      <nav aria-label="Breadcrumb">
        <ol className="ep-crumb">
          {crumb.map((item, i) => (
            <li key={item.name}>
              {i < crumb.length - 1 && item.path ? <a href={item.path}>{item.name}</a> : item.name}
            </li>
          ))}
        </ol>
      </nav>
      <StatusBanner state={state} e={e} />
      <div className="ep-grid">
        <article className="ep-main">
          <div className="ep-head">
            <div className="ep-chips">
              {chipDates(e, tz).map((iso) => (
                <DateChip key={iso} iso={iso} tz={tz} big />
              ))}
            </div>
            <div className="ep-headt">
              <h1 className="h1 ep-title">{e.title}</h1>
              <p className="ep-when">{sheetWhenLine(e, tz)} · Pacific time</p>
              <EventTags e={e} state={state} />
            </div>
          </div>
          <FactList e={e} />
          {e.summary && <p className="ep-sum edesc">{e.summary}</p>}
          <EventActions route={route} />
          {e.sources.length > 0 && (
            <p className="ep-source meta">
              Facts from {e.sources[0]}. Details, tickets and changes are on the organizer&apos;s page.
            </p>
          )}
        </article>
        <Related
          heading={relatedHeading}
          rows={rel.rows}
          why={rel.why}
          list={rel.list}
          listCount={listCount}
          area={rel.area}
        />
      </div>
    </div>
  );
}
