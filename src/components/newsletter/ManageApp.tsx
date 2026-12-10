'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { clearCred, readCred, writeCred } from '@/lib/newsletter/cred';
import type { NlEmailPrefs } from '@/lib/data/newsletter';
import {
  nlManageDelete,
  nlManageFreshLink,
  nlManagePause,
  nlManagePeek,
  nlManageSetPrefs,
} from '@/lib/data/newsletter';
import { nlOpAllowed, type NlCredKind } from '@/lib/newsletter/ops';
import FrequencyChoice, { frequencyToPrefs, prefsToFrequency, type NlFrequency } from './FrequencyChoice';
import { NewsletterShell, PrivacyFine } from './parts';
import './newsletter.css';

type View =
  | { k: 'loading' }
  | { k: 'network' }
  | { k: 'expired'; unsub: boolean; busy: boolean; err: string }
  | { k: 'freshSent' }
  | {
      k: 'ready';
      masked: string;
      prefs: NlEmailPrefs;
      status: string;
      pausedUntil: string | null;
      frequency: NlFrequency;
      saved: boolean;
      busy: boolean;
      msg: string;
      err: string;
      deleteOpen: boolean;
    }
  | { k: 'gone' };

function initialView(): View {
  if (typeof window === 'undefined') return { k: 'loading' };
  const cred = readCred();
  if (!cred?.startsWith('t=')) return { k: 'gone' };
  return { k: 'loading' };
}

function statusWord(status: string, pausedUntil: string | null): string {
  if (pausedUntil) return `Paused until ${pausedUntil}`;
  return status === 'active' ? 'Active' : status;
}

