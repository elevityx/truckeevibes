// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/data/newsletter', () => ({
  nlSubscribe: vi.fn().mockResolvedValue({ kind: 'sent' }),
  nlLatestPicks: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/components/ui/Turnstile', () => ({
  default: () => createElement('div', { 'data-turnstile-stub': true }),
}));

import SubscribeFoldHost from './SubscribeFoldHost';
import { openFold } from './openFold';
import './newsletter.css';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
let slot: HTMLElement;

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  host?.remove();
  slot?.remove();
});

describe('SubscribeFoldHost reopen', () => {
  it('opening again while open keeps the typed email', async () => {
    slot = document.createElement('div');
    slot.setAttribute('data-nl-fold-slot', '');
    document.body.appendChild(slot);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(SubscribeFoldHost));
    });
    await act(async () => {
      openFold('footer');
    });
    const email = slot.querySelector<HTMLInputElement>('#nl-email')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(email, 'keep@example.test');
      email.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      openFold('banner');
    });
    expect(slot.querySelector<HTMLInputElement>('#nl-email')!.value).toBe('keep@example.test');
  });
});