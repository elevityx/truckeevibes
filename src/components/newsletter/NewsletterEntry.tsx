'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { nlEnrollOpen } from '@/lib/data/newsletter';
import './newsletter.css';

const SubscribeSheet = dynamic(() => import('./SubscribeSheet'));

type EntryKind = 'menu' | 'footer' | 'banner';

interface Props {
  kind: EntryKind;
}

function Trigger({ kind, onOpen }: { kind: EntryKind; onOpen(): void }) {
  if (kind === 'menu') {
    return (
      <button type="button" className="btn ghost nl-entry" onClick={onOpen}>
        Get our picks
      </button>
    );
  }
  if (kind === 'footer') {
    return (
      <button type="button" className="linkbtn nl-entry" onClick={onOpen}>
        Get our picks by email
      </button>
    );
  }
  return (
    <div className="nl-banner">
      <p>
        <b>Get our picks by email</b> — Sunday evenings and a look at the month ahead. Free, no account.
      </p>
      <button type="button" className="btn primary" onClick={onOpen}>
        Subscribe
      </button>
    </div>
  );
}

/** Entry points hidden when enroll is closed or the RPC errors (AC-N1-46). */
export default function NewsletterEntry({ kind }: Props) {
  const [open, setOpen] = useState<boolean | null>(null);
  const [sheet, setSheet] = useState(false);

  useEffect(() => {
    let live = true;
    void nlEnrollOpen()
      .then((v) => live && setOpen(v))
      .catch(() => live && setOpen(false));
    return () => {
      live = false;
    };
  }, []);

  if (open !== true) return null;

  const source = kind === 'menu' ? 'sheet' : kind === 'footer' ? 'footer' : 'banner';

  return (
    <>
      <Trigger kind={kind} onOpen={() => setSheet(true)} />
      {sheet ? <SubscribeSheet source={source} onClose={() => setSheet(false)} /> : null}
    </>
  );
}
