// @vitest-environment happy-dom
// AC-N1-46 entry points hidden when enroll is closed or errors; AC-UB3-01 preview link (§16.23)
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const enroll = vi.fn();
vi.mock('@/lib/data/newsletter', () => ({
  nlEnrollOpen: () => enroll(),
}));
vi.mock('./SubscribeFoldHost', () => ({ default: () => createElement('div', { 'data-fold-host': true }) }));

const openFoldMock = vi.fn();
vi.mock('./openFold', () => ({
  openFold: (...args: unknown[]) => openFoldMock(...args),
  NL_FOLD_EVENT: 'nl:fold',
}));

import NewsletterEntry from './NewsletterEntry';
import { resetNlPreviewSession } from './nlPreview';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;

beforeEach(() => {
  resetNlPreviewSession();
  window.history.replaceState(null, '', '/');
  openFoldMock.mockReset();
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
  enroll.mockReset();
  openFoldMock.mockReset();
  window.history.replaceState(null, '', '/');
  resetNlPreviewSession();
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

describe('AC-UB3-01 rehearsal preview link', () => {
  async function mountKinds(...kinds: Array<'menu' | 'footer' | 'banner'>) {
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(
        createElement(
          'div',
          null,
          ...kinds.map((kind) => createElement(NewsletterEntry, { kind })),
        ),
      );
    });
    await act(async () => { await Promise.resolve(); });
  }

  it('enroll false with ?nl=preview shows entry and auto-opens once', async () => {
    window.history.replaceState(null, '', '/?nl=preview');
    enroll.mockResolvedValue(false);
    await mountKinds('menu', 'footer');
    expect(box.textContent).toContain('Get our picks');
    expect(openFoldMock).toHaveBeenCalledTimes(1);
    expect(openFoldMock).toHaveBeenCalledWith('sheet', undefined);
  });

  it('enroll error with ?nl=preview shows entry and auto-opens', async () => {
    window.history.replaceState(null, '', '/?nl=preview');
    enroll.mockRejectedValue(new Error('down'));
    await mountKinds('menu');
    expect(box.textContent).toContain('Get our picks');
    expect(openFoldMock).toHaveBeenCalledTimes(1);
  });

  it('enroll false without preview param hides entry (AC-N1-46)', async () => {
    enroll.mockResolvedValue(false);
    await mountKinds('menu', 'footer');
    expect(box.textContent?.trim()).toBe('');
    expect(openFoldMock).not.toHaveBeenCalled();
  });

  it('enroll true with ?nl=preview shows entry and auto-opens without preview-only reveal', async () => {
    window.history.replaceState(null, '', '/?nl=preview');
    enroll.mockResolvedValue(true);
    await mountKinds('menu');
    expect(box.textContent).toContain('Get our picks');
    expect(openFoldMock).toHaveBeenCalledTimes(1);
  });

  it('other nl query values do not reveal when enroll is closed', async () => {
    for (const q of ['?nl=other', '?nl=previewx', '?nl=']) {
      resetNlPreviewSession();
      openFoldMock.mockClear();
      window.history.replaceState(null, '', `/${q}`);
      enroll.mockResolvedValue(false);
      await act(async () => { root?.unmount(); });
      root = null;
      box?.remove();
      await mountKinds('menu');
      expect(box.textContent?.trim()).toBe('');
      expect(openFoldMock).not.toHaveBeenCalled();
    }
  });
});