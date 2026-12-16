import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import { WORDING_VERSION } from '@/lib/newsletter/wording';
import { SUBMISSION_TERMS_VERSION } from '@/lib/submissions/wording';
import { pageMeta } from '@/lib/seo/meta';

export const metadata = pageMeta({
  path: '/privacy/',
  title: 'Privacy | TruckeeVibes',
  description: 'What TruckeeVibes stores for email picks, who processes it, and how to delete your address.',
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

            <h2 className="h2">Event and calendar submissions</h2>
            <p>When you submit an event or suggest a calendar at <a href="/submit/">/submit/</a>, we store what you entered (including contact email for verification), optional photo files until staff review, and a keyed network fingerprint in hourly rate-limit counters kept about 30 days. We do not publish your contact email or original uploads. Cloudflare Turnstile runs the bot check on submit. Staff review happens before anything is published.</p>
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
