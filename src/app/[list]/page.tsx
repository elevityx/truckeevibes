import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import ListApp from '@/components/list/ListApp';
import { firstPaint } from '@/lib/data/firstPaint';
import { readBuildSnapshot } from '@/lib/data/snapshotFile';
import { LISTS } from '@/lib/lists';
import JsonLd from '@/lib/seo/JsonLd';
import { listDescription, listTitle, pageMeta } from '@/lib/seo/meta';
import { listRoutes } from '@/lib/seo/routes';
import { breadcrumbJsonLd } from '@/lib/seo/structuredData';

// SEO S5: one static page per list (/music/, /kids/ …). A list with no upcoming events is built but noindex.
export const dynamicParams = false;

export function generateStaticParams() {
  return LISTS.filter((l) => l.slug !== 'all').map((l) => ({ list: l.path.slice(1, -1) }));
}

function routeFor(param: string) {
  const def = LISTS.find((l) => l.slug !== 'all' && l.path === `/${param}/`);
  if (!def) throw new Error(`list page: unknown list ${param}`);
  const snapshot = readBuildSnapshot();
  const builtAtMs = Date.parse(snapshot.builtAt ?? new Date().toISOString());
  const route = listRoutes(snapshot, builtAtMs).find((r) => r.slug === def.slug)!;
  return { def, snapshot, route };
}

export async function generateMetadata({ params }: { params: Promise<{ list: string }> }) {
  const { list } = await params;
  const { def, route } = routeFor(list);
  return pageMeta({
    path: def.path,
    title: listTitle(def),
    description: listDescription(def, route.count, route.last),
    robots: route.indexable ? 'index' : 'noindex,follow',
  });
}

export default async function ListPage({ params }: { params: Promise<{ list: string }> }) {
  const { list } = await params;
  const { def, snapshot } = routeFor(list);
  return (
    <>
      <Header />
      <main>
        <JsonLd data={breadcrumbJsonLd([{ name: 'Home', path: '/' }, { name: def.label }])} />
        <ListApp list={def.slug} mode="list" {...firstPaint(snapshot, def.slug)} picks={[]} />
      </main>
      <Footer />
    </>
  );
}
