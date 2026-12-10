'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { NlEmailPrefs, NlLatestPick } from '@/lib/data/newsletter';
import { nlPeriodRangeLabel, nlPickWhenCaps, nlPickWhere } from '@/lib/newsletter/livePicksFormat';
import type { SamplePick } from './samplePicks';
import './newsletter.css';

export function prefsSummaryLabel(prefs: NlEmailPrefs): string {
  if (prefs.weekly && prefs.monthly) return 'Weekly and monthly picks';
  if (prefs.weekly) return 'Weekly picks';
  if (prefs.monthly) return 'Monthly picks';
  return 'No picks selected';
}

export function intentLabel(intent: NlEmailPrefs): string {
  return prefsSummaryLabel(intent);
}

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

export function SamplePickRows({ picks }: { picks: SamplePick[] }) {
  return (
    <div className="nl-pick-list">
      {picks.map((p) => (
        <section className="nl-pick" key={`${p.whenCaps}-${p.title}`}>
          <p className="nl-pick-when">{p.whenCaps}</p>
          <h4 className="nl-pick-title">
            {p.title}
            {p.free ? <span className="nl-pick-free">Free</span> : null}
          </h4>
          <p className="nl-pick-where">{p.where}</p>
        </section>
      ))}
    </div>
  );
}

export function LivePickRows({ picks, linkTitles = false }: { picks: NlLatestPick[]; linkTitles?: boolean }) {
  return (
    <div className="nl-pick-list">
      {picks.map((p) => (
        <section className="nl-pick" key={p.slug}>
          <p className="nl-pick-when">{nlPickWhenCaps(p)}</p>
          <h4 className="nl-pick-title">
            {linkTitles ? (
              <Link href={`/?e=${encodeURIComponent(p.slug)}`} prefetch={false}>
                {p.title}
              </Link>
            ) : (
              p.title
            )}
            {p.free ? <span className="nl-pick-free">Free</span> : null}
          </h4>
          <p className="nl-pick-where">{nlPickWhere(p)}</p>
        </section>
      ))}
    </div>
  );
}

export function LivePicksPeriodMeta({ periodStart, periodEnd }: { periodStart: string; periodEnd: string }) {
  return <p className="meta preview-range">{nlPeriodRangeLabel(periodStart, periodEnd)}</p>;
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

export function UnsubscribeFine() {
  return (
    <p className="lede nl-fineprint">
      Unsubscribe in one click, in every email. <Link href="/privacy/">Privacy</Link>
    </p>
  );
}