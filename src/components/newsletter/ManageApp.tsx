'use client';

import Link from 'next/link';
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
  | { k: 'expired' }
  | { k: 'ready'; masked: string; prefs: NlEmailPrefs; saved: boolean; busy: boolean; msg: string }
  | { k: 'gone' };

export default function ManageApp() {
  const [view, setView] = useState<View>({ k: 'loading' });

  useEffect(() => {
    let live = true;
    const cred = readCred();
    if (!cred?.startsWith('t=')) {
      setView({ k: 'expired' });
      return;
    }
    void nlManagePeek(cred).then((p) => {
      if (!live) return;
      if (!p.ok) {
        setView(p.code === 'expired' ? { k: 'expired' } : { k: 'gone' });
        return;
      }
      if (p.kind !== 'prefs') return setView({ k: 'gone' });
      setView({
        k: 'ready',
        masked: p.masked,
        prefs: p.prefs,
        saved: false,
        busy: false,
        msg: '',
      });
    });
    return () => {
      live = false;
    };
  }, []);

  const cred = () => readCred();

  const save = async () => {
    if (view.k !== 'ready') return;
    const c = cred();
    if (!c) return;
    setView({ ...view, busy: true, msg: '' });
    const p = await nlManageSetPrefs(c, view.prefs);
    if (!p.ok) {
      setView({ ...view, busy: false, msg: 'Could not save. Try again.' });
      return;
    }
    setView({ ...view, busy: false, saved: true, msg: '' });
  };

  const pause = async () => {
    const c = cred();
    if (!c || view.k !== 'ready') return;
    setView({ ...view, busy: true });
    await nlManagePause(c, 4);
    setView({ ...view, busy: false, msg: 'Paused for 4 weeks.' });
  };

  const fresh = async () => {
    const c = cred();
    if (!c) return;
    setView({ k: 'loading' });
    const r = await nlManageFreshLink(c);
    setView(r.ok ? { k: 'ready', masked: '', prefs: { weekly: true, monthly: true }, saved: false, busy: false, msg: 'Check your email for a fresh link.' } : { k: 'expired' });
  };

  const del = async () => {
    const c = cred();
    if (!c || !window.confirm('Delete your email from TruckeeVibes? This cannot be undone.')) return;
    const r = await nlManageDelete(c);
    if (r.ok) clearCred();
    window.location.href = '/';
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

  if (view.k === 'expired') {
    return (
      <NewsletterShell>
        <h2>This link has expired.</h2>
        <button type="button" className="btn primary" onClick={() => void fresh()}>
          Email me a fresh link
        </button>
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
      <h3>Take a break</h3>
      <button type="button" className="btn ghost" disabled={view.busy} onClick={() => void pause()}>
        Pause for 4 weeks
      </button>
      <Link className="btn ghost" href="/newsletter/unsubscribed/" style={{ marginTop: 8 }} onClick={() => cred() && writeCred(cred()!)}>
        Unsubscribe from everything
      </Link>
      <p style={{ marginTop: 16 }}>
        <button type="button" className="linkbtn danger" onClick={() => void del()}>
          Delete my email from TruckeeVibes
        </button>
      </p>
    </NewsletterShell>
  );
}