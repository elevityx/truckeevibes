import { safeWebsite } from '@/components/list/links';
import type { QueueEvent, QueueSource } from '@/lib/data';
import { formatDay, formatRange } from '@/lib/time/pacific';

const TZ = 'America/Los_Angeles';
const REL = 'nofollow ugc noopener noreferrer';

const STATUS: Record<string, string> = { published: 'Published', pending: 'Pending', hidden: 'Hidden', rejected: 'Rejected' };

export const whenText = (e: Pick<QueueEvent, 'startsAt' | 'endsAt' | 'allDay'>): string =>
  e.allDay ? `${formatDay(e.startsAt, TZ)} · all day` : formatRange(e.startsAt, e.endsAt, TZ);

function Col({ letter, label, ev, sources }: { letter: 'A' | 'B'; label: string; ev: QueueEvent; sources: QueueSource[] }) {
  const place = [ev.venue, ev.town].filter(Boolean).join(' · ');
  const links = [
    { href: safeWebsite(ev.organizerUrl), text: 'Organizer page' },
    { href: safeWebsite(ev.ticketUrl), text: 'Tickets' },
  ].filter((l): l is { href: string; text: string } => !!l.href);
  return (
    <div className="col">
      <div className="lab">
        <b>{letter}</b>
        <span className="src-meta">{label}</span>
      </div>
      <p className="ttl">{ev.title}</p>
      <dl>
        <dt>When</dt>
        <dd>{whenText(ev)}</dd>
        <dt>Place</dt>
        <dd className={place ? undefined : 'src-meta'}>{place || 'No place listed'}</dd>
        <dt>Status</dt>
        <dd><span className={ev.status === 'published' ? 'st-pub' : undefined}>{STATUS[ev.status] ?? ev.status}</span></dd>
        <dt>Seen at</dt>
        <dd>
          <ul className="plain">
            {sources.map((s, i) => {
              const href = safeWebsite(s.sourceUrl);
              return <li key={i}>{href ? <a href={href} target="_blank" rel={REL}>{s.name}</a> : s.name}</li>;
            })}
          </ul>
        </dd>
        <dt>Links</dt>
        <dd className={links.length ? undefined : 'src-meta'}>
          {links.length
            ? links.map((l, i) => (
                <span key={l.text}>
                  {i > 0 ? ' · ' : ''}
                  <a href={l.href} target="_blank" rel={REL}>{l.text}</a>
                </span>
              ))
            : 'No organizer or ticket link'}
        </dd>
      </dl>
    </div>
  );
}

/** The Match line and the A | B comparison. A is the older listing (other_event), B the newer one (event). */
export default function DupPair({ match, a, b, aSources, bSources }: {
  match: string | null; a: QueueEvent; b: QueueEvent; aSources: QueueSource[]; bSources: QueueSource[];
}) {
  return (
    <>
      <p className="match"><span className="k">Match</span><span>{match ?? 'title similar'}</span></p>
      <div className="ab">
        <Col letter="A" label="Older listing · stays if merged" ev={a} sources={aSources} />
        <Col letter="B" label="Newer listing · hidden if merged" ev={b} sources={bSources} />
      </div>
    </>
  );
}
