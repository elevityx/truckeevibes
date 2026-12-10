// @vitest-environment happy-dom
// §16.21 AC-UB-01 … AC-UB-04 (+ #228 Turnstile cases, carried from SubscribeSheet.dom.test.ts)
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const subscribe = vi.fn();
const enrollOpen = vi.fn().mockResolvedValue(true);
vi.mock('@/lib/data/newsletter', () => ({
  nlSubscribe: (...args: unknown[]) => subscribe(...args),
  nlLatestPicks: vi.fn().mockResolvedValue(null),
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
    );
  },
}));

import SubscribeFold from './SubscribeFold';
import './newsletter.css';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;
let slot: HTMLElement;

async function mount(source: 'sheet' | 'footer' | 'banner' = 'sheet') {
  slot = document.createElement('div');
  slot.setAttribute('data-nl-fold-slot', '');
  document.body.appendChild(slot);
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => {
    root!.render(createElement(SubscribeFold, { source, onClose: () => {} }));
  });
}

function submitBtn() {
  return box.querySelector<HTMLButtonElement>('button[type=submit]') ?? box.querySelector<HTMLButtonElement>('.nl-fold .btn.primary')!;
}

async function typeEmail(value: string) {
  const email = box.querySelector<HTMLInputElement>('#nl-email')!;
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
  box?.remove();
  slot?.remove();
  subscribe.mockReset();
  turnstileProps.mockReset();
  tokenSeq = 0;
  subscribe.mockResolvedValue({ kind: 'sent' });
});

function lastResetKey() {
  const el = box.querySelector('[data-reset-key]');
  return el?.getAttribute('data-reset-key');
}

describe('AC-UB-01 fold copy and frequency', () => {
  beforeEach(() => mount());

  it('focuses the fold h2 on open', async () => {
    expect(document.activeElement).toBe(box.querySelector('h2'));
  });

  it('shows §16.21 rule-3 copy, radiogroup Both default, no Our pick', () => {
    const text = box.textContent ?? '';
    expect(text).toContain('From the list to your inbox');
    expect(text).toContain('Get our picks');
    expect(text).toContain('A few good local plans.');
    expect(text).toContain('A recent week, around here.');
    expect(text).not.toContain('Our pick');
    const rg = box.querySelector('[role=radiogroup][aria-label="How often?"]');
    expect(rg).not.toBeNull();
    const radios = box.querySelectorAll('[role=radiogroup] input[type=radio]');
    expect(radios).toHaveLength(3);
    const both = box.querySelector<HTMLInputElement>('input[type=radio][value=both]');
    expect(both?.checked).toBe(true);
    expect(text).not.toContain('Weekend');
    expect(text).not.toContain('Towns');
  });
});

describe('AC-UB-02 Turnstile on open', () => {
  beforeEach(() => mount());

  it('mounts Turnstile on open with interaction-only, light theme, action subscribe', () => {
    const last = turnstileProps.mock.calls.at(-1)![0] as { appearance?: string; action?: string; theme?: string };
    expect(turnstileProps).toHaveBeenCalled();
    expect(last.appearance).toBe('interaction-only');
    expect(last.action).toBe('subscribe');
    expect(last.theme).toBe('light');
  });

  it('onBeforeInteractive shows the challenge line', async () => {
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile-before]')!.click();
    });
    expect(box.textContent).toContain("One quick check, then we'll send your link.");
  });

  it('POSTs once with prefs from the radio when token is already present', async () => {
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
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
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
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
        box.querySelector<HTMLButtonElement>(`[data-turnstile-${kind}]`)!.click();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(subscribe).not.toHaveBeenCalled();
      expect(box.textContent).not.toContain('Check your email');
      expect(box.querySelector('[role=alert]')?.textContent).toContain("couldn't check that you're human");
      expect(Number(lastResetKey())).toBeGreaterThan(Number(turnstileProps.mock.calls[callsBefore - 1]?.[0]?.resetKey ?? 0));
      await act(async () => {
        submitBtn().click();
      });
      await act(async () => {
        box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(subscribe).toHaveBeenCalledTimes(1);
    });
  }

  it('onExpire before submit: silent remount, no alert, next submit waits for new token', async () => {
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile-expire]')!.click();
    });
    expect(box.querySelector('[role=alert]')).toBeNull();
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    expect(subscribe).not.toHaveBeenCalled();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(subscribe).toHaveBeenCalledOnce();
  });

  it('idle unsupported twice does not bump resetKey; submit bumps once', async () => {
    const start = lastResetKey();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile-unsupported]')!.click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile-unsupported]')!.click();
    });
    expect(lastResetKey()).toBe(start);
    expect(box.querySelector('[role=alert]')?.textContent).toContain("couldn't check that you're human");
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    expect(Number(lastResetKey())).toBeGreaterThan(Number(start ?? 0));
  });

  it('each later POST uses a new Turnstile token', async () => {
    subscribe.mockResolvedValue({ kind: 'network' });
    await typeEmail('you@example.test');
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    subscribe.mockResolvedValue({ kind: 'sent' });
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(subscribe.mock.calls[0]?.[1]).toBe('tok-1');
    expect(subscribe.mock.calls[1]?.[1]).toBe('tok-2');
  });

  it('email and frequency stay editable while waiting for a token', async () => {
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    const email = box.querySelector<HTMLInputElement>('#nl-email')!;
    expect(email.disabled).toBe(false);
    expect(box.querySelector<HTMLInputElement>('input[value=monthly]')!.disabled).toBe(false);
  });

  it('a second submit while waiting does not double POST', async () => {
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(subscribe).toHaveBeenCalledOnce();
  });

  it('two submits before token do not remount Turnstile; one POST when token arrives', async () => {
    const startKey = lastResetKey();
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    expect(lastResetKey()).toBe(startKey);
    await act(async () => {
      submitBtn().click();
    });
    expect(lastResetKey()).toBe(startKey);
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(subscribe).toHaveBeenCalledOnce();
  });

  it('invalid email when the token arrives: inline error, no POST', async () => {
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    await typeEmail('sam@');
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(subscribe).not.toHaveBeenCalled();
    expect(box.querySelector<HTMLInputElement>('#nl-email')?.getAttribute('aria-invalid')).toBe('true');
    expect(box.textContent).toContain('That email address looks incomplete.');
  });

  it('expiry after POST does not undo success', async () => {
    let resolvePost!: () => void;
    subscribe.mockImplementationOnce(() => new Promise<{ kind: 'sent' }>((r) => { resolvePost = () => r({ kind: 'sent' }); }));
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile-expire]')!.click();
    });
    expect(subscribe).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolvePost();
      await Promise.resolve();
    });
    expect(box.textContent).toContain('Check your email');
  });
});

