'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { readCred, writeCred } from '@/lib/newsletter/cred';
import { nlManageFreshLink, nlManagePeek, nlManageUndo, nlManageUnsubscribe } from '@/lib/data/newsletter';
import { nlOpAllowed } from '@/lib/newsletter/ops';
import { NewsletterShell, WaveGlyph } from './parts';
import './newsletter.css';

type View =
  | { k: 'loading' }
  | { k: 'bad'; msg: string }
  | { k: 'ask'; masked: string; kind: 'prefs' | 'unsub'; busy: boolean; err: string }
  /** undoCred: an undo token (Undo shows); freshCred: an unsub token (offers "Email me a link to change what I get"). */
  | { k: 'done'; masked: string; undoCred: string | null; freshCred: string | null; busy: boolean; err: string }
  | { k: 'sent' }
  | { k: 'restored' };

/** No credential, or one this page cannot use (§4.3): explain, send nothing. */
const NO_CRED_MSG = 'To stop our emails, use the Unsubscribe link at the bottom of any email from us.';

function initialView(): View {
  if (typeof window === 'undefined') return { k: 'loading' };
  const cred = readCred();
  if (!cred?.startsWith('t=')) return { k: 'bad', msg: NO_CRED_MSG };
  return { k: 'loading' };
}

export default function UnsubApp() {
  const [view, setView] = useState<View>(initialView);

  useEffect(() => {
    if (view.k !== 'loading') return;
    let live = true;
    const cred = readCred();
    if (!cred?.startsWith('t=')) return;
    void nlManagePeek(cred).then((p) => {
      if (!live) return;
      if (!p.ok) {
        setView({
          k: 'bad',
          msg: p.code === 'network' ? "Can't reach the server. Try again." : 'This link does not work. ' + NO_CRED_MSG,
        });
        return;
      }
      if (p.kind === 'undo') {
        setView({ k: 'done', masked: '', undoCred: cred, freshCred: null, busy: false, err: '' });
        return;
      }
      if (p.kind === 'unsub' && p.status === 'unsubscribed') {
        // Already unsubscribed: an unsub token cannot undo (§4.3), but it can ask for a link to change what they get.
        setView({ k: 'done', masked: p.masked, undoCred: null, freshCred: cred, busy: false, err: '' });
        return;
      }
      if (p.kind === 'unsub' || p.kind === 'prefs') {
        setView({ k: 'ask', masked: p.masked, kind: p.kind, busy: false, err: '' });
        return;
      }
      setView({ k: 'bad', msg: NO_CRED_MSG });
    });
    return () => {
      live = false;
    };
  }, [view.k]);

  const unsub = async () => {
    const cred = readCred();
    if (!cred || view.k !== 'ask' || !nlOpAllowed('unsubscribe', view.kind)) return;
    setView({ ...view, busy: true, err: '' });
    const r = await nlManageUnsubscribe(cred);
    if (!r.ok) {
      setView({ ...view, busy: false, err: 'Could not unsubscribe. Try again.' });
      return;
    }
    const undoCred = r.undoToken ? `t=${r.undoToken}` : null;
    if (undoCred) writeCred(undoCred);
    setView({ k: 'done', masked: view.masked, undoCred, freshCred: view.kind === 'unsub' ? cred : null, busy: false, err: '' });
  };

  const undo = async () => {
    if (view.k !== 'done' || !view.undoCred || !nlOpAllowed('undo', 'undo')) return;
    setView({ ...view, busy: true, err: '' });
    const r = await nlManageUndo(view.undoCred);
    if (!r.ok) {
      setView({ ...view, busy: false, err: 'Could not undo. Try again.' });
      return;
    }
    writeCred(`t=${r.prefsToken}`);
    setView({ k: 'restored' });
  };

  const fresh = async () => {
    // Only an unsub credential reaches this button; prefs holders get "Change what I get instead".
    const cred = view.k === 'ask' && view.kind === 'unsub' ? readCred() : view.k === 'done' ? view.freshCred : null;
    if (!cred || (view.k !== 'ask' && view.k !== 'done') || !nlOpAllowed('fresh_link', 'unsub')) return;
    setView({ ...view, busy: true, err: '' });
    const r = await nlManageFreshLink(cred);
    if (!r.ok) {
      setView({ ...view, busy: false, err: 'Could not send a link. Try again.' });
      return;
    }
    setView({ k: 'sent' });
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

  if (view.k === 'sent') {
    return (
      <NewsletterShell>
        <h2>Check your email</h2>
        <p className="lede">Check your email for a link to change what you get.</p>
        <Link className="btn primary" href="/">
          Back to events
        </Link>
      </NewsletterShell>
    );
  }

  if (view.k === 'bad') {
    return (
      <NewsletterShell>
        <h2>{view.msg.startsWith("Can't") ? "Can't reach the server" : "This link doesn't work"}</h2>
        <p className="lede">{view.msg}</p>
        <Link className="btn primary" href="/">
          Back to events
        </Link>
      </NewsletterShell>
    );
  }

  if (view.k === 'restored') {
    return (
      <NewsletterShell>
        <h2 className="center">You&apos;re back in</h2>
        <p className="center lede">Your picks subscription is active again.</p>
        <Link className="btn primary" href="/newsletter/manage/">
          Change what I get
        </Link>
        <Link className="btn ghost" href="/" style={{ marginTop: 8 }}>
          Back to events
        </Link>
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
        {view.undoCred ? (
          <button type="button" className="btn primary" disabled={view.busy} onClick={() => void undo()}>
            Undo, keep my picks
          </button>
        ) : null}
        {view.freshCred ? (
          <button type="button" className="btn ghost" style={{ marginTop: 8 }} disabled={view.busy} onClick={() => void fresh()}>
            Email me a link to change what I get
          </button>
        ) : null}
        <Link className="btn ghost" href="/" style={{ marginTop: 8 }}>
          Back to events
        </Link>
        {view.undoCred ? (
          <p className="center lede" style={{ marginTop: 10 }}>
            Undo works for 30 days.
          </p>
        ) : null}
        {view.err ? (
          <p className="lede danger" role="alert">
            {view.err}
          </p>
        ) : null}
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
      {view.kind === 'prefs' ? (
        <Link className="btn ghost" href="/newsletter/manage/" style={{ marginTop: 8 }}>
          Change what I get instead
        </Link>
      ) : (
        <button type="button" className="btn ghost" style={{ marginTop: 8 }} disabled={view.busy} onClick={() => void fresh()}>
          Email me a link to change what I get
        </button>
      )}
      {view.err ? (
        <p className="lede danger" role="alert">
          {view.err}
        </p>
      ) : null}
      <p className="lede" style={{ marginTop: 10 }}>
        Using Gmail&apos;s or Apple Mail&apos;s Unsubscribe button skips this page and stops emails at once.
      </p>
    </NewsletterShell>
  );
}