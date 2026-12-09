import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import { pageMeta } from '@/lib/seo/meta';

export const metadata = pageMeta({
  path: '/removed/',
  title: 'Listing removed | TruckeeVibes',
  description: 'This listing is no longer on Truckee Vibes.',
  robots: 'noindex,follow',
});

export default function RemovedPage() {
  return (
    <>
      <Header />
      <main className="wrap">
        <div className="pg">
          <h1 className="hero">Listing removed</h1>
          <div className="prose" style={{ marginTop: 16 }}>
            <p>This listing is no longer on Truckee Vibes.</p>
            <p>
              <a href="/">Back to the list</a>
              {' · '}
              <a href="/bot/">About our bot and takedown requests</a>
            </p>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}