import type { Metadata } from 'next';
import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';

export const metadata: Metadata = {
  title: 'About the TruckeeVibes crawler',
  description: 'What the TruckeeVibes bot fetches, how often, and how to ask us to stop.',
  alternates: { canonical: '/bot/' },
};

// Static server component: no data, no client JS.
export default function BotPage() {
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
        <p>Six venues listed below are the exception: we read them with plain curl and its default user agent.</p>

        <h2 className="h2">What we fetch</h2>
        <ul>
          <li>Public event calendars, feeds and event pages only. We never log in to anything.</li>
          <li>Each source our crawler reads is fetched only after we have reviewed its terms and recorded that automated reading is allowed.</li>
        </ul>

        <h2 className="h2">How often</h2>
        <ul>
          <li>At most 4 times a day per source our crawler reads.</li>
          <li>At most 1 request per second per host.</li>
          <li>We honor Crawl-delay on every source our crawler reads and never fetch faster than one request per second per host.</li>
          <li>On sources our crawler reads, conditional requests avoid downloading an unchanged page again.</li>
        </ul>

        <h2 className="h2">Rules we follow</h2>
        <ul>
          <li>We honor robots.txt for our user agent and for the wildcard agent on every source our crawler reads.</li>
          <li>Sites that block AI agents are never processed by an LLM. An AI assistant reviews the facts we store (title, time, place, link) to decide what gets listed. It never sees events from sites that block AI agents.</li>
          <li>We store facts only (title, time, place, link). We write our own short descriptions, link back to the organizer, and never copy images.</li>
        </ul>

        <h2 className="h2">Venues we read by the owner&apos;s decision</h2>
        <p>
          These six are read with plain curl at most a few times a week, at least 6 seconds between requests, without reading robots.txt or sending conditional requests.
        </p>
        <p>
          Six venues restrict automated reading on their sites: Bar of America, Diamond Peak, FiftyFifty Brewing, IVGID, Tahoe National Brewing and the Truckee Donner Recreation and Park District class catalog. The owner of TruckeeVibes decided to list their events anyway, so we read them on a schedule: the five venue calendars up to three times a week, the park district catalog once a week, and on any day a read is requested in our admin. These reads use plain curl with its default user agent, wait at least 6 seconds between requests, never log in and never change the user agent to look like a browser. If a venue refuses a request, we stop, record it and do not retry. Any of them can ask us to stop at the address below.
        </p>

        <h2 className="h2">Ask us to stop</h2>
        <p>
          Organizers can opt out at any time by emailing <a href="mailto:takedown@truckeevibes.com">takedown@truckeevibes.com</a>.
          We remove the source and its events within 48 hours.
        </p>
        </div>
      </main>
      <Footer />
    </>
  );
}
