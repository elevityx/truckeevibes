import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import { WORDING_VERSION } from '@/lib/newsletter/wording';
import { SUBMISSION_TERMS_VERSION } from '@/lib/submissions/wording';
import { pageMeta } from '@/lib/seo/meta';

export const metadata = pageMeta({
  path: '/privacy/',
  title: 'Privacy | TruckeeVibes',
  description: 'What TruckeeVibes stores for email picks and event submissions, who processes it, and how to delete your address.',
});

// Server component: static copy in step with newsletter storage (spec §2 step 6).
export default function PrivacyPage() {
  return (
    <>
      <Header current="privacy" />
      <main className="wrap">
        <div className="pg">
          <p className="eyebrow">Privacy</p>
          <div className="rule" />
          <h1 className="hero">What we keep and why</h1>
          <div className="prose" style={{ marginTop: 16 }}>
            <p>TruckeeVibes is a free events list. The main site needs no account. This page is about our email picks, which are optional.</p>
            <p>It also covers events and calendars that people send us.</p>

            <h2 className="h2">Event and calendar submissions</h2>
            <p>
              When you send an event or a calendar at <a href="/submit/">/submit/</a>, staff review it before anything is published.
              This is what we keep and why:
            </p>
            <ul>
              <li>
                <strong>What you typed,</strong> including your contact email and organizer name. We use the contact details only to check
                the entry and to reach you about it. Only staff can see them, and we never publish your contact email.
                We keep them with the entry and have set no end date.
              </li>
              <li>
                <strong>A copy by email.</strong> Each entry, with its contact email, is also sent to our staff inbox through Resend, our email
                processor. Photos are not in that email.
              </li>
              <li>
                <strong>Photos you attach.</strong> Your browser makes each photo smaller and removes its hidden data, such as location, before
                sending it. Only staff can see the copy you send. We delete that copy within about two hours after the entry is declined or approved. If you
                allowed social media use and the photo is approved, we keep it until 30 days after the event: for a weekly series that is
                30 days after its end date, or 120 days after its first day if it has no end date. An upload that is never finished is
                deleted within a few hours. Photos that staff approve are published with the event.
              </li>
              <li>
                <strong>A keyed code derived from your network address,</strong> never the address itself. It limits how many entries one
                connection can send in an hour and in a day. It is not stored with your entry, and we delete it within about an hour after that
                day ends.
              </li>
            </ul>
            <p>
              Cloudflare Turnstile runs the bot check when you send the form.
            </p>
            <p>
              To have your contact details deleted, write to <a href="mailto:takedown@truckeevibes.com">takedown@truckeevibes.com</a> from
              the address you used. We then erase your contact email, organizer name and description text, delete the private copies of your
              photos and the emailed copy in our staff inbox, and close entries that are still waiting for review. The title, venue, dates and
              links stay in our records, and an event that is already published stays listed unless you ask us to remove it too.
            </p>
            <p>Submission wording id: {SUBMISSION_TERMS_VERSION}</p>

            <h2 className="h2">Email picks</h2>
            <p>When you subscribe, we store:</p>
            <ul>
              <li>
                Your email address, used only to send picks and to open your settings from links in those emails.
              </li>
              <li>Your choices: weekly picks, monthly picks, or both.</li>
              <li>When you agreed, and which privacy wording you saw ({WORDING_VERSION}).</li>
            </ul>

            <h2 className="h2">Who processes it</h2>
            <ul>
              <li>Resend is our email processor. It sends and delivers our mail.</li>
              <li>Cloudflare Turnstile runs the bot check when you subscribe.</li>
              <li>
                Cloudflare Web Analytics measures traffic on every page, including newsletter pages. It is
                cookieless. It never sees the link codes in those emails because the newsletter page clears them
                before any other script runs.
              </li>
            </ul>

            <h2 className="h2">Rate limits</h2>
            <p>
              When we turn on IP-based limits, we keep a keyed code derived from your network address, never the IP
              address itself, in hourly counters kept for 30 days.
            </p>

            <h2 className="h2">Delete and recall</h2>
            <p>
              To remove your address, choose &quot;Delete my email&quot; on the newsletter manage page.
            </p>
            <p>Mail we have already accepted into Resend can&apos;t be recalled.</p>

            <h2 className="h2">Tracking</h2>
            <p>We use no click or interest tracking in our emails or on the site at launch.</p>

            <p className="small" style={{ marginTop: 20 }}>
              Privacy wording id: {WORDING_VERSION}
            </p>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
