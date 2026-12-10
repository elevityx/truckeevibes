'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import SubscribeFold from './SubscribeFold';
import { consumePreviewAutoOpen } from './nlPreview';
import { NL_FOLD_EVENT, openFold, type NlFoldDetail } from './openFold';

function portalTarget(): HTMLElement | null {
  const slot = document.querySelector('[data-nl-fold-slot]');
  if (slot instanceof HTMLElement) return slot;
  const main = document.querySelector('main');
  if (!main) return null;
  let root = main.querySelector('[data-nl-fold-root]');
  if (!root) {
    root = document.createElement('div');
    root.setAttribute('data-nl-fold-root', '');
    main.insertBefore(root, main.firstChild);
  }
  return root instanceof HTMLElement ? root : null;
}

function returnFocus(trigger?: HTMLElement | null) {
  if (trigger instanceof HTMLElement && trigger.offsetParent !== null) {
    trigger.focus();
    return;
  }
  const summary = document.querySelector<HTMLElement>('.menu summary');
  if (summary && summary.offsetParent !== null) {
    summary.focus();
    return;
  }
  const main = document.querySelector<HTMLElement>('main');
  if (main) {
    if (!main.hasAttribute('tabindex')) main.tabIndex = -1;
    main.focus();
  }
}

/** One fold instance; listens for `openFold()` (§16.21 rule 2). */
export default function SubscribeFoldHost() {
  const [open, setOpen] = useState<NlFoldDetail | null>(null);
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [openGen, setOpenGen] = useState(0);

  useEffect(() => {
    const onFold = (e: Event) => {
      setTarget(portalTarget());
      setOpenGen((n) => n + 1);
      setOpen((e as CustomEvent<NlFoldDetail>).detail);
    };
    window.addEventListener(NL_FOLD_EVENT, onFold);
    if (consumePreviewAutoOpen()) openFold('sheet');
    return () => window.removeEventListener(NL_FOLD_EVENT, onFold);
  }, []);

  useEffect(() => {
    document.body.classList.toggle('nl-fold-open', open != null);
    return () => document.body.classList.remove('nl-fold-open');
  }, [open]);

  if (!open || !target) return null;

  const close = () => {
    returnFocus(open.trigger);
    setOpen(null);
  };

  return createPortal(<SubscribeFold source={open.source} onClose={close} openPulse={openGen} />, target);
}