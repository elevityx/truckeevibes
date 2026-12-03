import type { VibeEvent } from '@/lib/data/types';
import { areaDef } from '@/lib/areas';
import { LISTS } from '@/lib/lists';
import { agesText, priceText } from '@/components/list/when';
import PlaceLine from './PlaceLine';

function hasWhere(e: VibeEvent): boolean {
  return !!(e.venue || e.address || e.town);
}

export default function FactList({ e }: { e: VibeEvent }) {
  const price = priceText(e);
  const lists = LISTS.filter((l) => l.slug !== 'all' && l.match(e));
  return (
    <dl className="kv ep-facts">
      {hasWhere(e) && (
        <>
          <dt>Where</dt>
          <dd>
            <PlaceLine e={e} />
          </dd>
        </>
      )}
      <dt>Price</dt>
      <dd>{price ?? "Not listed. Check the organizer's page."}</dd>
      <dt>Ages</dt>
      <dd>{agesText(e.age)}</dd>
      {lists.length > 0 && (
        <>
          <dt>Lists</dt>
          <dd className="ep-list-chips">
            {lists.map((l) => (
              <a key={l.slug} className="btn ghost" href={l.path}>
                {l.label}
              </a>
            ))}
          </dd>
        </>
      )}
      {e.area && (
        <>
          <dt>Area</dt>
          <dd>
            <a href={`/area/${areaDef(e.area).slug}/`}>{areaDef(e.area).label}</a>
          </dd>
        </>
      )}
      {e.sources.length > 0 && (
        <>
          <dt>Listed by</dt>
          <dd>
            <a href="/sources/">{e.sources.join(' · ')}</a>
          </dd>
        </>
      )}
    </dl>
  );
}