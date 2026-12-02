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
  | { k: 'bad'; code: string }
  | { k: 'ready'; masked: string; intent: NlEmailPrefs; busy: boolean }
  | { k: 'done'; line: string; prefsToken: string };

export default function ConfirmApp() {
  const [view, setView] = useState<View>({ k: 'loading' });

  useEffect(() => {
    let live = true;
    const cred = readCred();
    if (!cred?.startsWith('c=')) {
      setView({ k: 'bad', code: 'forbidden' });
      return;
    }
    void nlManagePeek(cred).then((p) => {
      if (!live) return;
      if (!p.ok || p.kind !== 'challenge') return setView({ k: 'bad', code: p.ok ? 'forbidden' : p.code });
      setView({ k: 'ready', masked: p.masked, intent: p.intent, busy: false });
    });
    return () => {
      live = false;
    };
  }, []);

  const confirm = async () => {
    const cred = readCred();
    if (!cred) return;
    setView((v) => (v.k === 'ready' ? { ...v, busy: true } : v));
    const r = await nlManageConfirm(cred);
    if (!r.ok) {
      setView({ k: 'bad', code: r.code });
      return;
    }
    writeCred(`t=${r.prefsToken}`);
    const sends = await nlNextSends();
    const line = formatFirstSend(sends);
    setView({ k: 'done', line, prefsToken: r.prefsToken });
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
        <p className="lede">It may be expired or already used. Check your inbox for a newer email from us.</p>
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
        <Link className="btn primary" href={`/newsletter/manage/#t=${encodeURIComponent(view.prefsToken)}`} onClick={() => writeCred(`t=${view.prefsToken}`)}>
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