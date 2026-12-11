// @vitest-environment happy-dom
// §16.21 AC-UB-06 (+ preserved manage behavior)
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const peek = vi.fn();
const setPrefs = vi.fn();
const pause = vi.fn();
const freshLink = vi.fn();
const del = vi.fn();
const nextSends = vi.fn();

vi.mock('@/lib/data/newsletter', () => ({
  nlManagePeek: (...a: unknown[]) => peek(...a),
  nlManageSetPrefs: (...a: unknown[]) => setPrefs(...a),
  nlManagePause: (...a: unknown[]) => pause(...a),
  nlManageFreshLink: (...a: unknown[]) => freshLink(...a),
  nlManageDelete: (...a: unknown[]) => del(...a),
  nlNextSends: (...a: unknown[]) => nextSends(...a),
}));
vi.mock('@/components/newsletter/parts', async () => {
  const actual = await vi.importActual<typeof import('@/components/newsletter/parts')>('@/components/newsletter/parts');
  return { ...actual, NewsletterShell: ({ children }: { children: React.ReactNode }) => createElement('div', null, children) };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children?: unknown }) => createElement('a', { href: p.href }, p.children as never) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { JUST_CONFIRMED_KEY } from '@/lib/newsletter/cred';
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
  nextSends.mockReset();
  sessionStorage.setItem('nl:cred', 't=prefs');
  sessionStorage.removeItem(JUST_CONFIRMED_KEY);
});

async function mountWith(cred: string | null, peekResult?: unknown) {
  if (cred) sessionStorage.setItem('nl:cred', cred);
  else sessionStorage.removeItem('nl:cred');
  if (peekResult) peek.mockResolvedValue(peekResult);
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => { root!.render(createElement(ManageApp)); });
  await act(async () => { await Promise.resolve(); });
}

const btn = (text: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(text));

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

