import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import SubmitApp from '@/components/submit/SubmitApp';
import { pageMeta } from '@/lib/seo/meta';
import { Suspense } from 'react';

export const metadata = pageMeta({
  path: '/submit/',
  title: 'Submit an event or calendar | TruckeeVibes',
  description: 'Suggest a Truckee or North Lake Tahoe event or public calendar for staff review.',
});

export default function SubmitPage() {
  return (
    <>
      <Header current="submit" />
      <main className="wrap" id="main-content">
        <Suspense fallback={<p className="small">Loading form…</p>}>
          <SubmitApp />
        </Suspense>
      </main>
      <Footer />
    </>
  );
}