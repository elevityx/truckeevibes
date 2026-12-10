'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import SubscribeFold from './SubscribeFold';
import { NL_FOLD_EVENT, type NlFoldDetail } from './openFold';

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

/** One fold instance; listens for `openFold()` (§16.21 rule 2). */
export default function SubscribeFoldHost() {
  const [open, setOpen] = useState<NlFoldDetail | null>(null);
  const [target, setTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const onFold = (e: Event) => {
      setTarget(portalTarget());
      setOpen((e as CustomEvent<NlFoldDetail>).detail);
    };
    window.addEventListener(NL_FOLD_EVENT, onFold);
    return () => window.removeEventListener(NL_FOLD_EVENT, onFold);
  }, []);

  if (!open || !target) return null;

  const close = () => {
    open.trigger?.focus();
    setOpen(null);
  };

  return createPortal(<SubscribeFold source={open.source} onClose={close} />, target);
}