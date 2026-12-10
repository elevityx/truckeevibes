// @vitest-environment happy-dom
// AC-N1-44: peek on load, confirm POST only on button click
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const peek = vi.fn();
const confirm = vi.fn();
const nextSends = vi.fn();
vi.mock('@/lib/data/newsletter', () => ({
  nlManagePeek: (...a: unknown[]) => peek(...a),
  nlManageConfirm: (...a: unknown[]) => confirm(...a),
  nlNextSends: (...a: unknown[]) => nextSends(...a),
}));
vi.mock('@/components/newsletter/parts', async () => {
  const actual = await vi.importActual<typeof import('@/components/newsletter/parts')>('@/components/newsletter/parts');
  return { ...actual, NewsletterShell: ({ children }: { children: React.ReactNode }) => createElement('div', null, children) };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children?: unknown }) => createElement('a', { href: p.href }, p.children as never) }));

import ConfirmApp from './ConfirmApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;

async function mount() {
  sessionStorage.setItem('nl:cred', 'c=abc');
  peek.mockResolvedValue({ ok: true, kind: 'challenge', masked: 'a•••@example.test', intent: { weekly: true, monthly: true } });
  confirm.mockResolvedValue({ ok: true, prefsToken: 'prefs-tok' });
  nextSends.mockResolvedValue({ weekly: null, monthly: null });
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => { root!.render(createElement(ConfirmApp)); });
  await act(async () => { await Promise.resolve(); });
}

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
  peek.mockReset();
  confirm.mockReset();
});

describe('AC-N1-44 Confirm page', () => {
  it('renders peek before any confirm POST', async () => {
    await mount();
    expect(peek).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
    expect(box.textContent).toContain('Confirm your picks');
    expect(box.textContent).toContain('a•••@example.test');
    expect(box.textContent).toContain('Weekly picks');
    expect(box.textContent).toContain('Monthly picks');
  });

  it('posts confirm only when Confirm is clicked', async () => {
    await mount();
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(confirm).toHaveBeenCalledOnce();
    expect(box.textContent).toContain("You're in");
    expect(box.textContent).toMatch(/will go to.*a•••@example\.test/s);
  });

  it('done view shows date chip only when nlNextSends returns a weekly date', async () => {
    await mount();
    nextSends.mockResolvedValue({ weekly: '2026-12-14T02:00:00.000Z', monthly: null });
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(box.querySelector('.nl-date-chip')).not.toBeNull();
    expect(box.textContent).toContain("You're in");
  });

  it('done view uses rule-7 unsubscribe fine print', async () => {
    await mount();
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent).toContain('Unsubscribe in one click, in every email');
    expect(box.textContent).not.toContain('No account, no password');
  });

  it('weekly-only intent shows only the weekly receipt row', async () => {
    sessionStorage.setItem('nl:cred', 'c=abc');
    peek.mockResolvedValue({ ok: true, kind: 'challenge', masked: 'a•••@example.test', intent: { weekly: true, monthly: false } });
    confirm.mockResolvedValue({ ok: true, prefsToken: 'prefs-tok' });
    nextSends.mockResolvedValue({ weekly: null, monthly: null });
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(ConfirmApp)); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent).toContain('Weekly picks');
    expect(box.textContent).not.toContain('Monthly picks');
  });

  it('done view omits the date chip when nlNextSends is all null', async () => {
    await mount();
    nextSends.mockResolvedValue({ weekly: null, monthly: null });
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(box.querySelector('.nl-date-chip')).toBeNull();
    expect(box.textContent).toContain("You're in");
  });

  it('links to plain /newsletter/manage/ without a token in the URL', async () => {
    await mount();
    await act(async () => {
      for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
    });
    expect(box.textContent).toContain('Confirm your picks');
    const confirmBtn = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Confirm')!;
    await act(async () => { confirmBtn.click(); });
    await act(async () => { await Promise.resolve(); });
    const link = [...box.querySelectorAll<HTMLAnchorElement>('a')].find((a) =>
      a.textContent?.includes('Change what I get'),
    )!;
    expect(link.getAttribute('href')).toBe('/newsletter/manage/');
    expect(link.getAttribute('href')).not.toMatch(/[#?]t=/);
  });
});