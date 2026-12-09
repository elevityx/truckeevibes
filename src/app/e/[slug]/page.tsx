import Link from 'next/link';
import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import EventPage from '@/components/event/EventPage';
import MessageCard from '@/components/list/MessageCard';
import { loadEventBuild } from '@/lib/seo/buildRoutes';
import { eventDescription, eventTitle } from '@/lib/seo/eventMeta';
import { isIndexableState } from '@/lib/seo/liveness';
import { pageMeta } from '@/lib/seo/meta';
import { PLACEHOLDER_SLUG } from '@/lib/seo/routes';

export const dynamicParams = false;

export function generateStaticParams() {
  const { routes } = loadEventBuild();
  const slugs = [...routes.keys()];
  if (slugs.length === 0) return [{ slug: PLACEHOLDER_SLUG }];
  return slugs.map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (slug === PLACEHOLDER_SLUG) {
    return pageMeta({
      path: `/e/${slug}/`,
      title: 'Not on the list | TruckeeVibes',
      description: 'This event is not on the list.',
      robots: 'noindex,nofollow',
    });
  }
  const { routes } = loadEventBuild();
  const route = routes.get(slug);
  if (!route) {
    return pageMeta({
      path: `/e/${slug}/`,
      title: 'Not on the list | TruckeeVibes',
      description: 'This event is not on the list.',
      robots: 'noindex,nofollow',
    });
  }
  const indexable = isIndexableState(route.state);
  return pageMeta({
    path: `/e/${slug}/`,
    title: eventTitle(route.event),
    description: eventDescription(route.event),
    robots: indexable ? 'index' : 'noindex,follow',
  });
}

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const build = loadEventBuild();
  const route = build.routes.get(slug);
  return (
    <>
      <Header />
      <main className="wrap">
        {route ? (
          <EventPage route={route} allRoutes={build.routes} builtAtMs={build.builtAtMs} sourceHomes={build.sourceHomes} />
        ) : (
          <div className="pg">
            <MessageCard title="This event is not on the list.">
              <Link href="/">See what&apos;s on</Link>
            </MessageCard>
          </div>
        )}
      </main>
      <Footer />
    </>
  );
}