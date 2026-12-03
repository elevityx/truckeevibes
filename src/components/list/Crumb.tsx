/** One breadcrumb item: every item but the last links to its path (SEO A1-6). */
export interface CrumbItem {
  name: string;
  path?: string;
}

/**
 * The visible breadcrumb (Home › Music › title), shared by the event pages and the list and area pages (SEO A3-1). It matches the
 * page's BreadcrumbList JSON-LD. `hidden` keeps its box but hides it from sight and assistive tech (a list page switched to All in place),
 * so nothing below it moves.
 */
export default function Crumb({ items, hidden = false }: { items: readonly CrumbItem[]; hidden?: boolean }) {
  return (
    <nav aria-label="Breadcrumb" className="crumb-nav" aria-hidden={hidden || undefined}>
      <ol className={hidden ? 'crumb is-hidden' : 'crumb'}>
        {items.map((item, i) => (
          <li key={item.name}>{i < items.length - 1 && item.path ? <a href={item.path}>{item.name}</a> : item.name}</li>
        ))}
      </ol>
    </nav>
  );
}
