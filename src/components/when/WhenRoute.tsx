import type { Metadata } from 'next';
import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import ListApp from '@/components/list/ListApp';
import { firstPaint } from '@/lib/data/firstPaint';
import { readBuildSnapshot } from '@/lib/data/snapshotFile';
import JsonLd from '@/lib/seo/JsonLd';
import { pageMeta } from '@/lib/seo/meta';
import { whenRoutes } from '@/lib/seo/routes';
import { breadcrumbJsonLd } from '@/lib/seo/structuredData';
import { whenDef, whenDescription, whenLede, whenTitle, type WhenPage } from '@/lib/seo/when';

function load(page: WhenPage) {
  const def = whenDef(page);
  const snapshot = readBuildSnapshot();
  const builtAtMs = Date.parse(snapshot.builtAt ?? new Date().toISOString());
  const route = whenRoutes(snapshot, builtAtMs).find((r) => r.page === page)!;
  return { def, snapshot, route, builtAtMs };
}

export function whenMetadata(page: WhenPage): Metadata {
  const { def, route, builtAtMs } = load(page);
  return pageMeta({
    path: def.path,
    title: whenTitle(page, builtAtMs),
    description: whenDescription(page, route.count, builtAtMs),
    robots: route.indexable ? 'index' : 'noindex,follow',
  });
}

export default function WhenRoute({ page }: { page: WhenPage }) {
  const { def, snapshot, builtAtMs } = load(page);
  return (
    <>
      <Header />
      <main>
        <JsonLd data={breadcrumbJsonLd([{ name: 'Home', path: '/' }, { name: def.h1 }])} />
        <ListApp
          list="all"
          mode="when"
          when={def.when}
          whenPage={page}
          head={{ title: def.h1, lede: whenLede(page, builtAtMs) }}
          {...firstPaint(snapshot, 'all', { when: def.when })}
          picks={[]}
        />
      </main>
      <Footer />
    </>
  );
}