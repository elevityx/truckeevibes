// @vitest-environment happy-dom
// AC-N1-45 Manage copy
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/data/newsletter', () => ({
  nlManagePeek: vi.fn().mockResolvedValue({
    ok: true,
    kind: 'prefs',
    masked: 'y•••@example.test',
    status: 'active',
    prefs: { weekly: true, monthly: true },
    pausedUntil: null,
  }),
  nlManageSetPrefs: vi.fn(),
  nlManagePause: vi.fn(),
  nlManageFreshLink: vi.fn(),
  nlManageDelete: vi.fn(),
}));
vi.mock('@/components/newsletter/parts', async () => {
  const actual = await vi.importActual<typeof import('@/components/newsletter/parts')>('@/components/newsletter/parts');
  return { ...actual, NewsletterShell: ({ children }: { children: React.ReactNode }) => createElement('div', null, children) };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children?: unknown }) => createElement('a', { href: p.href }, p.children as never) }));

import ManageApp from './ManageApp';

sessionStorage.setItem('nl:cred', 't=prefs');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
});

describe('AC-N1-45 Manage page', () => {
  it('shows weekly and monthly toggles only', async () => {
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(ManageApp)); });
    await act(async () => { await Promise.resolve(); });
    const t = box.textContent ?? '';
    expect(t).toContain('Change what I get');
    expect(t).toContain('Sunday evenings, 6 pm');
    expect(t).toContain('Pause for 4 weeks');
    expect(t).not.toContain('Weekend heads-up');
    expect(t).not.toContain('Reminders');
    expect(box.querySelectorAll('[role=switch]')).toHaveLength(2);
  });
});