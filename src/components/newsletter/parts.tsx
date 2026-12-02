'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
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

/** The page body only; the server page.tsx renders the Header and Footer around it (R1a: the shell is server-only). */
export function NewsletterShell({ children }: { children: ReactNode }) {
  return (
    <main className="nl-page wrap">
      <div className="pg nl-sb">{children}</div>
    </main>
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