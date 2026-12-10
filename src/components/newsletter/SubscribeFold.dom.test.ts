// @vitest-environment happy-dom
// §16.24 AC-UB4-01 … AC-UB4-03 (+ AC-UB-02 Turnstile / AC-UB-03 errors, unchanged behavior)
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const subscribe = vi.fn();
const enrollOpen = vi.fn().mockResolvedValue(true);
const latestPicks = vi.fn().mockResolvedValue(null);
vi.mock('@/lib/data/newsletter', () => ({
  nlSubscribe: (...args: unknown[]) => subscribe(...args),
  nlLatestPicks: (...args: unknown[]) => latestPicks(...args),
  nlEnrollOpen: () => enrollOpen(),
}));
const turnstileProps = vi.fn();
let tokenSeq = 0;
vi.mock('@/components/ui/Turnstile', () => ({
  default: (p: {
    onToken(t: string): void;
    onError?(): void;
    onExpire?(): void;
    onTimeout?(): void;
    onUnsupported?(): void;
    onBeforeInteractive?(): void;
    onAfterInteractive?(): void;
    theme?: string;
    appearance?: string;
    action?: string;
    resetKey?: number;
  }) => {
    turnstileProps(p);
    return createElement(
      'div',
      { 'data-reset-key': String(p.resetKey ?? 0) },
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => p.onToken(`tok-${++tokenSeq}`),
          'data-turnstile': true,
        },
        'turnstile',
      ),
      createElement('button', { type: 'button', onClick: () => p.onBeforeInteractive?.(), 'data-turnstile-before': true }, 'ts-before'),
      createElement('button', { type: 'button', onClick: () => p.onError?.(), 'data-turnstile-error': true }, 'ts-error'),
      createElement('button', { type: 'button', onClick: () => p.onExpire?.(), 'data-turnstile-expire': true }, 'ts-expire'),
      createElement('button', { type: 'button', onClick: () => p.onTimeout?.(), 'data-turnstile-timeout': true }, 'ts-timeout'),
      createElement('button', { type: 'button', onClick: () => p.onUnsupported?.(), 'data-turnstile-unsupported': true }, 'ts-unsupported'),
      createElement('iframe', { title: 'challenge', tabIndex: 0, 'data-turnstile-iframe': true }),
    );
  },
}));

import SubscribeFoldHost from './SubscribeFoldHost';
import { openFold } from './openFold';
import './newsletter.css';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;

function polyfillDialog() {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.open = false;
    };
  }
}

async function mountHost(open = true) {
  polyfillDialog();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(SubscribeFoldHost));
  });
  if (open) {
    await act(async () => {
      openFold('sheet');
    });
  }
}

function dialog(): HTMLElement {
  return document.body.querySelector('[role=dialog][aria-modal=true]')!;
}

function dialogRoot() {
  const d = dialog();
  expect(d).toBeTruthy();
  return d;
}

function submitBtn() {
  const d = dialogRoot();
  return d.querySelector<HTMLButtonElement>('button[type=submit]') ?? d.querySelector<HTMLButtonElement>('.btn.primary')!;
}

async function typeEmail(value: string) {
  const email = dialogRoot().querySelector<HTMLInputElement>('#nl-email')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(email, value);
    email.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  host?.remove();
  document.querySelectorAll('[data-nl-signup-portal]').forEach((el) => el.remove());
  document.documentElement.style.overflow = '';
  subscribe.mockReset();
  turnstileProps.mockReset();
  latestPicks.mockReset();
  latestPicks.mockResolvedValue(null);
  tokenSeq = 0;
  subscribe.mockResolvedValue({ kind: 'sent' });
  enrollOpen.mockResolvedValue(true);
  window.history.replaceState(null, '', '/');
});

function lastResetKey() {
  const el = dialogRoot().querySelector('[data-reset-key]');
  return el?.getAttribute('data-reset-key');
}

const FORBIDDEN = ['A taste of the email', 'Weekly:', 'Monthly:', "We'll email once", 'Three of'];