export default function ManageApp() {
  const router = useRouter();
  const [view, setView] = useState<View>(initialView);

  useEffect(() => {
    if (view.k !== 'loading') return;
    let live = true;
    const cred = readCred();
    if (!cred?.startsWith('t=')) return;
    void nlManagePeek(cred).then((p) => {
      if (!live) return;
      if (p.ok && p.kind === 'prefs') {
        setView({
          k: 'ready',
          masked: p.masked,
          status: p.status,
          prefs: p.prefs,
          pausedUntil: p.pausedUntil,
          frequency: prefsToFrequency(p.prefs),
          saved: false,
          busy: false,
          msg: '',
          err: '',
          deleteOpen: false,
        });
        return;
      }
      if (!p.ok) {
        setView(p.code === 'network' ? { k: 'network' } : { k: 'expired', unsub: false, busy: false, err: '' });
        return;
      }
      if (p.kind === 'unsub') {
        setView({ k: 'expired', unsub: true, busy: false, err: '' });
        return;
      }
      setView({ k: 'gone' });
    });
    return () => {
      live = false;
    };
  }, [view.k]);

  const cred = () => readCred();

  const save = async () => {
    if (view.k !== 'ready') return;
    const c = cred();
    if (!c) return;
    const prefs = frequencyToPrefs(view.frequency);
    if (!prefs.weekly && !prefs.monthly) return;
    setView({ ...view, busy: true, err: '', msg: '' });
    const p = await nlManageSetPrefs(c, prefs);
    if (!p.ok) {
      setView({ ...view, busy: false, err: 'Could not save. Try again.' });
      return;
    }
    setView({ ...view, busy: false, saved: true, prefs, err: '' });
  };

  const pause = async () => {
    const c = cred();
    if (!c || view.k !== 'ready') return;
    setView({ ...view, busy: true, err: '', msg: '' });
    const p = await nlManagePause(c, 4);
    if (!p.ok) {
      setView({ ...view, busy: false, err: 'Could not pause. Try again.' });
      return;
    }
    setView({ ...view, busy: false, msg: 'Paused for 4 weeks.', err: '' });
  };

  const fresh = async () => {
    const c = cred();
    if (!c?.startsWith('t=') || view.k !== 'expired') return;
    const kind: NlCredKind = view.unsub ? 'unsub' : 'prefs';
    if (!nlOpAllowed('fresh_link', kind)) return;
    setView({ ...view, busy: true, err: '' });
    const r = await nlManageFreshLink(c);
    if (!r.ok) {
      setView({
        ...view,
        busy: false,
        err: r.code === 'network' ? "Can't reach the server. Try again." : 'Could not send a fresh link. Try again.',
      });
      return;
    }
    setView({ k: 'freshSent' });
  };

  const confirmDelete = async () => {
    const c = cred();
    if (!c || view.k !== 'ready') return;
    setView({ ...view, busy: true, err: '' });
    const r = await nlManageDelete(c);
    if (!r.ok) {
      setView({ ...view, busy: false, err: 'Could not delete. Try again.', deleteOpen: false });
      return;
    }
    clearCred();
    router.push('/');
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

  if (view.k === 'network') {
    return (
      <NewsletterShell>
        <h1>Can&apos;t reach the server</h1>
        <p className="lede" role="alert">
          Can&apos;t reach the server. Try again.
        </p>
        <button type="button" className="btn primary" onClick={() => setView({ k: 'loading' })}>
          Try again
        </button>
      </NewsletterShell>
    );
  }

  if (view.k === 'freshSent') {
    return (
      <NewsletterShell>
        <h1>Check your email</h1>
        <p className="lede">We sent a new settings link to your inbox.</p>
        <Link className="btn primary" href="/">
          Back to events
        </Link>
      </NewsletterShell>
    );
  }

  if (view.k === 'expired') {
    return (
      <NewsletterShell>
        <h1>{view.unsub ? 'Get a link to change what you get' : 'This link has expired.'}</h1>
        {view.unsub ? <p className="lede">This link can only unsubscribe. We can email you a fresh link to change what you get.</p> : null}
        <button type="button" className="btn primary" disabled={view.busy} onClick={() => void fresh()}>
          {view.busy ? 'Sending…' : 'Email me a fresh link'}
        </button>
        {view.err ? (
          <p className="lede danger" role="alert">
            {view.err}
          </p>
        ) : null}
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
      <p className="eyebrow">Your Truckee Vibes emails</p>
      <h1>Change what I get</h1>
      <p className="meta">
        {view.masked} · <span className="nl-status">{statusWord(view.status, view.pausedUntil)}</span>
      </p>
      <div className="nl-account-card">
        <h2>Keep the good plans coming.</h2>
        <FrequencyChoice
          value={view.frequency}
          onChange={(frequency) => setView({ ...view, frequency, saved: false, err: '' })}
          disabled={view.busy}
        />
        <button type="button" className="btn primary full" disabled={view.busy} onClick={() => void save()}>
          Save choices
        </button>
        {view.saved ? (
          <p className="saved" role="status">
            ✓ Choices saved. Your next email follows them.
          </p>
        ) : null}
        {view.msg ? (
          <p className="lede" role="status">
            {view.msg}
          </p>
        ) : null}
        {view.err ? (
          <p className="lede danger" role="alert">
            {view.err}
          </p>
        ) : null}
      </div>

      <section className="nl-manage-section">
        <h2>Taking a little break?</h2>
        <p className="lede">Your picks resume automatically after 4 weeks.</p>
        <button type="button" className="btn ghost" disabled={view.busy} onClick={() => void pause()}>
          Pause for 4 weeks
        </button>
      </section>

      <section className="nl-manage-section">
        <h2>Done with the emails?</h2>
        <p className="lede">Stop both weekly and monthly picks.</p>
        <Link className="btn ghost" href="/newsletter/unsubscribed/" onClick={() => cred() && writeCred(cred()!)}>
          Unsubscribe from everything
        </Link>
      </section>

      <hr className="nl-delete-rule" />
      <p className="eyebrow">Remove my details</p>
      <h2>Delete my email from Truckee Vibes</h2>
      <p className="lede">Stop all emails and remove your address and preferences. You can sign up again later.</p>
      {!view.deleteOpen ? (
        <button
          type="button"
          className="btn ghost danger-text"
          disabled={view.busy}
          onClick={() => setView({ ...view, deleteOpen: true })}
        >
          Delete my email
        </button>
      ) : (
        <div className="nl-delete-box">
          <p className="danger">
            <strong>Delete {view.masked}?</strong>
          </p>
          <p className="lede">This can&apos;t be undone. If you just want fewer emails, change your frequency instead.</p>
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              setView({ ...view, deleteOpen: false });
              document.querySelector<HTMLButtonElement>('.danger-text')?.focus();
            }}
          >
            Keep my email
          </button>
          <button type="button" className="btn danger-outline" disabled={view.busy} onClick={() => void confirmDelete()}>
            Yes, delete
          </button>
        </div>
      )}
      <PrivacyFine />
    </NewsletterShell>
  );
}