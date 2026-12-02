'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import Header from '@/components/layout/Header';
import Footer from '@/components/layout/Footer';
import type { NlEmailPrefs } from '@/lib/data/newsletter';
import './newsletter.css';

export function intentLabel(intent: NlEmailPrefs): string {
  if (intent.weekly && intent.monthly) return 'Weekly + monthly picks';
  if (intent.weekly) return 'Weekly picks';
  if (intent.monthly) return 'Monthly picks';
  return 'No picks selected';
}

export function MailGlyph() {
  return (
    <span className="big" aria-hidden="true">
      ✉️
    </span>
  );
}

export function PartyGlyph() {
  return (
    <span className="big" aria-hidden="true">
      🎉
    </span>
  );
}

export function WaveGlyph() {
  return (
    <span className="big" aria-hidden="true">
      👋
    </span>
  );
}

export function NewsletterShell({ children }: { children: ReactNode }) {
  return (
    <>
      <Header />
      <main className="nl-page wrap">
        <div className="pg nl-sb">{children}</div>
      </main>
      <Footer />
    </>
  );
}

export function SwitchToggle({
  label,
  hint,
  on,
  onToggle,
}: {
  label: string;
  hint: string;
  on: boolean;
  onToggle(): void;
}) {
  return (
    <div className="tog">
      <span>
        <b>{label}</b>
        <br />
        <span className="lede">{hint}</span>
      </span>
      <button
        type="button"
        className="sw"
        role="switch"
        aria-checked={on}
        aria-label={label}
        onClick={onToggle}
      >
        <span className="tr" aria-hidden="true" />
      </button>
    </div>
  );
}

export function PrivacyFine() {
  return (
    <p className="lede" style={{ marginTop: 10 }}>
      We&apos;ll email you once to confirm. Unsubscribe anytime, in one click.{' '}
      <Link href="/privacy/">Privacy</Link>
    </p>
  );
}