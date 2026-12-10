// @vitest-environment happy-dom
// AC-UB3-01: preview auto-opens the fold once on load
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const enrollOpen = vi.fn().mockResolvedValue(false);
vi.mock('@/lib/data/newsletter', () => ({
  nlEnrollOpen: () => enrollOpen(),
  nlSubscribe: vi.fn().mockResolvedValue({ kind: 'sent' }),
  nlLatestPicks: vi.fn().mockResolvedValue(null),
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

let root: Root | null = null;
let host: HTMLElement;
let slot: HTMLElement;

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
  slot?.remove();
  resetNlPreviewSession();
  window.history.replaceState(null, '', '/');
});

describe('AC-UB3-01 preview opens fold on load', () => {
  it('mounts the signup card once when enroll is closed', async () => {
    slot = document.createElement('div');
    slot.setAttribute('data-nl-fold-slot', '');
    document.body.appendChild(slot);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        createElement(
          'div',
          null,
          createElement(NewsletterEntry, { kind: 'menu' }),
          createElement(NewsletterEntry, { kind: 'footer' }),
          createElement(SubscribeFoldHost),
        ),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(slot.querySelector('.nl-fold')).not.toBeNull();
    expect(slot.querySelectorAll('.nl-fold')).toHaveLength(1);
  });

  it('mounts the signup card once when enroll is open (no preview note)', async () => {
    enrollOpen.mockResolvedValue(true);
    slot = document.createElement('div');
    slot.setAttribute('data-nl-fold-slot', '');
    document.body.appendChild(slot);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        createElement(
          'div',
          null,
          createElement(NewsletterEntry, { kind: 'menu' }),
          createElement(SubscribeFoldHost),
        ),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(slot.querySelector('.nl-fold')).not.toBeNull();
    expect(slot.textContent).not.toContain(PREVIEW_NOTE);
  });

  it('preview auto-open dispatches at most one fold event across host remounts', async () => {
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    slot = document.createElement('div');
    slot.setAttribute('data-nl-fold-slot', '');
    document.body.appendChild(slot);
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