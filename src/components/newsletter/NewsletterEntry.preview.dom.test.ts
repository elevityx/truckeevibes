// @vitest-environment happy-dom
// AC-UB3-01: preview auto-opens the signup popup once on load (§16.24)
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const enrollOpen = vi.fn().mockResolvedValue(false);
vi.mock('@/lib/data/newsletter', () => ({
  nlEnrollOpen: () => enrollOpen(),
  nlSubscribe: vi.fn().mockResolvedValue({ kind: 'sent' }),
}));
vi.mock('@/components/ui/Turnstile', () => ({
  default: () => createElement('div', { 'data-turnstile-stub': true }),
}));

import NewsletterEntry from './NewsletterEntry';
import SubscribeFoldHost from './SubscribeFoldHost';
import { NL_FOLD_EVENT } from './openFold';
import { resetNlPreviewSession } from './nlPreview';
import './newsletter.css';

const PREVIEW_NOTE = "Preview: sign-up isn't open yet. Only test addresses get an email.";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.open = false;
  };
}

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  resetNlPreviewSession();
  enrollOpen.mockReset();
  enrollOpen.mockResolvedValue(false);
  window.history.replaceState(null, '', '/?nl=preview');
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  host?.remove();
  document.querySelector('[data-nl-signup-portal]')?.remove();
  resetNlPreviewSession();
  window.history.replaceState(null, '', '/');
});

describe('AC-UB3-01 preview opens popup on load', () => {
  it('mounts the signup dialog once when enroll is closed', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        createElement(
          'div',
          null,
          createElement(NewsletterEntry, { kind: 'header' }),
          createElement(NewsletterEntry, { kind: 'footer' }),
          createElement(SubscribeFoldHost),
        ),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    const dialogs = document.body.querySelectorAll('[role=dialog][aria-modal=true]');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]?.textContent).toContain(PREVIEW_NOTE);
  });

  it('mounts the signup dialog once when enroll is open (no preview note)', async () => {
    enrollOpen.mockResolvedValue(true);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        createElement(
          'div',
          null,
          createElement(NewsletterEntry, { kind: 'header' }),
          createElement(SubscribeFoldHost),
        ),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.body.querySelector('[role=dialog]')).not.toBeNull();
    expect(document.body.textContent).not.toContain(PREVIEW_NOTE);
  });

  it('preview auto-open dispatches at most one fold event across host remounts', async () => {
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    const foldDispatches = () =>
      dispatch.mock.calls.filter((args) => args[0] instanceof Event && args[0].type === NL_FOLD_EVENT).length;

    await act(async () => {
      root!.render(createElement(SubscribeFoldHost));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(foldDispatches()).toBe(1);

    await act(async () => {
      root!.unmount();
    });
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(SubscribeFoldHost));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(foldDispatches()).toBe(1);

    dispatch.mockRestore();
  });
});