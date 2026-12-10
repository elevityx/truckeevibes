// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./SubscribeFold', () => ({
  default: ({ onClose }: { onClose(): void }) =>
    createElement('div', { className: 'nl-fold-mock' }, createElement('button', { type: 'button', onClick: onClose }, 'Close fold')),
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
  document.querySelector('[data-nl-fold-slot]')?.remove();
  document.querySelector('main')?.remove();
});

describe('SubscribeFoldHost', () => {
  it('portals into [data-nl-fold-slot] when present', async () => {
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
    expect(slot.querySelector('.nl-fold-mock')).not.toBeNull();
  });

  it('creates [data-nl-fold-root] as first child of main when no slot', async () => {
    const main = document.createElement('main');
    const child = document.createElement('p');
    main.appendChild(child);
    document.body.appendChild(main);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(SubscribeFoldHost));
    });
    await act(async () => {
      openFold('banner');
    });
    const rootEl = main.querySelector('[data-nl-fold-root]');
    expect(rootEl).not.toBeNull();
    expect(main.firstElementChild).toBe(rootEl);
    expect(rootEl?.querySelector('.nl-fold-mock')).not.toBeNull();
  });

  it('close returns focus to a hidden trigger via menu summary', async () => {
    const main = document.createElement('main');
    document.body.appendChild(main);
    const details = document.createElement('details');
    details.className = 'menu';
    const summary = document.createElement('summary');
    summary.textContent = 'Menu';
    details.appendChild(summary);
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.textContent = 'Get our picks';
    Object.defineProperty(trigger, 'offsetParent', { configurable: true, value: null });
    details.appendChild(trigger);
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
      document.querySelector<HTMLButtonElement>('.nl-fold-mock button')!.click();
    });
    expect(document.activeElement).toBe(summary);
  });
});