import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import { listNames, OWNER_DECISION_SOURCES, SCHEDULED_OWNER_DECISION_SOURCES } from '@/lib/ownerDecisionSources';
import { pageMeta } from '@/lib/seo/meta';

export const metadata = pageMeta({
  path: '/bot/',
  title: 'About the TruckeeVibes crawler',
  description: 'What the TruckeeVibes bot fetches, how often, and how to ask us to stop.',
});

const mwf = (ua: 'bot' | 'curl') => OWNER_DECISION_SOURCES.filter((s) => s.ua === ua && s.frequency === 'mwf').map((s) => s.name);
const weekly = (ua: 'bot' | 'curl') => OWNER_DECISION_SOURCES.filter((s) => s.ua === ua && s.frequency === 'weekly').map((s) => s.name);

// Static server component: no data, no client JS.
export default function BotPage() {
  const curlMwf = listNames(mwf('curl'));
  const curlWeekly = listNames(weekly('curl'));
  const botMwf = listNames(mwf('bot'));
  const botWeekly = listNames(weekly('bot'));
  return (
    <>
      <Header current="bot" />
      <main className="wrap">
        <div className="pg prose">
          <p className="eyebrow">Our bot</p>
          <div className="rule" />
          <h1 className="hero">The TruckeeVibes crawler</h1>
          <p style={{ marginTop: 16 }}>TruckeeVibes lists local events by reading public calendars. This page says exactly what our crawler does.</p>

        <h2 className="h2">Who we are</h2>
        <p>Our scheduled crawler identifies itself with this user agent:</p>
        <p className="card"><code>TruckeeVibesBot/1.0 (+https://truckeevibes.com/bot/)</code></p>
        <p>Sources we read by the owner&apos;s decision are listed below; most use this user agent, and a few older ones use plain curl.</p>

        <h2 className="h2">What we fetch</h2>
        <ul>
          <li>Public event calendars, feeds and event pages only. We never log in to anything.</li>
          <li>
            We read a source after reviewing its terms and robots.txt; most sources allow it. For a few, the owner of TruckeeVibes decided to list their public events even though their terms or robots.txt ask automated readers to stay away, and those are named below.
          </li>
          <li>About once a month we also open the venue page behind each weekly special we list (for example a Taco Tuesday), to check it is still offered. If the page no longer shows it, we stop listing it.</li>
        </ul>

        <h2 className="h2">How often</h2>
        <ul>
          <li>At most 4 times a day per source our crawler reads.</li>
          <li>At most 1 request per second per host.</li>
          <li>We honor Crawl-delay on every source our crawler reads and never fetch faster than one request per second per host.</li>
          <li>On sources our crawler reads, conditional requests avoid downloading an unchanged page again.</li>
          <li>The sources listed under &ldquo;Sources we read by the owner&apos;s decision&rdquo; wait at least 6 seconds between requests.</li>
        </ul>

        <h2 className="h2">Rules we follow</h2>
        <ul>
          <li>
            We follow robots.txt for every source except the few the owner has decided to list anyway (named below). We never log in, never solve or get past a bot check, waiting room or CAPTCHA, and never disguise our user agent as a browser.
          </li>
          <li>Sites that block AI agents are never processed by an LLM. An AI assistant reviews the facts we store (title, time, place, link) to decide what gets listed. It never sees events from sites that block AI agents.</li>
          <li>We store facts only (title, time, place, link). We write our own short descriptions, link back to the organizer, and never copy images.</li>
        </ul>

        <h2 className="h2">Calendars we read by the owner&apos;s decision</h2>
        <p>
          Four scheduled page readers (North Lake Tahoe SnowFest, Sierra State Parks Foundation, Auburn Ski Club Training Center and Arts for the Schools) are listed after the owner accepted Squarespace&apos;s Acceptable Use Policy §1.6 on crawling (2026-11-30). Our crawler reads their public list pages with{' '}
          <code>TruckeeVibesBot/1.0</code>, honors robots.txt, and follows each source&apos;s cadence ({SCHEDULED_OWNER_DECISION_SOURCES.map((s) => `${s.name} ${s.cadence}`).join('; ')}).
        </p>
        <h2 className="h2">Sources we read by the owner&apos;s decision</h2>
        <p>
          Read by the owner&apos;s decision with our crawler&apos;s user agent: {botMwf} (up to three times a week)
          {botWeekly ? ` and ${botWeekly} (weekly)` : ''}. We keep facts only (title, date, time, place and a link back), never descriptions, images or contact details. If a site refuses a request (an error such as 403) or sends us to a waiting room or bot check, we stop, record it and do not retry.
        </p>
        <p>
          These sources restrict automated reading on their sites: {curlMwf}
          {curlWeekly ? ` and ${curlWeekly}` : ''}. The owner of TruckeeVibes decided to list their events anyway. These sources use plain curl with its default user agent, wait at least 6 seconds between requests, never log in and never change the user agent to look like a browser. If a source refuses a request, we stop, record it and do not retry. Any of them can ask us to stop at the address below.
        </p>

        <h2 className="h2">Ask us to stop</h2>
        <p>
          Organizers can opt out at any time by emailing <a href="mailto:takedown@truckeevibes.com">takedown@truckeevibes.com</a>.
          We stop reading the source and remove its events from the site within 2 days of your email.
        </p>
        </div>
      </main>
      <Footer />
    </>
  );
}