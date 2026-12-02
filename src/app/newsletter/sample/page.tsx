import Lockup from '@/components/brand/Lockup';
import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import Link from 'next/link';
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

function SampleMail() {
  return (
    <div className="mail">
      <Lockup />
      <p className="eyebrow" style={{ marginTop: 10 }}>
        Our picks · Mon Dec 7 – Sun Dec 13
      </p>
      <h2 className="hero">7 picks for the week</h2>
      <p className="lede">Snowplay opens, a bass legend plays the Red Room, and the airport flips pancakes. Here&apos;s the week.</p>

      <Pick w="Wed" d="9" title="Craft at the Library: Create a Reindeer with Cardboard" meta="4 pm · Truckee Library, Truckee" line="Kids build a cardboard reindeer at the library." />
      <Pick w="Thu" d="10" title="Backcountry Film Festival" meta="6 pm · Alibi Ale Works Incline Public House, Incline Village" line="The touring backcountry film night stops in Incline." />
      <Pick w="Thu" d="10" title="Tangled Roots Open Mic & Reading Series" meta="6 pm · Alibi Ale Works Truckee Public House, Truckee" line="Music and readings from locals. Free." free />
      <Pick w="Fri" d="11" title="Snowplay Opening Day" meta="12:15 pm · Snowplay, Truckee" line="The sledding hill opens for the season." />
      <Pick
        w="Fri"
        d="11"
        title="Victor Wooten & The Wooten Brothers"
        meta="8 pm · Crystal Bay Casino Red Room, Crystal Bay · seated show"
        line="Bass legend Victor Wooten with his brothers."
        top
      />
      <Pick w="Sat" d="12" title="EAA Chapter 1073 Pancake Breakfast" meta="8 am · Truckee Tahoe Airport, Truckee" line="Pancakes next to the planes, a family favorite." />
      <Pick w="Sun" d="13" title='XC Skill Clinic – Skate Skiing: "Happy Feet"' meta="9 am · Alder Creek Adventure Center, Truckee" line="An early-season skate-ski clinic." />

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