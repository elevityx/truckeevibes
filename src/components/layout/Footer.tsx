import Lockup from '@/components/brand/Lockup';
import NewsletterEntry from '@/components/newsletter/NewsletterEntry';
import { SISTER_SITES } from '@/config/features';
import { AREA_DEFS } from '@/lib/areas';
import { LISTS } from '@/lib/lists';
import { INSTAGRAM_URL } from '@/lib/social';

function Site({ name, href }: { name: string; href: string | null }) {
  return href ? <a href={href} rel="noopener noreferrer">{name}</a> : <>{name}</>;
}

/** Site footer, rendered by each server page (never by a client component). */
export default function Footer({ showSignup = true }: { showSignup?: boolean }) {
  return (
    <div className="wrap">
      <footer className="foot">
        <div className="foot-top">
          <Lockup small />
          <nav className="row" aria-label="Footer">
            <a href="/sources/">Sources</a>
            <a href="/about/">About</a>
            <a href="/privacy/">Privacy</a>
            <a href="/submit/">Add an event or calendar</a>
            <a href="/bot/">Our bot</a>
            <a href={INSTAGRAM_URL} rel="noopener noreferrer">Instagram</a>
          </nav>
        </div>
        <p className="small foot-when">
          <a href="/this-week/">This week</a> · <a href="/this-weekend/">This weekend</a>
        </p>
        {/* SEO S5 + A3-2: every list and area page, as the mockup's two headed columns under the site links (which stay as they are, AC-R1b-CO2). */}
        <nav className="foot-index" aria-label="Lists and areas">
          <div>
            <h2 className="foot-h">Lists</h2>
            <ul>
              {LISTS.filter((l) => l.slug !== 'all').map((l) => (
                <li key={l.slug}>
                  <a href={l.path}>{l.label}</a>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h2 className="foot-h">Areas</h2>
            <ul>
              {AREA_DEFS.map((d) => (
                <li key={d.slug}>
                  <a href={`/area/${d.slug}/`}>{d.label}</a>
                </li>
              ))}
            </ul>
          </div>
        </nav>
        {/* Its own line, so the four nav links keep their edges (AC-R1b-CO2); nothing renders while enrollment is closed. */}
        {showSignup ? <NewsletterEntry kind="footer" /> : null}
        <p className="small">
          Built and maintained by <a href="https://elevityx.com" rel="noopener noreferrer">ElevityX</a>.
        </p>
        <p className="small">Events in Truckee and North Lake Tahoe, all on one free list. Live music, art, kids&apos; events, outdoors, food and drink, and nights out. In Truckee, Donner Lake, Tahoe City, Olympic Valley, Kings Beach and Incline Village.</p>
        <p className="small">
          Sister sites: <Site name="TruckeeLights" href={SISTER_SITES.lights} /> (Christmas and winter) and <Site name="TruckeeFrights" href={SISTER_SITES.frights} /> (Halloween and fall) draw from this list.
        </p>
        <p className="small">No cookies, no accounts.</p>
        <p className="small">Truckee sits on the ancestral homeland of the Washoe (Wašiw) people.</p>
      </footer>
    </div>
  );
}
