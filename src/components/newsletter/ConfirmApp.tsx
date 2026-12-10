'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { writeCred, readCred } from '@/lib/newsletter/cred';
import { localDate, monthDay } from '@/lib/time/pacific';
import { REGION_TZ } from '@/lib/filters/predicates';
import {
  nlManageConfirm,
  nlManagePeek,
  nlNextSends,
  type NlEmailPrefs,
} from '@/lib/data/newsletter';
import { NewsletterShell, LivePickRows, PrivacyFine, SamplePickRows, UnsubscribeFine, prefsSummaryLabel } from './parts';
import { formatFirstSend } from './formatSends';
import { SAMPLE_PICKS } from './samplePicks';
import { nlPicksEmailTeaser } from '@/lib/newsletter/livePicksFormat';
import { useLatestPicks } from './useLatestPicks';
import './newsletter.css';

type View =
  | { k: 'loading' }
  | { k: 'bad'; code: string; network: boolean }
  | { k: 'ready'; masked: string; intent: NlEmailPrefs; busy: boolean }
  | { k: 'done'; line: string; masked: string; prefs: NlEmailPrefs; chipIso: string | null };

function initialView(): View {
  if (typeof window === 'undefined') return { k: 'loading' };
  const cred = readCred();
  if (!cred?.startsWith('c=')) return { k: 'bad', code: 'forbidden', network: false };
  return { k: 'loading' };
}

function firstChipIso(sends: Awaited<ReturnType<typeof nlNextSends>>, intent: NlEmailPrefs): string | null {
  if (!intent.monthly && intent.weekly) return sends.weekly;
  if (intent.monthly && !intent.weekly) return sends.monthly;
  return sends.weekly ?? sends.monthly;
}

function chipParts(iso: string): { mon: string; day: string } | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const ymd = localDate(ms, REGION_TZ);
  const mon = monthDay(ymd).split(' ')[0].slice(0, 3).toUpperCase();
  const day = ymd.slice(8, 10).replace(/^0/, '');
  return { mon, day };
}

export default function ConfirmApp() {
  const [view, setView] = useState<View>(initialView);
  const livePicks = useLatestPicks();

  useEffect(() => {
    if (view.k !== 'loading') return;
    let live = true;
    const cred = readCred();
    if (!cred?.startsWith('c=')) return;
    void nlManagePeek(cred).then((p) => {
      if (!live) return;
      if (!p.ok) {
        setView({ k: 'bad', code: p.code, network: p.code === 'network' });
        return;
      }
      if (p.kind !== 'challenge') {
        setView({ k: 'bad', code: 'forbidden', network: false });
        return;
      }
      setView({ k: 'ready', masked: p.masked, intent: p.intent, busy: false });
    });
    return () => {
      live = false;
    };
  }, [view.k]);

  const confirm = async () => {
    const cred = readCred();
    if (!cred) return;
    setView((v) => (v.k === 'ready' ? { ...v, busy: true } : v));
    const r = await nlManageConfirm(cred);
    if (!r.ok) {
      setView({ k: 'bad', code: r.code, network: r.code === 'network' });
      return;
    }
    writeCred(`t=${r.prefsToken}`);
    const sends = await nlNextSends();
    const intent = view.k === 'ready' ? view.intent : { weekly: true, monthly: true };
    const line = formatFirstSend(sends, intent);
    const masked = view.k === 'ready' ? view.masked : '';
    const chipIso = firstChipIso(sends, intent);
    setView({ k: 'done', line, masked, prefs: intent, chipIso });
  };

  if (view.k === 'loading') {
    return (
      <NewsletterShell>
        <p className="lede" role="status">
          Loading…
        </p>
      </NewsletterShell>
    );
  }

  if (view.k === 'bad') {
    return (
      <NewsletterShell>
        <h1>This link doesn&apos;t work</h1>
        <p className="lede">
          {view.network
            ? "Can't reach the server. Check your connection and try again."
            : 'It may be expired or already used. Check your inbox for a newer email from us.'}
        </p>
        <Link className="btn primary" href="/">
          Back to events
        </Link>
      </NewsletterShell>
    );
  }

  if (view.k === 'done') {
    const chip = view.chipIso ? chipParts(view.chipIso) : null;
    return (
      <NewsletterShell>
        <p className="eyebrow">Subscription confirmed</p>
        <h1>You&apos;re in</h1>
        {chip ? (
          <div className="next-send">
            <div className="nl-date-chip">
              <span>{chip.mon}</span>
              <b>{chip.day}</b>
            </div>
            <p>{view.line}</p>
          </div>
        ) : (
          <p className="lede">{view.line}</p>
        )}
        <p className="lede">
          {prefsSummaryLabel(view.prefs)} will go to <strong>{view.masked}</strong>. All times Pacific.
        </p>
        <div className="nl-done-actions">
          <Link className="btn primary" href="/">
            Back to events
          </Link>
          <Link
            className="btn ghost"
            href="/newsletter/manage/"
            onClick={() => {
              const cred = readCred();
              if (cred) writeCred(cred);
            }}
          >
            Change what I get
          </Link>
        </div>
        <div className="nl-confirmed-picks">
          {livePicks ? (
            <>
              <p className="eyebrow">{nlPicksEmailTeaser(livePicks.periodStart)}</p>
              <LivePickRows picks={livePicks.picks.slice(0, 2)} linkTitles />
            </>
          ) : (
            <>
              <p className="eyebrow">From a recent email</p>
              <SamplePickRows picks={SAMPLE_PICKS.slice(0, 2)} />
            </>
          )}
        </div>
        <UnsubscribeFine />
      </NewsletterShell>
    );
  }

  return (
    <NewsletterShell>
      <p className="eyebrow">One last step</p>
      <h1>Confirm your picks</h1>
      <p className="lede">
        You asked for Truckee Vibes emails at <strong>{view.masked}</strong>.
      </p>
      <div className="choice-receipt">
        {view.intent.weekly ? (
          <div className="receipt-row">
            <strong>Weekly picks</strong>
            <p>5–7 picks for the coming week. Sunday evenings at 6 pm.</p>
          </div>
        ) : null}
        {view.intent.monthly ? (
          <div className="receipt-row">
            <strong>Monthly picks</strong>
            <p>A Wednesday evening, 1–2 weeks before each month.</p>
          </div>
        ) : null}
      </div>
      <p className="explanation">Some email apps open links on their own. Tap Confirm so we know it&apos;s you.</p>
      <button type="button" className="btn primary full" disabled={view.busy} onClick={() => void confirm()}>
        {view.busy ? 'Confirming…' : 'Confirm'}
      </button>
      <p className="lede">Didn&apos;t ask for these? Just close this page. You won&apos;t be subscribed.</p>
      <PrivacyFine />
    </NewsletterShell>
  );
}