// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./SubscribeFold', () => ({
  default: ({ onClose }: { onClose(): void }) =>
    createElement(
      'dialog',
      { role: 'dialog', 'aria-modal': 'true' },
      createElement('button', { type: 'button', className: 'nl-signup-close', onClick: onClose }, 'Close'),
    ),
}));

import SubscribeFoldHost from './SubscribeFoldHost';
import { openFold } from './openFold';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  host?.remove();
  document.querySelector('[data-nl-signup-portal]')?.remove();
  document.querySelector('[data-nl-fold-slot]')?.remove();
});

describe('SubscribeFoldHost §16.24 portal', () => {
  it('renders the signup portal as the last child of body, not in a fold slot', async () => {
    const slot = document.createElement('div');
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
    const portal = document.body.querySelector('[data-nl-signup-portal]');
    expect(portal).toBeTruthy();
    expect(portal).toBe(document.body.lastElementChild);
    expect(slot.querySelector('[role=dialog]')).toBeNull();
    expect(portal?.querySelector('[role=dialog]')).not.toBeNull();
  });

  it('close returns focus to a hidden trigger via menu summary', async () => {
    const details = document.createElement('details');
    details.className = 'menu';
    const summary = document.createElement('summary');
    summary.textContent = 'Menu';
    details.appendChild(summary);
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.textContent = 'Get our picks';
    details.appendChild(trigger);
    Object.defineProperty(trigger, 'offsetParent', { configurable: true, get: () => null });
    document.body.appendChild(details);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(SubscribeFoldHost));
    });
    await act(async () => {
      openFold('sheet', trigger);
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('.nl-signup-close')!.click();
    });
    await act(async () => {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    });
    expect(document.activeElement).toBe(summary);
  });
});