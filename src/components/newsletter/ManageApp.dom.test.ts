// @vitest-environment happy-dom
// AC-N1-45 Manage copy
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const peek = vi.fn();
const setPrefs = vi.fn();
const pause = vi.fn();
const freshLink = vi.fn();
const del = vi.fn();

vi.mock('@/lib/data/newsletter', () => ({
  nlManagePeek: (...a: unknown[]) => peek(...a),
  nlManageSetPrefs: (...a: unknown[]) => setPrefs(...a),
  nlManagePause: (...a: unknown[]) => pause(...a),
  nlManageFreshLink: (...a: unknown[]) => freshLink(...a),
  nlManageDelete: (...a: unknown[]) => del(...a),
}));
vi.mock('@/components/newsletter/parts', async () => {
  const actual = await vi.importActual<typeof import('@/components/newsletter/parts')>('@/components/newsletter/parts');
  return { ...actual, NewsletterShell: ({ children }: { children: React.ReactNode }) => createElement('div', null, children) };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children?: unknown }) => createElement('a', { href: p.href }, p.children as never) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

import ManageApp from './ManageApp';

sessionStorage.setItem('nl:cred', 't=prefs');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
  peek.mockReset();
  setPrefs.mockReset();
  pause.mockReset();
  freshLink.mockReset();
  del.mockReset();
});

async function renderManage() {
  peek.mockResolvedValue({
    ok: true,
    kind: 'prefs',
    masked: 'y•••@example.test',
    status: 'active',
    prefs: { weekly: true, monthly: true },
    pausedUntil: null,
  });
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => { root!.render(createElement(ManageApp)); });
  await act(async () => { await Promise.resolve(); });
}

describe('AC-N1-45 Manage page', () => {
  it('shows weekly and monthly toggles only', async () => {
    await renderManage();
    const t = box.textContent ?? '';
    expect(t).toContain('Change what I get');
    expect(t).toContain('Sunday evenings, 6 pm');
    expect(t).toContain('Pause for 4 weeks');
    expect(t).not.toContain('Weekend heads-up');
    expect(t).not.toContain('Reminders');
    expect(box.querySelectorAll('[role=switch]')).toHaveLength(2);
  });

  it('shows expired copy and fresh link when peek returns expired', async () => {
    peek.mockResolvedValue({ ok: false, code: 'expired' });
    sessionStorage.setItem('nl:cred', 't=expired');
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(ManageApp)); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent).toContain('This link has expired.');
    expect(box.textContent).toContain('Email me a fresh link');
  });

  it('shows Check your email after a successful fresh link, not fake prefs', async () => {
    peek.mockResolvedValue({ ok: false, code: 'expired' });
    sessionStorage.setItem('nl:cred', 't=expired');
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(ManageApp)); });
    await act(async () => { await Promise.resolve(); });
    freshLink.mockResolvedValue({ ok: true });
    const freshBtn = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Email me a fresh link'),
    )!;
    await act(async () => { freshBtn.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent).toContain('Check your email');
    expect(box.querySelectorAll('[role=switch]')).toHaveLength(0);
  });

  it('shows an error when pause fails', async () => {
    await renderManage();
    pause.mockResolvedValue({ ok: false, code: 'forbidden' });
    const pauseBtn = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Pause'))!;
    await act(async () => { pauseBtn.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent).not.toContain('Paused for 4 weeks.');
    expect(box.textContent).toMatch(/could not|try again/i);
  });
});