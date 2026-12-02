'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { clearCred, readCred, writeCred } from '@/lib/newsletter/cred';
import { nlManageFreshLink, nlManagePeek, nlManageUndo, nlManageUnsubscribe } from '@/lib/data/newsletter';
import { NewsletterShell, WaveGlyph } from './parts';
import './newsletter.css';

type View =
  | { k: 'loading' }
  | { k: 'ask'; masked: string; hasPrefs: boolean; busy: boolean }
  | { k: 'done'; masked: string; undoCred: string | null };

export default function UnsubApp() {
  const [view, setView] = useState<View>({ k: 'loading' });

  useEffect(() => {
    let live = true;
    const cred = readCred();
    if (!cred?.startsWith('t=')) {
      setView({ k: 'ask', masked: '', hasPrefs: false, busy: false });
      return;
    }
    void nlManagePeek(cred).then((p) => {
      if (!live) return;
      if (!p.ok) {
        setView({ k: 'ask', masked: '', hasPrefs: false, busy: false });
        return;
      }
      const masked = p.kind === 'unsub' || p.kind === 'prefs' ? p.masked : '';
      const hasPrefs = p.kind === 'prefs';
      if (p.kind === 'unsub' && p.status === 'unsubscribed') {
        setView({ k: 'done', masked, undoCred: cred });
        return;
      }
      setView({ k: 'ask', masked, hasPrefs, busy: false });
    });
    return () => {
      live = false;
    };
  }, []);

  const unsub = async () => {
    const cred = readCred();
    if (!cred || view.k !== 'ask') return;
    setView({ ...view, busy: true });
    const r = await nlManageUnsubscribe(cred);
    if (!r.ok) {
      setView({ ...view, busy: false });
      return;
    }
    const undoCred = r.undoToken ? `t=${r.undoToken}` : cred;
    if (r.undoToken) writeCred(undoCred);
    setView({ k: 'done', masked: view.masked, undoCred: r.undoToken ? undoCred : cred });
  };

  const undo = async () => {
    if (view.k !== 'done' || !view.undoCred) return;
    const r = await nlManageUndo(view.undoCred);
    if (r.ok) {
      clearCred();
      window.location.href = '/';
    }
  };

  const fresh = async () => {
    const cred = readCred();
    if (!cred) return;
    await nlManageFreshLink(cred);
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

  if (view.k === 'done') {
    return (
      <NewsletterShell>
        <div className="center">
          <WaveGlyph />
        </div>
        <h2 className="center">You&apos;re unsubscribed</h2>
        <p className="center lede">
          We won&apos;t email {view.masked || 'you'} again. The events are still here any time at truckeevibes.com.
        </p>
        <button type="button" className="btn primary" onClick={() => void undo()}>
          Undo, keep my picks
        </button>
        <Link className="btn ghost" href="/" style={{ marginTop: 8 }}>
          Back to events
        </Link>
        <p className="center lede" style={{ marginTop: 10 }}>
          Undo works for 30 days.
        </p>
      </NewsletterShell>
    );
  }

  return (
    <NewsletterShell>
      {view.masked ? <p className="eyebrow">{view.masked}</p> : null}
      <h2>Stop all TruckeeVibes emails?</h2>
      <p className="lede">You&apos;ll stop getting weekly and monthly picks.</p>
      <button type="button" className="btn primary" disabled={view.busy} onClick={() => void unsub()}>
        Unsubscribe
      </button>
      {view.hasPrefs ? (
        <Link className="btn ghost" href="/newsletter/manage/" style={{ marginTop: 8 }}>
          Change what I get instead
        </Link>
      ) : (
        <button type="button" className="btn ghost" style={{ marginTop: 8 }} onClick={() => void fresh()}>
          Email me a link to change what I get
        </button>
      )}
      <p className="lede" style={{ marginTop: 10 }}>
        Using Gmail&apos;s or Apple Mail&apos;s Unsubscribe button skips this page and stops emails at once.
      </p>
    </NewsletterShell>
  );
}