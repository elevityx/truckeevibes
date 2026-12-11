'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import './newsletter.css';

export function WaveGlyph() {
  return (
    <span className="big" aria-hidden="true">
      <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <path d="M4 12c2-3 4-3 6 0s4 3 6 0 4-3 6 0" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export function CheckGlyph({ className }: { className?: string }) {
  return (
    <svg className={className ?? 'nl-icon-check'} width={20} height={20} viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="9" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M6 10.2 8.8 13 14 7.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The page body only; the server page.tsx renders the Header and Footer around it (R1a: the shell is server-only). */
export function NewsletterShell({ children }: { children: ReactNode }) {
  return (
    <main className="nl-page wrap">
      <div className="pg nl-sb nl-account">
        <div className="nl-page-card">{children}</div>
      </div>
    </main>
  );
}

export function PrivacyFine() {
  return (
    <p className="lede nl-fineprint">
      Free. No account, no password. <Link href="/privacy/">Privacy</Link>
    </p>
  );
}