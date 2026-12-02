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
import { NewsletterShell, SwitchToggle } from './parts';
import './newsletter.css';

type View =
  | { k: 'loading' }
  | { k: 'expired'; busy: boolean; err: string }
  | { k: 'freshSent' }
  | { k: 'ready'; masked: string; prefs: NlEmailPrefs; saved: boolean; busy: boolean; msg: string; err: string }
  | { k: 'gone' };

function initialView(): View {
  if (typeof window === 'undefined') return { k: 'loading' };
  const cred = readCred();
  if (!cred?.startsWith('t=')) return { k: 'expired', busy: false, err: '' };
  return { k: 'loading' };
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
          prefs: p.prefs,
          saved: false,
          busy: false,
          msg: '',
          err: '',
        });
        return;
      }
      if (!p.ok) {
        setView({ k: 'expired', busy: false, err: '' });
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
    setView({ ...view, busy: true, err: '', msg: '' });
    const p = await nlManageSetPrefs(c, view.prefs);
    if (!p.ok) {
      setView({ ...view, busy: false, err: 'Could not save. Try again.' });
      return;
    }
    setView({ ...view, busy: false, saved: true, err: '' });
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
    if (!c) {
      setView({ k: 'expired', busy: false, err: 'This link has expired. Subscribe again from the home page.' });
      return;
    }
    setView((v) => (v.k === 'expired' || v.k === 'ready' ? { ...v, busy: true, err: '' } : v));
    const r = await nlManageFreshLink(c);
    if (!r.ok) {
      setView({ k: 'expired', busy: false, err: 'Could not send a fresh link. Try again.' });
      return;
    }
    setView({ k: 'freshSent' });
  };

  const del = async () => {
    const c = cred();
    if (!c || !window.confirm('Delete your email from TruckeeVibes? This cannot be undone.')) return;
    if (view.k === 'ready') setView({ ...view, busy: true, err: '' });
    const r = await nlManageDelete(c);
    if (!r.ok) {
      if (view.k === 'ready') setView({ ...view, busy: false, err: 'Could not delete. Try again.' });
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

  if (view.k === 'freshSent') {
    return (
      <NewsletterShell>
        <h2>Check your email</h2>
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
        <h2>This link has expired.</h2>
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
        <h2>This link doesn&apos;t work</h2>
        <Link className="btn primary" href="/">
          Back to events
        </Link>
      </NewsletterShell>
    );
  }

  const setPref = (key: 'weekly' | 'monthly') =>
    setView({
      ...view,
      saved: false,
      err: '',
      prefs: { ...view.prefs, [key]: !view.prefs[key] },
    });

  return (
    <NewsletterShell>
      <p className="eyebrow">
        Your emails · {view.masked}
      </p>
      <h2>Change what I get</h2>
      <SwitchToggle label="Weekly picks" hint="Sunday evenings, 6 pm" on={view.prefs.weekly} onToggle={() => setPref('weekly')} />
      <SwitchToggle
        label="Monthly picks"
        hint="A Wednesday evening, 1–2 weeks before each month"
        on={view.prefs.monthly}
        onToggle={() => setPref('monthly')}
      />
      <button type="button" className="btn primary" disabled={view.busy} style={{ marginTop: 12 }} onClick={() => void save()}>
        Save
      </button>
      {view.saved ? (
        <p className="saved" role="status">
          ✓ Saved. Your next email follows these choices.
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
      <h3>Take a break</h3>
      <button type="button" className="btn ghost" disabled={view.busy} onClick={() => void pause()}>
        Pause for 4 weeks
      </button>
      <Link className="btn ghost" href="/newsletter/unsubscribed/" style={{ marginTop: 8 }} onClick={() => cred() && writeCred(cred()!)}>
        Unsubscribe from everything
      </Link>
      <p style={{ marginTop: 16 }}>
        <button type="button" className="linkbtn danger" disabled={view.busy} onClick={() => void del()}>
          Delete my email from TruckeeVibes
        </button>
      </p>
    </NewsletterShell>
  );
}