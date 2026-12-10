'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { writeCred, readCred } from '@/lib/newsletter/cred';
import { nlManageConfirm, nlManagePeek, type NlEmailPrefs } from '@/lib/data/newsletter';
import { NewsletterShell, PrivacyFine } from './parts';
import './newsletter.css';

const JUST_CONFIRMED_KEY = 'nl:just-confirmed';

type View =
  | { k: 'loading' }
  | { k: 'confirming' }
  | { k: 'bad'; code: string; network: boolean }
  | { k: 'ready'; masked: string; intent: NlEmailPrefs; busy: boolean; networkErr: boolean }
  | { k: 'gone' };

function initialView(): View {
  if (typeof window === 'undefined') return { k: 'loading' };
  const cred = readCred();
  if (!cred?.startsWith('c=')) return { k: 'gone' };
  return { k: 'loading' };
}

export default function ConfirmApp() {
  const router = useRouter();
  const [view, setView] = useState<View>(initialView);
  const confirmStartedRef = useRef(false);

  const runConfirm = useCallback(
    async (masked: string, intent: NlEmailPrefs, manual: boolean) => {
      const cred = readCred();
      if (!cred) return;
      if (manual) {
        setView((v) => (v.k === 'ready' ? { ...v, busy: true, networkErr: false } : v));
      }
      const r = await nlManageConfirm(cred);
      if (!r.ok) {
        if (r.code === 'network') {
          setView({ k: 'ready', masked, intent, busy: false, networkErr: true });
          return;
        }
        setView({ k: 'bad', code: r.code, network: false });
        return;
      }
      writeCred(`t=${r.prefsToken}`);
      try {
        sessionStorage.setItem(JUST_CONFIRMED_KEY, '1');
      } catch {
        /* sessionStorage unavailable */
      }
      router.replace('/newsletter/manage/');
    },
    [router],
  );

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
      if (confirmStartedRef.current) return;
      confirmStartedRef.current = true;
      setView({ k: 'confirming' });
      void runConfirm(p.masked, p.intent, false);
    });
    return () => {
      live = false;
    };
  }, [view.k, runConfirm]);

  if (view.k === 'loading' || view.k === 'confirming') {
    return (
      <NewsletterShell>
        <p className="lede" role="status">
          {view.k === 'confirming' ? 'Confirming your picks…' : 'Loading…'}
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

  if (view.k === 'gone') {
    return (
      <NewsletterShell>
        <h1>This link doesn&apos;t work</h1>
        <Link className="btn primary" href="/">
          Back to events
        </Link>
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
      {view.networkErr ? (
        <p className="lede danger" role="alert">
          We couldn&apos;t reach our server. Try again.
        </p>
      ) : null}
      <button
        type="button"
        className="btn primary full"
        disabled={view.busy}
        onClick={() => void runConfirm(view.masked, view.intent, true)}
      >
        {view.busy ? 'Confirming…' : 'Confirm'}
      </button>
      <p className="lede">Didn&apos;t ask for these? Just close this page. You won&apos;t be subscribed.</p>
      <PrivacyFine />
    </NewsletterShell>
  );
}