describe('AC-UB-03 errors', () => {
  beforeEach(() => mount());

  for (const bad of ['sam@', 'sam@example']) {
    it(`invalid email ${bad}: no POST, inline message, aria-invalid`, async () => {
      await act(async () => {
        box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
      });
      await typeEmail(bad);
      await act(async () => {
        submitBtn().click();
      });
      expect(subscribe).not.toHaveBeenCalled();
      const input = box.querySelector<HTMLInputElement>('#nl-email')!;
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(box.textContent).toContain('That email address looks incomplete.');
      await typeEmail('x@example.test');
      expect(input.getAttribute('aria-invalid')).toBeNull();
    });
  }

  it('invalid email focuses the email field', async () => {
    await typeEmail('sam@');
    await act(async () => {
      submitBtn().click();
    });
    expect(document.activeElement).toBe(box.querySelector('#nl-email'));
  });

  it('fetch throwing shows network alert and keeps form', async () => {
    subscribe.mockResolvedValueOnce({ kind: 'network' });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(box.textContent).toContain("We couldn't reach our server");
    expect(box.textContent).not.toContain('Check your email');
    expect(box.querySelector<HTMLInputElement>('#nl-email')!.value).toBe('you@example.test');
    expect(box.querySelector<HTMLInputElement>('input[value=both]')!.checked).toBe(true);
  });

  for (const status of [202, 403, 413, 429, 500] as const) {
    it(`HTTP ${status} through nlSubscribe still shows Check your email`, async () => {
      subscribe.mockResolvedValueOnce({ kind: 'sent' });
      await act(async () => {
        box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
      });
      await typeEmail('you@example.test');
      await act(async () => {
        submitBtn().click();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(box.textContent).toContain('Check your email');
    });
  }
});

describe('AC-UB-04 success', () => {
  beforeEach(() => mount());

  it('shows typed address, frequency wording, and 7-day link copy', async () => {
    await act(async () => {
      box.querySelector<HTMLInputElement>('input[value=weekly]')!.click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(box.textContent).toContain('you@example.test');
    expect(box.textContent).toContain('weekly picks');
    expect(box.textContent).toContain('The link works for 7 days.');
    expect(document.activeElement?.id).toBe('nl-fold-success-h');
  });

  it('Use a different email clears email but keeps frequency', async () => {
    await act(async () => {
      box.querySelector<HTMLInputElement>('input[value=monthly]')!.click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await typeEmail('you@example.test');
    await act(async () => {
      submitBtn().click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    const diff = [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('Use a different email'))!;
    await act(async () => {
      diff.click();
    });
    expect(box.querySelector<HTMLInputElement>('#nl-email')!.value).toBe('');
    expect(box.querySelector<HTMLInputElement>('input[value=monthly]')!.checked).toBe(true);
  });
});

describe('AC-UB-01 fold Escape and narrow preview', () => {
  it('Escape outside the fold does not call onClose', async () => {
    const onClose = vi.fn();
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => {
      root!.render(createElement(SubscribeFold, { source: 'sheet', onClose }));
    });
    const outside = document.createElement('input');
    document.body.appendChild(outside);
    outside.focus();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
    outside.remove();
  });

  it('below 1024px shows only From a recent email teaser, not three-of-seven copy', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((q: string) => ({
        matches: q.includes('1023'),
        addEventListener: () => {},
        removeEventListener: () => {},
      })),
    );
    await mount();
    expect(box.textContent).toContain('From a recent email');
    expect(box.querySelectorAll('.nl-pick')).toHaveLength(1);
    vi.unstubAllGlobals();
  });
});

const PREVIEW_NOTE = "Preview: sign-up isn't open yet. Only test addresses get an email.";

describe('AC-UB3-01 preview note in fold', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    enrollOpen.mockResolvedValue(true);
  });

  it('shows the preview note when enroll is closed and ?nl=preview', async () => {
    window.history.replaceState(null, '', '/?nl=preview');
    enrollOpen.mockResolvedValue(false);
    await mount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(box.textContent).toContain(PREVIEW_NOTE);
  });

  it('hides the preview note when enroll is open with ?nl=preview', async () => {
    window.history.replaceState(null, '', '/?nl=preview');
    enrollOpen.mockResolvedValue(true);
    await mount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(box.textContent).not.toContain(PREVIEW_NOTE);
  });

  it('hides the preview note without preview param', async () => {
    enrollOpen.mockResolvedValue(false);
    await mount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(box.textContent).not.toContain(PREVIEW_NOTE);
  });
});