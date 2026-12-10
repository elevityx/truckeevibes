// @vitest-environment happy-dom
// AC-UB3-01: preview auto-opens the fold once on load
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/data/newsletter', () => ({
  nlEnrollOpen: vi.fn().mockResolvedValue(false),
  nlSubscribe: vi.fn().mockResolvedValue({ kind: 'sent' }),
  nlLatestPicks: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/components/ui/Turnstile', () => ({
  default: () => createElement('div', { 'data-turnstile-stub': true }),
}));

import NewsletterEntry from './NewsletterEntry';
import SubscribeFoldHost from './SubscribeFoldHost';
import { resetNlPreviewSession } from './nlPreview';
import './newsletter.css';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
let slot: HTMLElement;

beforeEach(() => {
  resetNlPreviewSession();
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
});