import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import SourceGroups from '@/components/sources/SourceGroups';
import { readBuildSnapshot } from '@/lib/data/snapshotFile';
import { pageMeta } from '@/lib/seo/meta';

export const metadata = pageMeta({
  path: '/sources/',
  title: 'Sources | TruckeeVibes',
  description: 'The calendars TruckeeVibes reads, and which of them are included yet.',
});

// Server component: the snapshot rows are in the exported HTML (first paint); SourceGroups then reconciles with the live read.
export default function SourcesPage() {
  const { sources } = readBuildSnapshot();
  return (
    <>
      <Header current="sources" />
      <main className="wrap">
        <div className="pg">
          <p className="eyebrow">Sources</p>
          <div className="rule" />
          <h1 className="hero">The calendars we read</h1>
          <SourceGroups initial={sources} />
          <aside className="card" id="add">
            <p className="eyebrow">Organizers</p>
            <h2 className="h2">Ask to be included</h2>
            <p className="small" style={{ margin: 0 }}>Use the submission form to suggest a calendar or event. To fix or remove a listing, email takedown@truckeevibes.com.</p>
            <div className="row">
              <a className="btn" href="/submit/">Ask to be included</a>
              <a className="btn ghost" href="/bot/">Our bot</a>
            </div>
          </aside>
        </div>
      </main>
      <Footer />
    </>
  );
}
