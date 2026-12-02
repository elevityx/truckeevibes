'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { writeCred, readCred } from '@/lib/newsletter/cred';
import {
  nlManageConfirm,
  nlManagePeek,
  nlNextSends,
  type NlEmailPrefs,
} from '@/lib/data/newsletter';
import { intentLabel, NewsletterShell, PartyGlyph } from './parts';
import { formatFirstSend } from './formatSends';
import './newsletter.css';

type View =
  | { k: 'loading' }
  | { k: 'bad'; code: string; network: boolean }
  | { k: 'ready'; masked: string; intent: NlEmailPrefs; busy: boolean }
  | { k: 'done'; line: string };

function initialView(): View {
  if (typeof window === 'undefined') return { k: 'loading' };
  const cred = readCred();
  if (!cred?.startsWith('c=')) return { k: 'bad', code: 'forbidden', network: false };
  return { k: 'loading' };
}

export default function ConfirmApp() {
  const [view, setView] = useState<View>(initialView);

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
    setView({ k: 'done', line });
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
        <h2>This link doesn&apos;t work</h2>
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
    return (
      <NewsletterShell>
        <div className="center">
          <PartyGlyph />
        </div>
        <h2 className="center">You&apos;re in</h2>
        <p className="center lede">{view.line}</p>
        <Link
          className="btn primary"
          href="/newsletter/manage/"
          onClick={() => {
            const cred = readCred();
            if (cred) writeCred(cred);
          }}
        >
          Change what I get
        </Link>
        <Link className="btn ghost" href="/newsletter/sample/" style={{ marginTop: 8 }}>
          See a sample Sunday email
        </Link>
      </NewsletterShell>
    );
  }

  return (
    <NewsletterShell>
      <p className="eyebrow">Almost done</p>
      <h2>Confirm {view.masked}</h2>
      <p className="lede">You asked for:</p>
      <div className="row" style={{ display: 'block' }}>
        <b>{intentLabel(view.intent)}</b>
      </div>
      <p className="lede">Tap the button to start getting our picks.</p>
      <button type="button" className="btn primary" disabled={view.busy} onClick={() => void confirm()}>
        {view.busy ? 'Confirming…' : 'Confirm'}
      </button>
      <p className="lede" style={{ marginTop: 10 }}>
        Why a button? Some email apps open links on their own; this way only you can confirm.
      </p>
    </NewsletterShell>
  );
}