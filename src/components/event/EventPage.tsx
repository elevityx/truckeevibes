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
import { REGION_TZ } from '@/lib/filters/predicates';
import { isFar, sheetWhenLine } from '@/components/list/when';
import FactList from './FactList';
import IcsIsland from './IcsIsland';
import Related from './Related';
import ShareIsland from './ShareIsland';
import StatusBanner from './StatusBanner';
import './event.css';

function hostOf(url: string): string {
  return new URL(url).hostname.replace(/^www\./, '');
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
      {(state === 'cancelled' || state === 'cancelled-ended') && (
        <span className="tg">Cancelled</span>
      )}
    </p>
  );
}

function EventActions({ route }: { route: EventRoute }) {
  const { state, event: e, slug } = route;
  const tz = REGION_TZ;
  if (state === 'ended' || state === 'cancelled-ended') return null;

  const organizer = safeWebsite(e.url) ?? safeWebsite(e.ticketUrl);
  const tickets = safeWebsite(e.ticketUrl);

  if (state === 'cancelled') {
    return (
      <div className="ep-acts">
        {organizer && (
          <a className="btn" href={organizer} target="_blank" rel="nofollow noopener">
            <WebIcon />
            More info at {hostOf(organizer)}
          </a>
        )}
        <ShareIsland slug={slug} title={e.title} />
      </div>
    );
  }

  return (
    <>
      <div className="ep-acts">
        {organizer && (
          <a className="btn" href={organizer} target="_blank" rel="nofollow noopener">
            <WebIcon />
            More info at {hostOf(organizer)}
          </a>
        )}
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
      <p className="elinks">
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
      <div className="ep-layout">
        <div>
          <div className="ep-head">
            <div className="ep-chips">
              <DateChip iso={e.startsAt} tz={tz} big />
            </div>
            <div>
              <h1 className="ep-title">{e.title}</h1>
              <p className="ep-when">{sheetWhenLine(e, tz)} · Pacific time</p>
              <EventTags e={e} state={state} />
            </div>
          </div>
          <FactList e={e} />
          {e.summary && <p className="small edesc" style={{ marginTop: 16 }}>{e.summary}</p>}
          <EventActions route={route} />
          {e.sources.length > 0 && (
            <p className="ep-source">
              Facts from {e.sources[0]}. Details, tickets and changes are on the organizer&apos;s page.
            </p>
          )}
        </div>
        {(rel.rows.length > 0 || rel.list || rel.area) && (
          <Related heading={relatedHeading} rows={rel.rows} list={rel.list} area={rel.area} />
        )}
      </div>
    </div>
  );
}