describe('AC-UB4-01 signup popup content', () => {
  beforeEach(() => mountHost());

  it('portals one dialog at the end of body with required fields only', () => {
    expect(document.querySelector('[data-nl-fold-slot]')).toBeNull();
    const portal = document.body.querySelector('[data-nl-signup-portal]');
    expect(portal).toBeTruthy();
    expect(portal).toBe(document.body.lastElementChild);
    const d = dialogRoot();
    expect(d.getAttribute('aria-labelledby')).toBeTruthy();
    const text = d.textContent ?? '';
    expect(text).toContain('Get our picks');
    expect(text).toContain('Our local picks by email. Free, no account.');
    expect(text).not.toContain('Our pick');
    for (const bad of FORBIDDEN) expect(text).not.toContain(bad);
    const rg = d.querySelector('[role=radiogroup][aria-label="How often?"]');
    expect(rg).not.toBeNull();
    expect(d.querySelectorAll('[role=radiogroup] input[type=radio]')).toHaveLength(3);
    expect(d.querySelector<HTMLInputElement>('input[type=radio][value=both]')?.checked).toBe(true);
    expect(d.textContent).toContain('Protected by Cloudflare');
  });

  it('focuses the title h2 on open', () => {
    expect(document.activeElement).toBe(dialogRoot().querySelector('h2'));
  });
});

describe('AC-UB4-02 dialog a11y and close', () => {
  beforeEach(() => mountHost());

  it('traps Tab from last focusable to first', async () => {
    const d = dialogRoot();
    const focusable = [...d.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex="-1"])')];
    const last = focusable.at(-1)!;
    last.focus();
    await act(async () => {
      d.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(focusable[0].contains(document.activeElement) || document.activeElement === focusable[0]).toBe(true);
  });

  it('Tab reaches the Turnstile challenge iframe', async () => {
    const d = dialogRoot();
    const iframe = d.querySelector<HTMLIFrameElement>('[data-turnstile-iframe]')!;
    const focusable = [
      ...d.querySelectorAll<HTMLElement>(
        'a[href],button:not([disabled]),input:not([disabled]),iframe,[tabindex]:not([tabindex="-1"])',
      ),
    ].filter((el) => el.tabIndex >= 0);
    const i = focusable.indexOf(iframe);
    expect(i).toBeGreaterThan(0);
    focusable[i - 1].focus();
    await act(async () => {
      d.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(document.activeElement).toBe(iframe);
  });

  it('does not close when pointer down starts on the panel and click lands on the backdrop', async () => {
    const d = dialogRoot();
    const inner = d.querySelector('.nl-signup-panel h2')!;
    await act(async () => {
      const down = new PointerEvent('pointerdown', { bubbles: true });
      Object.defineProperty(down, 'target', { value: inner });
      d.dispatchEvent(down);
      const up = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(up, 'target', { value: d });
      d.dispatchEvent(up);
    });
    expect(document.querySelector('[role=dialog]')).not.toBeNull();
  });

  it('traps Shift+Tab from first focusable to last', async () => {
    const d = dialogRoot();
    const focusable = [...d.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex="-1"])')];
    const first = focusable[0];
    first.focus();
    await act(async () => {
      d.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    });
    const last = focusable.at(-1)!;
    expect(last.contains(document.activeElement) || document.activeElement === last).toBe(true);
  });

  it('Esc, close button, and backdrop click close and restore html overflow', async () => {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    document.body.appendChild(trigger);
    trigger.focus();
    await act(async () => {
      root?.unmount();
    });
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(SubscribeFoldHost));
    });
    await act(async () => {
      openFold('sheet', trigger);
    });
    expect(document.documentElement.style.overflow).toBe('hidden');
    await act(async () => {
      dialogRoot().querySelector<HTMLButtonElement>('.nl-signup-close')!.click();
    });
    expect(document.querySelector('[role=dialog]')).toBeNull();
    expect(document.documentElement.style.overflow).toBe('');
    await act(async () => {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    });
    expect(document.activeElement).toBe(trigger);
    trigger.remove();

    await act(async () => {
      openFold('sheet');
    });
    await act(async () => {
      dialogRoot().dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('[role=dialog]')).toBeNull();

    await act(async () => {
      openFold('sheet');
    });
    await act(async () => {
      const d = dialogRoot();
      const down = new PointerEvent('pointerdown', { bubbles: true });
      Object.defineProperty(down, 'target', { value: d });
      d.dispatchEvent(down);
      const click = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(click, 'target', { value: d });
      d.dispatchEvent(click);
    });
    expect(document.querySelector('[role=dialog]')).toBeNull();
  });
});