describe('AC-UB5-03 just-confirmed welcome', () => {
  it('shows the You are in status once and clears the flag', async () => {
    sessionStorage.setItem(JUST_CONFIRMED_KEY, '1');
    nextSends.mockResolvedValue({ weekly: null, monthly: null });
    await renderManage();
    await act(async () => {
      await Promise.resolve();
    });
    expect(sessionStorage.getItem(JUST_CONFIRMED_KEY)).toBeNull();
    const status = box.querySelector('.nl-account-card [role=status]');
    expect(status?.textContent).toMatch(/^You're in\./);
    expect(status?.textContent).toContain('Your first picks arrive');
  });

  it('without the flag shows no welcome status', async () => {
    nextSends.mockResolvedValue({ weekly: null, monthly: null });
    await renderManage();
    const lines = [...box.querySelectorAll('.nl-account-card [role=status]')].map((n) => n.textContent ?? '');
    expect(lines.some((t) => t.startsWith("You're in."))).toBe(false);
    expect(nextSends).not.toHaveBeenCalled();
  });

  it('shows You are already in when the flag is again', async () => {
    sessionStorage.setItem(JUST_CONFIRMED_KEY, 'again');
    await renderManage();
    await act(async () => {
      await Promise.resolve();
    });
    expect(sessionStorage.getItem(JUST_CONFIRMED_KEY)).toBeNull();
    const status = box.querySelector('.nl-account-card [role=status]');
    expect(status?.textContent).toBe("You're already in.");
    expect(nextSends).not.toHaveBeenCalled();
  });

  it('clears the flag on a failed peek and does not show the welcome line', async () => {
    sessionStorage.setItem(JUST_CONFIRMED_KEY, '1');
    peek.mockResolvedValue({ ok: false, code: 'expired' });
    sessionStorage.setItem('nl:cred', 't=expired');
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(createElement(ManageApp));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(sessionStorage.getItem(JUST_CONFIRMED_KEY)).toBeNull();
    expect(box.textContent).not.toMatch(/^You're in\./m);
    expect(nextSends).not.toHaveBeenCalled();
  });
});

describe('AC-UB-06 Manage page', () => {
  it('prefs {false,false}: no radio checked, first tab stop, save shows alert', async () => {
    peek.mockResolvedValue({
      ok: true,
      kind: 'prefs',
      masked: 'y•••@example.test',
      status: 'active',
      prefs: { weekly: false, monthly: false },
      pausedUntil: null,
    });
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(ManageApp)); });
    await act(async () => { await Promise.resolve(); });
    expect(box.querySelector<HTMLInputElement>('input[value=both]')?.checked).toBe(false);
    expect(box.querySelector<HTMLInputElement>('input[value=weekly]')?.checked).toBe(false);
    const weekly = box.querySelector<HTMLInputElement>('input[value=weekly]')!;
    expect(weekly.tabIndex).toBe(0);
    await act(async () => { btn('Save choices')!.click(); });
    const alert = box.querySelector('[role=alert]');
    expect(alert?.textContent).toContain('Pick weekly, monthly or both');
    expect(setPrefs).not.toHaveBeenCalled();
  });

  it('shows FrequencyChoice radiogroup reflecting prefs', async () => {
    await renderManage();
    const t = box.textContent ?? '';
    expect(t).toContain('Change what I get');
    expect(t).toContain('Keep the good plans coming.');
    expect(t).toContain('5–7 picks, Sundays at 6 pm');
    expect(t).toContain('Pause for 4 weeks');
    expect(t).not.toContain('Weekend heads-up');
    expect(box.querySelector('[role=radiogroup][aria-label="How often?"]')).not.toBeNull();
    expect(box.querySelectorAll('[role=radiogroup] input[type=radio]')).toHaveLength(3);
    expect(box.querySelector<HTMLInputElement>('input[value=both]')?.checked).toBe(true);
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
    expect(box.querySelector('[role=radiogroup]')).toBeNull();
  });

  it('Save choices sends set_prefs with mapped prefs', async () => {
    await renderManage();
    setPrefs.mockResolvedValue({
      ok: true,
      kind: 'prefs',
      masked: 'y•••@example.test',
      status: 'active',
      prefs: { weekly: true, monthly: false },
      pausedUntil: null,
    });
    await act(async () => {
      box.querySelector<HTMLInputElement>('input[value=weekly]')!.click();
    });
    const save = btn('Save choices')!;
    await act(async () => {
      save.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(setPrefs).toHaveBeenCalledWith('t=prefs', { weekly: true, monthly: false });
    expect(box.textContent).toContain('Choices saved');
  });

  it('does not focus Delete on load; focuses Delete after Keep closes the box', async () => {
    await renderManage();
    const del = btn('Delete my email')!;
    expect(document.activeElement).not.toBe(del);
    await act(async () => {
      del.click();
    });
    await act(async () => {
      btn('Keep my email')!.click();
    });
    const delAfter = btn('Delete my email')!;
    expect(document.activeElement).toBe(delAfter);
  });

  it('delete opens inline box; Keep closes without request; Yes sends delete once', async () => {
    const confirmFn = vi.fn();
    Object.defineProperty(window, 'confirm', { configurable: true, value: confirmFn });
    del.mockResolvedValue({ ok: true });
    await renderManage();
    await act(async () => {
      btn('Delete my email')!.click();
    });
    expect(box.textContent).toContain('Delete y•••@example.test?');
    expect(confirmFn).not.toHaveBeenCalled();
    await act(async () => {
      btn('Keep my email')!.click();
    });
    expect(del).not.toHaveBeenCalled();
    await act(async () => {
      btn('Delete my email')!.click();
    });
    await act(async () => {
      btn('Yes, delete')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(del).toHaveBeenCalledOnce();
    Reflect.deleteProperty(window, 'confirm');
  });

  it('shows an error when pause fails', async () => {
    await renderManage();
    pause.mockResolvedValue({ ok: false, code: 'forbidden' });
    const pauseBtn = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Pause'))!;
    await act(async () => { pauseBtn.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent).not.toContain('Paused for 4 weeks.');
    const pauseSection = pauseBtn.closest('.nl-manage-section');
    expect(pauseSection?.querySelector('[role=alert]')?.textContent).toMatch(/could not pause/i);
    expect(box.querySelector('.nl-account-card [role=alert]')).toBeNull();
  });

  it('failed delete keeps the delete box open with the error inside', async () => {
    del.mockResolvedValue({ ok: false, code: 'forbidden' });
    await renderManage();
    await act(async () => { btn('Delete my email')!.click(); });
    await act(async () => { btn('Yes, delete')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(box.querySelector('.nl-delete-box')).not.toBeNull();
    expect(box.querySelector('.nl-delete-box [role=alert]')?.textContent).toMatch(/could not delete/i);
  });

  it('failed save shows error in the frequency card only', async () => {
    await renderManage();
    setPrefs.mockResolvedValue({ ok: false, code: 'forbidden' });
    await act(async () => { btn('Save choices')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(box.querySelector('.nl-account-card [role=alert]')?.textContent).toMatch(/could not save/i);
    expect(box.querySelector('.nl-manage-section [role=alert]')).toBeNull();
  });

  it('formats pausedUntil in Pacific month-day', async () => {
    peek.mockResolvedValue({
      ok: true,
      kind: 'prefs',
      masked: 'y•••@example.test',
      status: 'paused',
      prefs: { weekly: true, monthly: true },
      pausedUntil: '2026-12-15T08:00:00.000Z',
    });
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(ManageApp)); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent).toContain('Paused until Tue Dec 15');
  });

  it('network failure on peek shows a retry message, not expired (Amendment N1d-2 #7)', async () => {
    await mountWith('t=prefs', { ok: false, code: 'network' });
    expect(box.textContent).toContain("Can't reach the server. Try again.");
    expect(box.textContent).not.toContain('This link has expired.');
    expect(btn('Email me a fresh link')).toBeUndefined();
    peek.mockResolvedValue({ ok: true, kind: 'prefs', masked: 'y•••@example.test', status: 'active', prefs: { weekly: true, monthly: false }, pausedUntil: null });
    await act(async () => { btn('Try again')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(peek).toHaveBeenCalledTimes(2);
    expect(box.querySelectorAll('[role=radiogroup] input[type=radio]')).toHaveLength(3);
  });

  it('an unsub token offers the fresh link with that token (§4.3 fresh_link: unsub ✓)', async () => {
    await mountWith('t=unsub', { ok: true, kind: 'unsub', masked: 'y•••@example.test', status: 'active' });
    freshLink.mockResolvedValue({ ok: true });
    const b = btn('Email me a fresh link');
    expect(b).toBeTruthy();
    await act(async () => { b!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(freshLink).toHaveBeenCalledWith('t=unsub');
    expect(box.textContent).toContain('Check your email');
  });

  for (const [name, cred, peekResult] of [
    ['a c= credential', 'c=abc', undefined],
    ['no credential', null, undefined],
    ['an undo token', 't=undo', { ok: true, kind: 'undo' }],
  ] as const) {
    it(`${name}: no fresh-link button and no op the matrix forbids`, async () => {
      await mountWith(cred, peekResult);
      expect(btn('Email me a fresh link')).toBeUndefined();
      for (const b of box.querySelectorAll<HTMLButtonElement>('button')) {
        await act(async () => { b.click(); });
      }
      expect(freshLink).not.toHaveBeenCalled();
      expect(setPrefs).not.toHaveBeenCalled();
      expect(pause).not.toHaveBeenCalled();
      expect(del).not.toHaveBeenCalled();
      if (cred === null || cred.startsWith('c=')) expect(peek).not.toHaveBeenCalled();
    });
  }

});
