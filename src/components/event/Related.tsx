import type { EventRoute } from '@/lib/seo/routes';
import type { ListDef } from '@/lib/lists';
import type { AreaDef } from '@/lib/areas';
import { formatDay } from '@/lib/time/pacific';
import { REGION_TZ } from '@/lib/filters/predicates';

export default function Related({
  heading,
  rows,
  list,
  area,
}: {
  heading: string;
  rows: EventRoute[];
  list: ListDef | null;
  area: AreaDef | null;
}) {
  if (rows.length === 0 && !list && !area) return null;
  return (
    <aside className="ep-related card" aria-labelledby="ep-related-h">
      <h2 id="ep-related-h" className="h2">
        {heading}
      </h2>
      {rows.length > 0 && (
        <ul>
          {rows.map((r) => (
            <li key={r.slug}>
              <a href={`/e/${r.slug}/`}>
                {r.event.title} · {formatDay(r.event.startsAt, REGION_TZ)}
              </a>
            </li>
          ))}
        </ul>
      )}
      {list && (
        <p className="small" style={{ marginTop: 12 }}>
          <a href={list.path}>See all {list.label}</a>
        </p>
      )}
      {area && (
        <p className="small" style={{ marginTop: 8 }}>
          <a href={`/area/${area.slug}/`}>Everything in {area.label}</a>
        </p>
      )}
    </aside>
  );
}