describe('AC-UB-02 Turnstile on open', () => {
  beforeEach(() => mountHost());

  it('mounts Turnstile on open with interaction-only, light theme, action subscribe', () => {
    const last = turnstileProps.mock.calls.at(-1)![0] as { appearance?: string; action?: string; theme?: string };
    expect(turnstileProps).toHaveBeenCalled();
    expect(last.appearance).toBe('interaction-only');
    expect(last.action).toBe('subscribe');
    expect(last.theme).toBe('light');
  });

  it('onBeforeInteractive shows the challenge line', async () => {
    await act(async () => {
      dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile-before]')!.click();
    });
    expect(dialogRoot().textContent).toContain("One quick check, then we'll send your link.");
  });

  it('POSTs once with prefs from the radio when token is already present', async () => {
    await act(async () => {
      dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(subscribe).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledWith('you@example.test', 'tok-1', 'sheet', { weekly: true, monthly: true });
  });

  it('submit before token waits and POSTs exactly once when token arrives', async () => {
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    expect(subscribe).not.toHaveBeenCalled();
    expect(submitBtn().disabled).toBe(true);
    await act(async () => {
      dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(subscribe).toHaveBeenCalledOnce();
  });

  for (const kind of ['error', 'timeout', 'unsupported'] as const) {
    it(`Turnstile ${kind} before POST: no POST, no success, alert, remount, retry works`, async () => {
      await typeEmail('you@example.test');
      await act(async () => {
        submitBtn().click();
      });
      const callsBefore = turnstileProps.mock.calls.length;
      await act(async () => {
        dialogRoot().querySelector<HTMLButtonElement>(`[data-turnstile-${kind}]`)!.click();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(subscribe).not.toHaveBeenCalled();
      expect(dialogRoot().textContent).not.toContain('Check your email');
      expect(dialogRoot().querySelector('[role=alert]')?.textContent).toContain("couldn't check that you're human");
      expect(Number(lastResetKey())).toBeGreaterThan(Number(turnstileProps.mock.calls[callsBefore - 1]?.[0]?.resetKey ?? 0));
      await act(async () => {
        submitBtn().click();
      });
      await act(async () => {
        dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(subscribe).toHaveBeenCalledTimes(1);
    });
  }

  it('onExpire before submit: silent remount, no alert, next submit waits for new token', async () => {
    await act(async () => {
      dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile-expire]')!.click();
    });
    expect(dialogRoot().querySelector('[role=alert]')).toBeNull();
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    expect(subscribe).not.toHaveBeenCalled();
    await act(async () => {
      dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(subscribe).toHaveBeenCalledOnce();
  });

  it('expiry after POST does not undo success', async () => {
    let resolvePost!: () => void;
    subscribe.mockImplementationOnce(() => new Promise<{ kind: 'sent' }>((r) => { resolvePost = () => r({ kind: 'sent' }); }));
    await act(async () => {
      dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile-expire]')!.click();
    });
    expect(subscribe).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolvePost();
      await Promise.resolve();
    });
    expect(dialogRoot().textContent).toContain('Check your email');
  });
});

describe('AC-UB-03 errors', () => {
  beforeEach(() => mountHost());

  for (const bad of ['sam@', 'sam@example']) {
    it(`invalid email ${bad}: no POST, inline message, aria-invalid`, async () => {
      await act(async () => {
        dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
      });
      await typeEmail(bad);
      await act(async () => {
        submitBtn().click();
      });
      expect(subscribe).not.toHaveBeenCalled();
      const input = dialogRoot().querySelector<HTMLInputElement>('#nl-email')!;
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(dialogRoot().textContent).toContain('That email address looks incomplete.');
      await typeEmail('x@example.test');
      expect(input.getAttribute('aria-invalid')).toBeNull();
    });
  }

  it('fetch throwing shows network alert and keeps form', async () => {
    subscribe.mockResolvedValueOnce({ kind: 'network' });
    await act(async () => {
      dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(dialogRoot().textContent).toContain("We couldn't reach our server");
    expect(dialogRoot().textContent).not.toContain('Check your email');
    expect(dialogRoot().querySelector<HTMLInputElement>('#nl-email')!.value).toBe('you@example.test');
    expect(dialogRoot().querySelector<HTMLInputElement>('input[value=both]')!.checked).toBe(true);
  });

  for (const status of [202, 403, 413, 429, 500] as const) {
    it(`HTTP ${status} through nlSubscribe still shows Check your email`, async () => {
      subscribe.mockResolvedValueOnce({ kind: 'sent' });
      await act(async () => {
        dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
      });
      await typeEmail('you@example.test');
      await act(async () => {
        submitBtn().click();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(dialogRoot().textContent).toContain('Check your email');
    });
  }
});

describe('AC-UB4-03 success inside dialog', () => {
  beforeEach(() => mountHost());

  it('shows trimmed success copy and Done closes', async () => {
    await act(async () => {
      dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    const d = dialogRoot();
    expect(d.textContent).toContain('you@example.test');
    expect(d.textContent).toContain('Tap Confirm in that email');
    expect(d.textContent).toContain('The link works for 7 days.');
    expect(d.textContent).not.toContain('weekly picks');
    expect(document.activeElement?.id).toBe('nl-signup-success-h');
    await act(async () => {
      [...d.querySelectorAll('button')].find((b) => b.textContent?.includes('Done'))!.click();
    });
    expect(document.querySelector('[role=dialog]')).toBeNull();
  });

  it('Use a different email clears email but keeps frequency', async () => {
    await act(async () => {
      dialogRoot().querySelector<HTMLInputElement>('input[value=monthly]')!.click();
    });
    await act(async () => {
      dialogRoot().querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    const diff = [...dialogRoot().querySelectorAll('button')].find((b) => b.textContent?.includes('Use a different email'))!;
    await act(async () => {
      diff.click();
    });
    expect(dialogRoot().querySelector<HTMLInputElement>('#nl-email')!.value).toBe('');
    expect(dialogRoot().querySelector<HTMLInputElement>('input[value=monthly]')!.checked).toBe(true);
  });
});

const PREVIEW_NOTE = "Preview: sign-up isn't open yet. Only test addresses get an email.";

describe('AC-UB3-01 preview note in popup', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    enrollOpen.mockResolvedValue(true);
  });

  it('shows the preview note when enroll is closed and ?nl=preview', async () => {
    window.history.replaceState(null, '', '/?nl=preview');
    enrollOpen.mockResolvedValue(false);
    await mountHost();
    await act(async () => {
      await Promise.resolve();
    });
    expect(dialogRoot().textContent).toContain(PREVIEW_NOTE);
  });

  it('hides the preview note when enroll is open with ?nl=preview', async () => {
    window.history.replaceState(null, '', '/?nl=preview');
    enrollOpen.mockResolvedValue(true);
    await mountHost();
    await act(async () => {
      await Promise.resolve();
    });
    expect(dialogRoot().textContent).not.toContain(PREVIEW_NOTE);
  });
});

describe('AC-UB4-01 signup popup does not load live picks', () => {
  it('does not call nlLatestPicks when the popup opens', async () => {
    await mountHost();
    expect(latestPicks).not.toHaveBeenCalled();
    expect(dialogRoot().textContent ?? '').not.toMatch(/This week'?s picks/i);
  });
});