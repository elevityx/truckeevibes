// @vitest-environment happy-dom
// AC-N1-45 Unsubscribed page; Amendment N1d-2 #6: every cell of the §4.3 matrix the page can reach.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const peek = vi.fn();
const unsub = vi.fn();
const undo = vi.fn();
const fresh = vi.fn();
vi.mock('@/lib/data/newsletter', () => ({
  nlManagePeek: (...a: unknown[]) => peek(...a),
  nlManageUnsubscribe: (...a: unknown[]) => unsub(...a),
  nlManageUndo: (...a: unknown[]) => undo(...a),
  nlManageFreshLink: (...a: unknown[]) => fresh(...a),
}));
vi.mock('@/components/newsletter/parts', async () => {
  const actual = await vi.importActual<typeof import('@/components/newsletter/parts')>('@/components/newsletter/parts');
  return { ...actual, NewsletterShell: ({ children }: { children: React.ReactNode }) => createElement('div', null, children) };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children?: unknown }) => createElement('a', { href: p.href }, p.children as never) }));

import UnsubApp from './UnsubApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;

beforeEach(() => {
  sessionStorage.clear();
  peek.mockReset();
  unsub.mockReset();
  undo.mockReset();
  fresh.mockReset();
  fresh.mockResolvedValue({ ok: true });
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
});

async function mount(cred: string | null, peekResult?: unknown) {
  if (cred) sessionStorage.setItem('nl:cred', cred);
  if (peekResult) peek.mockResolvedValue(peekResult);
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => { root!.render(createElement(UnsubApp)); });
  await act(async () => { await Promise.resolve(); });
}

const buttons = () => [...box.querySelectorAll<HTMLButtonElement>('button')];
const button = (text: string) => buttons().find((b) => b.textContent?.includes(text));
async function click(el: HTMLElement | undefined) {
  expect(el).toBeTruthy();
  await act(async () => { el!.click(); });
  await act(async () => { await Promise.resolve(); });
}

describe('AC-N1-45 Unsubscribed page', () => {
  it('unsub token, active: Unsubscribe (unsub ✓) and the fresh link (unsub ✓), no Change what I get', async () => {
    await mount('t=unsubonly', { ok: true, kind: 'unsub', masked: 'y•••@example.test', status: 'active' });
    expect(box.textContent).toContain('Stop all TruckeeVibes emails?');
    expect(box.textContent).toContain('Email me a link to change what I get');
    expect(box.textContent).not.toContain('Change what I get instead');
    expect(box.querySelectorAll('[role=switch]')).toHaveLength(0);
    await click(button('Email me a link'));
    expect(fresh).toHaveBeenCalledWith('t=unsubonly');
    expect(box.textContent).toContain('Check your email');
  });

  it('prefs token, active: Unsubscribe and Change what I get instead', async () => {
    await mount('t=prefs', { ok: true, kind: 'prefs', masked: 'y•••@example.test', status: 'active', prefs: { weekly: true, monthly: true }, pausedUntil: null });
    expect(box.textContent).toContain('Change what I get instead');
    expect(button('Email me a link')).toBeUndefined();
    unsub.mockResolvedValue({ ok: true, undoToken: 'undo-1' });
    await click(button('Unsubscribe'));
    expect(unsub).toHaveBeenCalledWith('t=prefs');
    expect(box.textContent).toContain("You're unsubscribed");
    expect(sessionStorage.getItem('nl:cred')).toBe('t=undo-1');
    expect(button('Undo')).toBeTruthy();
  });

  it('shows done with Undo hidden when undo_token is null', async () => {
    await mount('t=unsubonly', { ok: true, kind: 'unsub', masked: 'y•••@example.test', status: 'active' });
    unsub.mockResolvedValue({ ok: true, undoToken: null });
    await click(button('Unsubscribe'));
    expect(box.textContent).toContain("You're unsubscribed");
    expect(button('Undo')).toBeUndefined();
  });

  it('undo credential on peek: done with Undo, which posts undo with that credential (undo ✓)', async () => {
    await mount('t=undo-token', { ok: true, kind: 'undo' });
    expect(box.textContent).toContain("You're unsubscribed");
    undo.mockResolvedValue({ ok: true, prefsToken: 'prefs-2' });
    await click(button('Undo'));
    expect(undo).toHaveBeenCalledWith('t=undo-token');
    expect(box.textContent).toContain("You're back in");
  });

  it('already-unsubscribed unsub token: no Undo (undo ✗), offers the fresh link with the unsub token', async () => {
    await mount('t=unsubonly', { ok: true, kind: 'unsub', masked: 'y•••@example.test', status: 'unsubscribed' });
    expect(box.textContent).toContain("You're unsubscribed");
    expect(button('Undo')).toBeUndefined();
    expect(box.textContent).not.toContain('Undo works for 30 days');
    await click(button('Email me a link to change what I get'));
    expect(fresh).toHaveBeenCalledWith('t=unsubonly');
    expect(undo).not.toHaveBeenCalled();
    expect(box.textContent).toContain('Check your email');
  });

  for (const [name, cred] of [['a c= challenge credential', 'c=abc'], ['no credential', null]] as const) {
    it(`${name}: plain explanation, no action buttons, no request`, async () => {
      await mount(cred);
      expect(box.textContent).toContain("This link doesn't work");
      expect(box.textContent).toMatch(/Unsubscribe link/);
      expect(buttons()).toHaveLength(0);
      expect(box.textContent).not.toContain('Stop all TruckeeVibes emails?');
      expect(peek).not.toHaveBeenCalled();
      expect(unsub).not.toHaveBeenCalled();
      expect(fresh).not.toHaveBeenCalled();
    });
  }

  it('a challenge peek on a t= credential sends nothing further', async () => {
    await mount('t=odd', { ok: true, kind: 'challenge', masked: 'a•••@example.test', intent: { weekly: true, monthly: true } });
    expect(buttons()).toHaveLength(0);
    expect(unsub).not.toHaveBeenCalled();
    expect(fresh).not.toHaveBeenCalled();
  });
});
