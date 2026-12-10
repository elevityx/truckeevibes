'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import SubscribeFold from './SubscribeFold';
import { consumePreviewAutoOpen } from './nlPreview';
import { NL_FOLD_EVENT, openFold, type NlFoldDetail } from './openFold';

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),iframe,[tabindex]:not([tabindex="-1"])';

function ensurePortal(): HTMLElement {
  let el = document.querySelector('[data-nl-signup-portal]');
  if (!el) {
    el = document.createElement('div');
    el.setAttribute('data-nl-signup-portal', '');
    document.body.appendChild(el);
  }
  return el as HTMLElement;
}

function focusablesIn(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
    if (el.tabIndex < 0) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    return true;
  });
}

function returnFocus(trigger?: HTMLElement | null) {
  const menu = trigger?.closest('details.menu');
  if (menu instanceof HTMLDetailsElement) {
    const summary = menu.querySelector<HTMLElement>('summary');
    if (summary) {
      summary.focus();
      return;
    }
  }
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
  const portal = useSyncExternalStore(
    () => () => {},
    () => (typeof document === 'undefined' ? null : ensurePortal()),
    () => null,
  );
  const [openGen, setOpenGen] = useState(0);
  const [labelId, setLabelId] = useState('nl-signup-title');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const detachTrapRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const onFold = (e: Event) => {
      const detail = (e as CustomEvent<NlFoldDetail>).detail;
      triggerRef.current = detail.trigger ?? null;
      setOpenGen((n) => n + 1);
      setOpen(detail);
      setLabelId('nl-signup-title');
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

    let backdropPointerDownOnDialog = false;

    const detachTrap = () => {
      dialog.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocusIn);
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('click', onDialogClick);
      dialog.removeEventListener('pointerdown', onPointerDown);
    };

    const closeDialog = () => {
      const trigger = triggerRef.current;
      detachTrap();
      detachTrapRef.current = null;
      try {
        if (dialog.open) dialog.close();
      } catch {
        dialog.removeAttribute('open');
      }
      setOpen(null);
      returnFocus(trigger);
    };

    const onCancel = (e: Event) => {
      e.preventDefault();
      closeDialog();
    };

    const onPointerDown = (e: PointerEvent) => {
      backdropPointerDownOnDialog = e.target === dialog;
    };

    const onDialogClick = (e: MouseEvent) => {
      if (e.target === dialog && backdropPointerDownOnDialog) closeDialog();
      backdropPointerDownOnDialog = false;
    };

    const onKey = (e: KeyboardEvent) => {
      if (!dialog.open || e.key !== 'Tab') return;
      const els = focusablesIn(dialog);
      if (els.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      const idx = active ? els.indexOf(active) : -1;
      e.preventDefault();
      if (e.shiftKey) {
        const next = idx <= 0 ? els[els.length - 1] : els[idx - 1];
        next.focus();
      } else {
        const next = idx < 0 || idx >= els.length - 1 ? els[0] : els[idx + 1];
        next.focus();
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      if (!dialog.open) return;
      const t = e.target;
      if (t instanceof Node && !dialog.contains(t)) {
        const els = focusablesIn(dialog);
        els[0]?.focus({ preventScroll: true });
      }
    };

    detachTrapRef.current = detachTrap;
    dialog.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocusIn);
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('click', onDialogClick);
    dialog.addEventListener('pointerdown', onPointerDown);

    const id = requestAnimationFrame(() => {
      const h = dialog.querySelector<HTMLElement>('#nl-signup-title, h2');
      if (h) {
        h.tabIndex = -1;
        h.focus({ preventScroll: true });
      }
    });

    return () => {
      cancelAnimationFrame(id);
      detachTrap();
      detachTrapRef.current = null;
      try {
        dialog.close();
      } catch {
        dialog.removeAttribute('open');
      }
    };
  }, [open, openGen]);

  if (!portal) return null;

  const close = () => {
    const trigger = triggerRef.current;
    const dialog = dialogRef.current;
    detachTrapRef.current?.();
    detachTrapRef.current = null;
    try {
      if (dialog?.open) dialog.close();
      else dialog?.removeAttribute('open');
    } catch {
      dialog?.removeAttribute('open');
    }
    setOpen(null);
    returnFocus(trigger);
  };

  return createPortal(
    open ? (
      <dialog
        ref={dialogRef}
        className="nl-signup-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
      >
        <SubscribeFold source={open.source} onClose={close} onLabelId={setLabelId} />
      </dialog>
    ) : null,
    portal,
  );
}