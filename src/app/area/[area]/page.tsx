import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import ListApp from '@/components/list/ListApp';
import { AREA_DEFS, areaBySlug } from '@/lib/areas';
import { firstPaint } from '@/lib/data/firstPaint';
import { readBuildSnapshot } from '@/lib/data/snapshotFile';
import JsonLd from '@/lib/seo/JsonLd';
import { areaDescription, areaTitle, pageMeta } from '@/lib/seo/meta';
import { areaRoutes } from '@/lib/seo/routes';
import { breadcrumbJsonLd } from '@/lib/seo/structuredData';

// SEO S5: one static page per area (/area/truckee/ …). Indexed only at AREA_MIN (10) upcoming events (owner Q1).
export const dynamicParams = false;

export function generateStaticParams() {
  return AREA_DEFS.map((d) => ({ area: d.slug }));
}

function routeFor(param: string) {
  const def = areaBySlug(param);
  if (!def) throw new Error(`area page: unknown area ${param}`);
  const snapshot = readBuildSnapshot();
  const builtAtMs = Date.parse(snapshot.builtAt ?? new Date().toISOString());
  const route = areaRoutes(snapshot, builtAtMs).find((r) => r.def.slug === def.slug)!;
  return { def, snapshot, route };
}

export async function generateMetadata({ params }: { params: Promise<{ area: string }> }) {
  const { area } = await params;
  const { def, route } = routeFor(area);
  return pageMeta({
    path: route.path,
    title: areaTitle(def),
    description: areaDescription(def, route.count, route.last),
    robots: route.indexable ? 'index' : 'noindex,follow',
  });
}

export default async function AreaPage({ params }: { params: Promise<{ area: string }> }) {
  const { area } = await params;
  const { def, snapshot } = routeFor(area);
  return (
    <>
      <Header />
      <main>
        <JsonLd data={breadcrumbJsonLd([{ name: 'Home', path: '/' }, { name: def.label }])} />
        <ListApp
          list="all"
          mode="area"
          area={def.area}
          head={{ title: 'Events in ' + def.label, lede: def.intro }}
          {...firstPaint(snapshot, 'all', { area: def.area })}
          picks={[]}
        />
      </main>
      <Footer />
    </>
  );
}
