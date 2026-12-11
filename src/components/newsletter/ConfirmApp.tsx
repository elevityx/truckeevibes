'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { writeCred, readCred, JUST_CONFIRMED_KEY } from '@/lib/newsletter/cred';
import { nlManageConfirm, nlManagePeek, type NlEmailPrefs } from '@/lib/data/newsletter';
import { openFold } from './openFold';
import { NewsletterShell, PrivacyFine } from './parts';
import './newsletter.css';

type View =
  | { k: 'loading' }
  | { k: 'confirming' }
  | { k: 'expired' }
  | { k: 'bad'; code: string; network: boolean }
  | { k: 'ready'; masked: string; intent: NlEmailPrefs; busy: boolean; networkErr: boolean; peekFailed: boolean };

function initialView(): View {
  if (typeof window === 'undefined') return { k: 'loading' };
  const cred = readCred();
  if (!cred?.startsWith('c=')) return { k: 'bad', code: 'forbidden', network: false };
  return { k: 'loading' };
}

function isExpiredCode(code: string): boolean {
  return code === 'expired' || code === 'unknown' || code === 'used' || code === 'superseded' || code === 'suppressed';
}

export default function ConfirmApp() {
  const router = useRouter();
  const [view, setView] = useState<View>(initialView);
  const confirmStartedRef = useRef(false);

  const runConfirm = useCallback(
    async (masked: string, intent: NlEmailPrefs, manual: boolean) => {
      const cred = readCred();
      if (!cred) {
        setView({ k: 'bad', code: 'forbidden', network: false });
        return;
      }
      if (manual) {
        setView((v) => (v.k === 'ready' ? { ...v, busy: true, networkErr: false } : v));
      }
      const r = await nlManageConfirm(cred);
      if (!r.ok) {
        if (r.code === 'network') {
          setView((v) =>
            v.k === 'ready'
              ? { ...v, busy: false, networkErr: true }
              : { k: 'ready', masked, intent, busy: false, networkErr: true, peekFailed: false },
          );
          return;
        }
        if (isExpiredCode(r.code)) {
          setView({ k: 'expired' });
          return;
        }
        setView({ k: 'bad', code: r.code, network: false });
        return;
      }
      writeCred(`t=${r.prefsToken}`);
      try {
        sessionStorage.setItem(JUST_CONFIRMED_KEY, r.already ? 'again' : '1');
      } catch {
        /* sessionStorage unavailable */
      }
      router.replace('/newsletter/manage/');
    },
    [router],
  );

  const startAutoConfirm = useCallback(
    (masked: string, intent: NlEmailPrefs, peekFailed = false) => {
      if (confirmStartedRef.current) return;
      confirmStartedRef.current = true;
      const credNow = readCred();
      if (!credNow) {
        setView({ k: 'bad', code: 'forbidden', network: false });
        return;
      }
      if (peekFailed) {
        setView({ k: 'ready', masked: '', intent: { weekly: false, monthly: false }, busy: true, networkErr: false, peekFailed: true });
      } else {
        setView({ k: 'confirming' });
      }
      void runConfirm(masked, intent, false);
    },
    [runConfirm],
  );

  useEffect(() => {
    if (view.k !== 'loading') return;
    let live = true;
    const cred = readCred();
    if (!cred?.startsWith('c=')) return;
    void nlManagePeek(cred).then((p) => {
      if (!live) return;
      if (!p.ok) {
        if (p.code === 'network') {
          setView({ k: 'bad', code: p.code, network: true });
          return;
        }
        if (p.code === 'used' || p.code === 'superseded') {
          startAutoConfirm('', { weekly: false, monthly: false }, true);
          return;
        }
        if (isExpiredCode(p.code)) {
          setView({ k: 'expired' });
          return;
        }
        setView({ k: 'bad', code: p.code, network: false });
        return;
      }
      if (p.kind !== 'challenge') {
        setView({ k: 'bad', code: 'forbidden', network: false });
        return;
      }
      startAutoConfirm(p.masked, p.intent);
    });
    return () => {
      live = false;
    };
  }, [view.k, startAutoConfirm]);

  if (view.k === 'loading' || view.k === 'confirming') {
    return (
      <NewsletterShell>
        <p className="lede" role="status">
          {view.k === 'confirming' ? 'Confirming your picks…' : 'Loading…'}
        </p>
      </NewsletterShell>
    );
  }

  if (view.k === 'expired') {
    return (
      <NewsletterShell>
        <h1>This link has expired</h1>
        <p className="lede">Confirmation links work for 7 days. We can send you a new one.</p>
        <button type="button" className="btn primary full" onClick={() => openFold('sheet')}>
          Send me a new link
        </button>
        <Link className="btn ghost full" href="/">
          Back to events
        </Link>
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

  if (view.peekFailed) {
    return (
      <NewsletterShell>
        {view.networkErr ? (
          <p className="lede danger" role="alert">
            We couldn&apos;t reach our server. Try again.
          </p>
        ) : (
          <p className="lede" role="status">
            Confirming your picks…
          </p>
        )}
        <button
          type="button"
          className="btn primary full"
          disabled={view.busy}
          onClick={() => void runConfirm(view.masked, view.intent, true)}
        >
          {view.busy ? 'Confirming…' : 'Confirm'}
        </button>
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