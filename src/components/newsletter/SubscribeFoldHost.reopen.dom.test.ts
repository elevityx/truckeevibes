// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/data/newsletter', () => ({
  nlSubscribe: vi.fn().mockResolvedValue({ kind: 'sent' }),
  nlEnrollOpen: vi.fn().mockResolvedValue(true),
}));
vi.mock('@/components/ui/Turnstile', () => ({
  default: () => createElement('div', { 'data-turnstile-stub': true }),
}));

import SubscribeFoldHost from './SubscribeFoldHost';
import { openFold } from './openFold';
import './newsletter.css';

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

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  host?.remove();
  document.querySelector('[data-nl-signup-portal]')?.remove();
});

describe('SubscribeFoldHost reopen', () => {
  it('opening again while open keeps the typed email', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(SubscribeFoldHost));
    });
    await act(async () => {
      openFold('footer');
    });
    const email = document.querySelector<HTMLInputElement>('#nl-email')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(email, 'keep@example.test');
      email.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      openFold('banner');
    });
    expect(document.querySelector<HTMLInputElement>('#nl-email')!.value).toBe('keep@example.test');
  });
});