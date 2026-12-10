import Lockup from '@/components/brand/Lockup';
import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import { SAMPLE_PICKS } from '@/components/newsletter/samplePicks';
import Link from 'next/link';
import '@/components/newsletter/newsletter.css';

export const metadata = {
  title: 'Sample Sunday picks email · TruckeeVibes',
  description: 'A static sample of our weekly picks email.',
  robots: { index: false, follow: false },
};

const LINES = [
  'Kids build a cardboard reindeer at the library.',
  'The touring backcountry film night stops in Incline.',
  'Music and readings from locals. Free.',
  'The sledding hill opens for the season.',
  'Bass legend Victor Wooten with his brothers.',
  'Pancakes next to the planes, a family favorite.',
  'An early-season skate-ski clinic.',
];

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

function SampleMail() {
  return (
    <div className="mail">
      <Lockup />
      <p className="eyebrow" style={{ marginTop: 10 }}>
        Our picks · Mon Dec 7 – Sun Dec 13
      </p>
      <h2 className="hero">7 picks for the week</h2>
      <p className="lede">Snowplay opens, a bass legend plays the Red Room, and the airport flips pancakes. Here&apos;s the week.</p>

      {SAMPLE_PICKS.map((p, i) => (
        <SamplePick key={p.title} pick={p} line={LINES[i] ?? ''} top={i === 4} />
      ))}

      <p style={{ textAlign: 'center', marginTop: 16 }}>
        <Link className="btn primary" href="/">
          See live events
        </Link>
      </p>
      <SampleFoot />
    </div>
  );
}

function SamplePick({ pick, line, top }: { pick: (typeof SAMPLE_PICKS)[number]; line: string; top?: boolean }) {
  const dayParts = pick.whenCaps.split(' ');
  const w = dayParts[0] ?? 'WED';
  const d = dayParts[2] ?? '9';
  const clock = pick.whenCaps.split(' · ')[1] ?? '';
  const meta = clock ? `${clock.toLowerCase()} · ${pick.where}` : pick.where;

  return (
    <div className="pick">
      <div className="date">
        <div className="w">{w.charAt(0) + w.slice(1, 3).toLowerCase()}</div>
        <div className="d">{d}</div>
      </div>
      <div>
        <div className="t">
          {pick.title}
          {pick.free ? <span className="tag">FREE</span> : null}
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