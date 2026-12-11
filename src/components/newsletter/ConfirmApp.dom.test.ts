// @vitest-environment happy-dom
// §16.25 AC-UB5-01…02 (+ preserved peek / failure behavior)
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const peek = vi.fn();
const confirm = vi.fn();
const nextSends = vi.fn();
const replace = vi.fn();
const openFoldMock = vi.fn();

vi.mock('@/lib/data/newsletter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/data/newsletter')>();
  return {
    ...actual,
    nlManagePeek: (...a: unknown[]) => peek(...a),
    nlManageConfirm: (...a: unknown[]) => confirm(...a),
    nlNextSends: (...a: unknown[]) => nextSends(...a),
  };
});
vi.mock('@/components/newsletter/parts', async () => {
  const actual = await vi.importActual<typeof import('@/components/newsletter/parts')>('@/components/newsletter/parts');
  return { ...actual, NewsletterShell: ({ children }: { children: React.ReactNode }) => createElement('div', null, children) };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children?: unknown }) => createElement('a', { href: p.href }, p.children as never) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));
vi.mock('./openFold', () => ({ openFold: (...a: unknown[]) => openFoldMock(...a) }));

import { JUST_CONFIRMED_KEY } from '@/lib/newsletter/cred';
import * as credModule from '@/lib/newsletter/cred';
import ConfirmApp from './ConfirmApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;

