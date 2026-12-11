// @vitest-environment happy-dom
// P1: first client render must match static export HTML when ?nl=preview (no URL read during render).
import { act, createElement } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const enroll = vi.fn();
vi.mock('@/lib/data/newsletter', () => ({
  nlEnrollOpen: () => enroll(),
}));

import NewsletterEntry from './NewsletterEntry';
import { resetNlPreviewSession } from './nlPreview';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;

beforeEach(() => {
  resetNlPreviewSession();
  window.history.replaceState(null, '', '/?nl=preview');
  enroll.mockResolvedValue(false);
});

afterEach(() => {
  container?.remove();
  enroll.mockReset();
  resetNlPreviewSession();
  window.history.replaceState(null, '', '/');
});

describe('NewsletterEntry preview hydration', () => {
  it('hydrates server HTML without recoverable errors, then reveals entry points', async () => {
    // Static export HTML is built without a live ?nl= query (preview reads as false at prerender).
    window.history.replaceState(null, '', '/');
    const serverHtml = renderToString(createElement(NewsletterEntry, { kind: 'header' }));
    expect(serverHtml).toBe('');
    window.history.replaceState(null, '', '/?nl=preview');

    container = document.createElement('div');
    document.body.appendChild(container);

    const onRecoverableError = vi.fn();
    hydrateRoot(container, createElement(NewsletterEntry, { kind: 'header' }), { onRecoverableError });

    await act(async () => {
      await Promise.resolve();
    });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/newsletter/?nl=preview');
  });
});