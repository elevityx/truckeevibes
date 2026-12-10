'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import SubscribeFold from './SubscribeFold';
import { consumePreviewAutoOpen } from './nlPreview';
import { NL_FOLD_EVENT, openFold, type NlFoldDetail } from './openFold';

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function ensurePortal(): HTMLElement {
  let el = document.querySelector('[data-nl-signup-portal]');
  if (!el) {
    el = document.createElement('div');
    el.setAttribute('data-nl-signup-portal', '');
    document.body.appendChild(el);
  }
  return el as HTMLElement;
}

function returnFocus(trigger?: HTMLElement | null) {
  if (trigger instanceof HTMLElement && trigger.offsetParent !== null) {
    trigger.focus();
    return;
  }
  const headerBtn = document.querySelector<HTMLElement>('header .nl-entry button, header .nav-links .nl-entry button');
  if (headerBtn && headerBtn.offsetParent !== null) {
    headerBtn.focus();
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

/** One signup dialog; listens for `openFold()` (§16.24). */
export default function SubscribeFoldHost() {
  const [open, setOpen] = useState<NlFoldDetail | null>(null);
  const portalRef = useRef<HTMLElement | null>(null);
  if (!portalRef.current && typeof document !== 'undefined') portalRef.current = ensurePortal();
  const portal = portalRef.current;
  const [openGen, setOpenGen] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onFold = (e: Event) => {
      const detail = (e as CustomEvent<NlFoldDetail>).detail;
      triggerRef.current = detail.trigger ?? null;
      setOpenGen((n) => n + 1);
      setOpen(detail);
    };
    window.addEventListener(NL_FOLD_EVENT, onFold);
    if (consumePreviewAutoOpen()) openFold('sheet');
    return () => window.removeEventListener(NL_FOLD_EVENT, onFold);
  }, []);

  useEffect(() => {
    document.body.classList.toggle('nl-signup-open', open != null);
    if (open) document.documentElement.style.overflow = 'hidden';
    else document.documentElement.style.overflow = '';
    return () => {
      document.body.classList.remove('nl-signup-open');
      document.documentElement.style.overflow = '';
    };
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;

    const show = () => {
      try {
        if (!dialog.open) dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
    };
    show();

    const closeDialog = () => {
      returnFocus(triggerRef.current);
      setOpen(null);
    };

    const onCancel = (e: Event) => {
      e.preventDefault();
      closeDialog();
    };

    const onDialogClick = (e: MouseEvent) => {
      const rect = dialog.getBoundingClientRect();
      const inPanel =
        e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
      if (!inPanel) closeDialog();
    };

    const onScrimClick = () => closeDialog();

    const scrim = portalRef.current?.querySelector('.nl-signup-scrim');
    scrim?.addEventListener('click', onScrimClick);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeDialog();
        return;
      }
      if (e.key !== 'Tab' || !dialog) return;
      const els = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (els.length === 0) return;
      const first = els[0];
      const last = els[els.length - 1];
      const heading = dialog.querySelector<HTMLElement>('h2');
      const inside = dialog.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first || document.activeElement === heading)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKey);
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('click', onDialogClick);

    const id = requestAnimationFrame(() => {
      const h = dialog.querySelector<HTMLElement>('#nl-signup-title, h2');
      if (h) {
        h.tabIndex = -1;
        h.focus({ preventScroll: true });
      }
    });

    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener('keydown', onKey);
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('click', onDialogClick);
      scrim?.removeEventListener('click', onScrimClick);
      try {
        dialog.close();
      } catch {
        dialog.removeAttribute('open');
      }
    };
  }, [open, openGen]);

  if (!portal) return null;

  const close = () => {
    returnFocus(triggerRef.current);
    setOpen(null);
  };

  return createPortal(
    open ? (
      <>
        <div className="nl-signup-scrim" aria-hidden="true" />
        <dialog
          ref={dialogRef}
          className="nl-signup-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="nl-signup-title"
        >
          <SubscribeFold source={open.source} onClose={close} openPulse={openGen} />
        </dialog>
      </>
    ) : null,
    portal,
  );
}