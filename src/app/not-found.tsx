import Link from 'next/link';
import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import { LISTS } from '@/lib/lists';
import type { Metadata } from 'next';
import NotFoundFallback from './NotFoundFallback';

export const metadata: Metadata = {
  title: 'Page not found | TruckeeVibes',
  robots: { index: false, follow: false },
};

const LIST_LINKS = LISTS.filter((l) => l.slug !== 'all');

export default function NotFound() {
  return (
    <>
      <Header />
      <main className="wrap">
        <div className="pg">
          <p className="eyebrow">Page not found</p>
          <h1>We can&apos;t find that event</h1>
          <p>
            It may have ended more than 30 days ago, or the organizer took it down. Here&apos;s what&apos;s on now.
          </p>
          <p>
            <Link href="/">See what&apos;s on</Link>
          </p>
          <ul>
            {LIST_LINKS.map((l) => (
              <li key={l.slug}>
                <a href={l.path}>{l.label}</a>
              </li>
            ))}
          </ul>
        </div>
      </main>
      <Footer />
      <NotFoundFallback />
    </>
  );
}