import type { VibeEvent } from '@/lib/data/types';
import { areaDef } from '@/lib/areas';
import { LISTS } from '@/lib/lists';
import ListIcon from '@/components/list/ListIcon';
import { agesText, priceText } from '@/components/list/when';
import PlaceLine from './PlaceLine';

function hasWhere(e: VibeEvent): boolean {
  return !!(e.venue || e.address || e.town);
}

/** The facts card (mockup dl.facts). Each row only when known (A2-4): no "Not listed" lines. */
export default function FactList({ e }: { e: VibeEvent }) {
  const price = priceText(e);
  const ages = agesText(e.age);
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
      {price && (
        <>
          <dt>Price</dt>
          <dd>{price}</dd>
        </>
      )}
      {ages !== 'Not listed.' && (
        <>
          <dt>Ages</dt>
          <dd>{ages}</dd>
        </>
      )}
      {lists.length > 0 && (
        <>
          <dt>Lists</dt>
          <dd className="ep-lists">
            {lists.map((l) => (
              <a key={l.slug} className="ep-lchip" href={l.path}>
                <span className="ep-lchip-in">
                  <span className={`ink-${l.slug}`} aria-hidden="true">
                    <ListIcon slug={l.slug} />
                  </span>
                  {l.label}
                </span>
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
