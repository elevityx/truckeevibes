'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { nlEnrollOpen } from '@/lib/data/newsletter';
import { isNlPreviewQuery } from './nlPreview';
import { openFold } from './openFold';
import './newsletter.css';

type EntryKind = 'menu' | 'footer' | 'banner';

interface Props {
  kind: EntryKind;
}

function MailTileIcon() {
  return (
    <span className="nl-invite-mark" aria-hidden="true">
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <path d="m2 7 10 7 10-7" />
      </svg>
    </span>
  );
}

function Trigger({ kind, onOpen }: { kind: EntryKind; onOpen(el: HTMLButtonElement): void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const click = () => {
    if (ref.current) onOpen(ref.current);
  };
  if (kind === 'menu') {
    return (
      <button ref={ref} type="button" className="btn ghost nl-entry" onClick={click}>
        Get our picks
      </button>
    );
  }
  if (kind === 'footer') {
    return (
      <button ref={ref} type="button" className="linkbtn nl-entry" onClick={click}>
        Get our picks by email
      </button>
    );
  }
  return null;
}

/** Entry points hidden when enroll is closed or the RPC errors (AC-N1-46); §16.23 `?nl=preview` reveals. */
function subscribeNlPreview() {
  return () => {};
}

export default function NewsletterEntry({ kind }: Props) {
  const preview = useSyncExternalStore(subscribeNlPreview, isNlPreviewQuery, () => false);
  const [enrollOpen, setEnrollOpen] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    void nlEnrollOpen()
      .then((v) => live && setEnrollOpen(v))
      .catch(() => live && setEnrollOpen(false));
    return () => {
      live = false;
    };
  }, []);

  if (!preview && enrollOpen !== true) return null;

  const source = kind === 'menu' ? 'sheet' : kind === 'footer' ? 'footer' : 'banner';

  const handleOpen = (trigger: HTMLButtonElement) => {
    const menu = trigger.closest('details');
    if (menu instanceof HTMLDetailsElement) menu.open = false;
    openFold(source, trigger);
  };

  if (kind === 'banner') {
    return <BannerInvite onOpen={handleOpen} />;
  }

  return <Trigger kind={kind} onOpen={handleOpen} />;
}

function BannerInvite({ onOpen }: { onOpen(el: HTMLButtonElement): void }) {
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <div className="nl-invitation nl-banner">
      <MailTileIcon />
      <p className="nl-banner-mobile">Our local picks, every Sunday.</p>
      <div className="nl-invite-copy nl-banner-desktop">
        <h2>A few good plans, in your inbox.</h2>
        <p>Our local picks, weekly or monthly. Free. No account.</p>
      </div>
      <button
        ref={ref}
        type="button"
        className="btn primary"
        onClick={() => ref.current && onOpen(ref.current)}
      >
        <span className="nl-banner-mobile">Sign-up for newsletter</span>
        <span className="nl-banner-desktop">Get our picks →</span>
      </button>
    </div>
  );
}