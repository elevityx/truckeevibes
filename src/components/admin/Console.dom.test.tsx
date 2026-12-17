// @vitest-environment happy-dom
// AC-NA-40 (Spec_Newsletter_Admin §2.4): fourth Newsletter tab and panel.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./NewsletterTab', () => ({
  default: ({ active }: { active: boolean }) => <div data-testid="newsletter-tab" data-active={active ? '1' : '0'} />,
}));
vi.mock('./QueueTab', () => ({ default: () => <div data-testid="queue" /> }));
vi.mock('./SourcesTab', () => ({ default: ({ active }: { active: boolean }) => <div data-testid="sources" data-active={active ? '1' : '0'} /> }));
vi.mock('./JobsTab', () => ({ default: ({ active }: { active: boolean }) => <div data-testid="jobs" data-active={active ? '1' : '0'} /> }));

import Console from './Console';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('Console tabs', () => {
  it('has five tabs with Newsletter starting inactive until clicked', async () => {
    await act(async () => root.render(<Console onForbidden={vi.fn()} onSignOut={vi.fn()} />));
    for (const id of ['tab-queue', 'tab-submissions', 'tab-sources', 'tab-jobs', 'tab-newsletter']) {
      expect(host.querySelector(`#${id}`)).toBeTruthy();
    }
    const nlTab = host.querySelector('#tab-newsletter')!;
    expect(nlTab.textContent).toBe('Newsletter');
    expect(nlTab.getAttribute('aria-controls')).toBe('pane-newsletter');
    expect(host.querySelector('[data-testid="newsletter-tab"]')?.getAttribute('data-active')).toBe('0');
    await act(async () => (nlTab as HTMLButtonElement).click());
    expect(host.querySelector('#pane-newsletter')?.hasAttribute('hidden')).toBe(false);
    expect(host.querySelector('[data-testid="newsletter-tab"]')?.getAttribute('data-active')).toBe('1');
    expect(host.querySelector('[data-testid="sources"]')?.getAttribute('data-active')).toBe('0');
    expect(host.querySelector('[data-testid="jobs"]')?.getAttribute('data-active')).toBe('0');
    expect(host.querySelector('#pane-queue')).toBeTruthy();
    expect(host.querySelector('#pane-sources')).toBeTruthy();
    expect(host.querySelector('#pane-jobs')).toBeTruthy();
    expect(host.querySelector('#pane-newsletter')).toBeTruthy();
  });
});