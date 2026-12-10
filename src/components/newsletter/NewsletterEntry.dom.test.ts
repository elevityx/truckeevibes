// @vitest-environment happy-dom
// AC-N1-46 entry points hidden when enroll is closed or errors
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const enroll = vi.fn();
vi.mock('@/lib/data/newsletter', () => ({
  nlEnrollOpen: () => enroll(),
}));
vi.mock('./SubscribeFoldHost', () => ({ default: () => createElement('div', { 'data-fold-host': true }) }));

import NewsletterEntry from './NewsletterEntry';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
  enroll.mockReset();
});

describe('AC-N1-46 NewsletterEntry', () => {
  it('renders nothing when enroll is false', async () => {
    enroll.mockResolvedValue(false);
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(NewsletterEntry, { kind: 'menu' })); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent?.trim()).toBe('');
  });

  it('renders the menu trigger when enroll is open', async () => {
    enroll.mockResolvedValue(true);
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(NewsletterEntry, { kind: 'menu' })); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent).toContain('Get our picks');
  });

  it('renders nothing when enroll RPC rejects', async () => {
    enroll.mockRejectedValue(new Error('down'));
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(NewsletterEntry, { kind: 'footer' })); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent?.trim()).toBe('');
  });
});