async function mount(
  peekResult?: unknown,
  confirmResult: Awaited<ReturnType<typeof confirm>> = { ok: true, prefsToken: 'prefs-tok' },
) {
  sessionStorage.setItem('nl:cred', 'c=abc');
  sessionStorage.removeItem(JUST_CONFIRMED_KEY);
  peek.mockResolvedValue(
    peekResult ?? { ok: true, kind: 'challenge', masked: 'a•••@example.test', intent: { weekly: true, monthly: true } },
  );
  confirm.mockResolvedValue(confirmResult);
  nextSends.mockResolvedValue({ weekly: null, monthly: null });
  replace.mockReset();
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => {
    root!.render(createElement(ConfirmApp));
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const confirmBtn = () =>
  [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Confirm'));

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  box?.remove();
  peek.mockReset();
  confirm.mockReset();
  nextSends.mockReset();
  replace.mockReset();
  openFoldMock.mockReset();
  sessionStorage.removeItem(JUST_CONFIRMED_KEY);
});

describe('AC-UB5-01 one-step confirm', () => {
  it('peek challenge triggers exactly one confirm POST without a click', async () => {
    await mount();
    expect(peek).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledWith('c=abc');
    expect(sessionStorage.getItem('nl:cred')).toBe('t=prefs-tok');
    expect(sessionStorage.getItem(JUST_CONFIRMED_KEY)).toBe('1');
    expect(replace).toHaveBeenCalledWith('/newsletter/manage/');
    expect(confirmBtn()).toBeUndefined();
    expect(box.textContent).not.toContain('Confirm your picks');
  });

  it('posts confirm exactly once under StrictMode double mount', async () => {
    sessionStorage.setItem('nl:cred', 'c=abc');
    peek.mockResolvedValue({
      ok: true,
      kind: 'challenge',
      masked: 'a•••@example.test',
      intent: { weekly: true, monthly: true },
    });
    confirm.mockResolvedValue({ ok: true, prefsToken: 'prefs-tok' });
    replace.mockReset();
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(createElement(StrictMode, null, createElement(ConfirmApp)));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(peek).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith('/newsletter/manage/');
  });
});

describe('AC-UB5-01 confirm without credential', () => {
  it('shows the standard bad-link copy when there is no challenge credential', async () => {
    sessionStorage.removeItem('nl:cred');
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(createElement(ConfirmApp));
    });
    expect(peek).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(box.textContent).toContain("This link doesn't work");
    expect(box.textContent).toContain('It may be expired or already used');
    expect(box.textContent).toContain('Check your inbox for a newer email from us');
  });

  it('does not stay on Confirming when the credential disappears before confirm', async () => {
    const readCred = vi.spyOn(credModule, 'readCred');
    readCred.mockReturnValue('c=abc');
    let releasePeek: (value: unknown) => void = () => {};
    peek.mockImplementation(
      () =>
        new Promise((resolve) => {
          releasePeek = resolve;
        }),
    );
    confirm.mockResolvedValue({ ok: true, prefsToken: 'prefs-tok' });
    try {
      box = document.createElement('div');
      document.body.appendChild(box);
      root = createRoot(box);
      await act(async () => {
        root!.render(createElement(ConfirmApp));
        await Promise.resolve();
      });
      readCred.mockReturnValue(null);
      await act(async () => {
        releasePeek({
          ok: true,
          kind: 'challenge',
          masked: 'a•••@example.test',
          intent: { weekly: true, monthly: true },
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(box.textContent).toContain("This link doesn't work");
      expect(box.textContent).not.toContain('Confirming your picks');
      expect(confirm).not.toHaveBeenCalled();
    } finally {
      readCred.mockRestore();
    }
  });
});

describe('AC-UB5-02 confirm fallback', () => {
  it('network failure shows ready view, error line, and manual Confirm retries', async () => {
    await mount(undefined, { ok: false, code: 'network' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(confirm).toHaveBeenCalledOnce();
    expect(replace).not.toHaveBeenCalled();
    expect(box.textContent).toContain('Confirm your picks');
    expect(box.textContent).toContain("We couldn't reach our server. Try again.");
    expect(confirmBtn()).toBeTruthy();
    await act(async () => {
      confirm.mockResolvedValue({ ok: true, prefsToken: 'prefs-tok' });
      confirmBtn()!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(replace).toHaveBeenCalledWith('/newsletter/manage/');
  });

  it('used confirm without already shows friendly expired view', async () => {
    await mount(undefined, { ok: false, code: 'used' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(box.textContent).toContain('This link has expired');
    expect(box.textContent).not.toContain('Confirm your picks');
    expect(confirmBtn()).toBeUndefined();
  });

  it('peek failure unknown shows friendly expired view', async () => {
    sessionStorage.setItem('nl:cred', 'c=abc');
    peek.mockResolvedValue({ ok: false, code: 'unknown' });
    confirm.mockResolvedValue({ ok: true, prefsToken: 'x' });
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(createElement(ConfirmApp));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(box.textContent).toContain('This link has expired');
  });

  it('expired confirm shows friendly expired view', async () => {
    await mount(undefined, { ok: false, code: 'expired' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(box.textContent).toContain('This link has expired');
    expect(box.textContent).toContain('Confirmation links work for 7 days');
    expect(openFoldMock).not.toHaveBeenCalled();
  });
});

describe('AC-UB6-03 confirm again', () => {
  it('used peek with confirm network error shows retry without receipt rows', async () => {
    sessionStorage.setItem('nl:cred', 'c=abc');
    peek.mockResolvedValue({ ok: false, code: 'used' });
    confirm.mockResolvedValue({ ok: false, code: 'network' });
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(createElement(ConfirmApp));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(confirm).toHaveBeenCalledOnce();
    expect(box.textContent).toContain("We couldn't reach our server. Try again.");
    expect(box.textContent).not.toContain('your email address');
    expect(box.textContent).not.toContain('Weekly picks');
    expect(box.textContent).not.toContain('Monthly picks');
    expect(confirmBtn()).toBeTruthy();
  });

  it('used peek posts once then lands on manage with again flag', async () => {
    sessionStorage.setItem('nl:cred', 'c=abc');
    peek.mockResolvedValue({ ok: false, code: 'used' });
    confirm.mockResolvedValue({ ok: true, prefsToken: 'prefs-tok', already: true });
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(createElement(ConfirmApp));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(peek).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(JUST_CONFIRMED_KEY)).toBe('again');
    expect(replace).toHaveBeenCalledWith('/newsletter/manage/');
  });

  it('peek expired shows friendly view and Send me a new link opens the dialog', async () => {
    sessionStorage.setItem('nl:cred', 'c=abc');
    peek.mockResolvedValue({ ok: false, code: 'expired' });
    confirm.mockResolvedValue({ ok: true, prefsToken: 'x' });
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(createElement(ConfirmApp));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(box.textContent).toContain('This link has expired');
    const sendAgain = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Send me a new link'),
    );
    expect(sendAgain).toBeTruthy();
    await act(async () => {
      sendAgain!.click();
    });
    expect(openFoldMock).toHaveBeenCalledWith('sheet');
  });

  it('peek not challenge is unchanged', async () => {
    sessionStorage.setItem('nl:cred', 'c=abc');
    peek.mockResolvedValue({ ok: true, kind: 'prefs', masked: 'x', status: 'active', prefs: { weekly: true, monthly: true }, pausedUntil: null });
    confirm.mockResolvedValue({ ok: true, prefsToken: 'x' });
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(createElement(ConfirmApp));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(box.textContent).toContain("This link doesn't work");
  });
});