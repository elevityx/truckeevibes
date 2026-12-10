import Lockup from '@/components/brand/Lockup';
import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import Link from 'next/link';
import { SAMPLE_PICKS, type SamplePick } from '@/components/newsletter/samplePicks';
import '@/components/newsletter/newsletter.css';

export const metadata = {
  title: 'Sample Sunday picks email · TruckeeVibes',
  description: 'A static sample of our weekly picks email.',
  robots: { index: false, follow: false },
};

/** Static sample of screen 5 (no “More for you” block). */
export default function SamplePage() {
  return (
    <>
      <Header />
      <main className="wrap nl-sample">
        <div className="pg">
          <p className="eyebrow">Sample email</p>
          <h1 className="hero">Sunday weekly picks</h1>
          <p className="lede">This is what our weekly email looks like. Every event links to its organizer on TruckeeVibes.</p>
          <SampleMail />
        </div>
      </main>
      <Footer />
    </>
  );
}

function sampleMetaLine(p: SamplePick): string {
  if (p.sampleMeta) return p.sampleMeta;
  const time = p.whenCaps.split(' · ').slice(1).join(' · ').toLowerCase();
  return `${time} · ${p.where}`;
}

function sampleDateChip(whenCaps: string): { w: string; d: string } {
  const m = whenCaps.match(/^(\w{3}) \w{3} (\d+)/);
  if (!m) return { w: '', d: '' };
  return { w: m[1].charAt(0) + m[1].slice(1).toLowerCase(), d: m[2] };
}

function SampleMail() {
  return (
    <div className="mail">
      <Lockup />
      <p className="eyebrow" style={{ marginTop: 10 }}>
        Our picks · Mon Dec 7 – Sun Dec 13
      </p>
      <h2 className="hero">7 picks for the week</h2>
      <p className="lede">Snowplay opens, a bass legend plays the Red Room, and the airport flips pancakes. Here&apos;s the week.</p>

      {SAMPLE_PICKS.map((p) => {
        const { w, d } = sampleDateChip(p.whenCaps);
        return (
          <Pick
            key={`${p.whenCaps}-${p.title}`}
            w={w}
            d={d}
            title={p.title}
            meta={sampleMetaLine(p)}
            line={p.blurb}
            free={p.free}
            top={p.topPick}
          />
        );
      })}

      <p style={{ textAlign: 'center', marginTop: 16 }}>
        <Link className="btn primary" href="/">
          See live events
        </Link>
      </p>
      <SampleFoot />
    </div>
  );
}

function Pick({
  w,
  d,
  title,
  meta,
  line,
  free,
  top,
}: {
  w: string;
  d: string;
  title: string;
  meta: string;
  line: string;
  free?: boolean;
  top?: boolean;
}) {
  return (
    <div className="pick">
      <div className="date">
        <div className="w">{w}</div>
        <div className="d">{d}</div>
      </div>
      <div>
        <div className="t">
          {title}
          {free ? <span className="tag">FREE</span> : null}
          {top ? <span className="tag mark">TOP PICK</span> : null}
        </div>
        <div className="m">{meta}</div>
        <div className="l">{line}</div>
      </div>
    </div>
  );
}

function SampleFoot() {
  return (
    <div className="foot">
      You get this because you subscribed to TruckeeVibes picks.
      <br />
      Every event links to its organizer; check details there.
      <br />
      TruckeeVibes · truckeevibes.com · picked by a local, no ads
    </div>
  );
}