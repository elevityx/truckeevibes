// @vitest-environment happy-dom
// AC-N1-45 Unsubscribed: unsub-only credential
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const peek = vi.fn();
const unsub = vi.fn();
vi.mock('@/lib/data/newsletter', () => ({
  nlManagePeek: (...a: unknown[]) => peek(...a),
  nlManageUnsubscribe: (...a: unknown[]) => unsub(...a),
  nlManageUndo: vi.fn(),
  nlManageFreshLink: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('@/components/newsletter/parts', async () => {
  const actual = await vi.importActual<typeof import('@/components/newsletter/parts')>('@/components/newsletter/parts');
  return { ...actual, NewsletterShell: ({ children }: { children: React.ReactNode }) => createElement('div', null, children) };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children?: unknown }) => createElement('a', { href: p.href }, p.children as never) }));

import UnsubApp from './UnsubApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  sessionStorage.setItem('nl:cred', 't=unsubonly');
  peek.mockResolvedValue({ ok: true, kind: 'unsub', masked: 'y•••@example.test', status: 'active' });
  unsub.mockReset();
});

let root: Root | null = null;
let box: HTMLElement;

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
});

describe('AC-N1-45 Unsubscribed page', () => {
  it('shows done with Undo hidden when undo_token is null', async () => {
    unsub.mockResolvedValue({ ok: true, undoToken: null });
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(UnsubApp)); });
    await act(async () => { await Promise.resolve(); });
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent).toContain("You're unsubscribed");
    expect([...box.querySelectorAll('button')].some((b) => b.textContent?.includes('Undo'))).toBe(false);
  });

  it('renders done for an undo credential on peek', async () => {
  peek.mockResolvedValue({ ok: true, kind: 'undo' });
  sessionStorage.setItem('nl:cred', 't=undo-token');
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => { root!.render(createElement(UnsubApp)); });
  await act(async () => { await Promise.resolve(); });
  expect(box.textContent).toContain("You're unsubscribed");
});

  it('offers fresh link, not manage controls, with only an unsub credential', async () => {
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(UnsubApp)); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent).toContain('Stop all TruckeeVibes emails?');
    expect(box.textContent).toContain('Email me a link to change what I get');
    expect(box.querySelectorAll('[role=switch]')).toHaveLength(0);
    expect(box.textContent).not.toContain('Change what I get instead');
  });
});