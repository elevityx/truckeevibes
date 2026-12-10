// @vitest-environment happy-dom
// AC-N1-43, AC-N1-44 (subscribe: no POST until Turnstile completes)
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const subscribe = vi.fn().mockResolvedValue(undefined);
vi.mock('@/lib/data/newsletter', () => ({
  nlSubscribe: (...args: unknown[]) => subscribe(...args),
}));
vi.mock('@/components/ui/Sheet', () => ({
  default: ({ children }: { children: React.ReactNode }) => createElement('div', { 'data-sheet': true }, children),
}));
const turnstileProps = vi.fn();
vi.mock('@/components/ui/Turnstile', () => ({
  default: (p: { onToken(t: string): void; onError?(): void; onExpire?(): void; onTimeout?(): void; onUnsupported?(): void }) => {
    turnstileProps(p);
    return createElement('div', null,
      createElement('button', { type: 'button', onClick: () => p.onToken('tok'), 'data-turnstile': true }, 'turnstile'),
      createElement('button', { type: 'button', onClick: () => p.onError?.(), 'data-turnstile-error': true }, 'ts-error'),
      createElement('button', { type: 'button', onClick: () => p.onExpire?.(), 'data-turnstile-expire': true }, 'ts-expire'),
      createElement('button', { type: 'button', onClick: () => p.onTimeout?.(), 'data-turnstile-timeout': true }, 'ts-timeout'),
      createElement('button', { type: 'button', onClick: () => p.onUnsupported?.(), 'data-turnstile-unsupported': true }, 'ts-unsupported'),
    );
  },
}));

import SubscribeSheet from './SubscribeSheet';
import './newsletter.css';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

if (!document.getElementById('nl-sheet-field-style')) {
  const s = document.createElement('style');
  s.id = 'nl-sheet-field-style';
  s.textContent =
    '.nl-sb .field{width:100%;min-height:46px;border:1.5px solid #7e7a6f;color:#182420;background:#fff}';
  document.head.appendChild(s);
}

let root: Root | null = null;
let box: HTMLElement;

async function mount(source: 'sheet' | 'footer' | 'banner' = 'sheet') {
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => {
    root!.render(createElement(SubscribeSheet, { source, onClose: () => {} }));
  });
}

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
  subscribe.mockClear();
  turnstileProps.mockClear();
});

describe('AC-N1-43 Subscribe sheet copy and toggles', () => {
  beforeEach(() => mount());

  it('shows §4.7 copy and exactly two email toggles inside More options', async () => {
    const text = box.textContent ?? '';
    expect(text).toContain('Free · email only');
    expect(text).toContain('Get our picks by email');
    expect(text).toContain('picked by a local');
    expect(text).toContain('More options (optional)');
    const details = box.querySelector('details')!;
    expect(details.textContent).toContain('Weekly picks');
    expect(details.textContent).toContain('Monthly picks');
    expect(details.textContent).not.toContain('Weekend');
    expect(details.textContent).not.toContain('Towns');
    expect(box.querySelectorAll('details input[type=checkbox]')).toHaveLength(2);
  });

  it('shows Check your email after subscribe attempt', async () => {
    const email = box.querySelector<HTMLInputElement>('#nl-email')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(email, 'you@example.test');
      email.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    await act(async () => { box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click(); });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(box.textContent).toContain('Check your email');
  });

  it('sends Weekly/Monthly toggles, not a separate curated override', async () => {
    await mount();
    const details = box.querySelector('details')!;
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event('toggle', { bubbles: true }));
    });
    const curated = box.querySelector<HTMLInputElement>('label.choice input')!;
    await act(async () => { curated.click(); });
    const email = box.querySelector<HTMLInputElement>('#nl-email')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(email, 'you@example.test');
      email.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    await act(async () => { box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(subscribe).toHaveBeenCalledWith(
      'you@example.test',
      'tok',
      'sheet',
      { weekly: false, monthly: false },
    );
  });

  it('styles the email field (.nl-sb .field)', () => {
    const input = box.querySelector<HTMLInputElement>('#nl-email')!;
    expect(input.classList.contains('field')).toBe(true);
    const border = getComputedStyle(input).borderTopWidth;
    expect(Number.parseFloat(border)).toBeGreaterThan(0);
    expect(getComputedStyle(input).color).not.toBe('');
  });

  for (const status of [403, 413, 500] as const) {
    it(`shows Check your email after subscribe HTTP ${status}`, async () => {
      subscribe.mockRejectedValueOnce(Object.assign(new Error('network'), { status }));
      await mount();
      const email = box.querySelector<HTMLInputElement>('#nl-email')!;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => {
        setValue.call(email, 'you@example.test');
        email.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
      await act(async () => { box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(box.textContent).toContain('Check your email');
    });
  }
});

describe('AC-N1-44 subscribe does not POST before Turnstile', () => {
  it('does not call nlSubscribe until the token is returned', async () => {
    await mount();
    const email = box.querySelector<HTMLInputElement>('#nl-email')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(email, 'you@example.test');
      email.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    expect(subscribe).not.toHaveBeenCalled();
    await act(async () => { box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click(); });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(subscribe).toHaveBeenCalledOnce();
  });
});

describe('Amendment N1d-2 #7: one POST per submit', () => {
  it('a toggle change while sending does not send a second POST', async () => {
    let release: () => void = () => {};
    subscribe.mockImplementationOnce(() => new Promise<void>((r) => { release = r; }));
    await mount();
    const email = box.querySelector<HTMLInputElement>('#nl-email')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(email, 'you@example.test');
      email.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    await act(async () => { box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(subscribe).toHaveBeenCalledTimes(1);
    const monthly = box.querySelector<HTMLInputElement>('#nl-sheet-monthly')!;
    expect(monthly.disabled || monthly.closest('fieldset')?.disabled).toBe(true);
    await act(async () => { monthly.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenLastCalledWith('you@example.test', 'tok', 'sheet', { weekly: true, monthly: true });
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); });
    expect(box.textContent).toContain('Check your email');
  });
});

// Owner 2026-12-09: the rehearsal sheet showed "Check your email" although no request was sent. A Turnstile failure must
// never look like success, and the check runs invisibly unless Cloudflare needs a click.
describe('Turnstile failure is visible and retryable; the check is invisible by default', () => {
  async function typeAndSubmit() {
    const email = box.querySelector<HTMLInputElement>('#nl-email')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(email, 'you@example.test');
      email.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { box.querySelector<HTMLButtonElement>('button[type=submit]')!.click(); });
  }

  it('renders Turnstile interaction-only with action subscribe', async () => {
    await mount();
    await typeAndSubmit();
    const last = turnstileProps.mock.calls.at(-1)![0] as { appearance?: string; action?: string };
    expect(last.appearance).toBe('interaction-only');
    expect(last.action).toBe('subscribe');
  });

  for (const kind of ['error', 'expire', 'timeout', 'unsupported'] as const) {
    it(`Turnstile ${kind}: no POST, no "Check your email", an alert, and Subscribe works again`, async () => {
      await mount();
      await typeAndSubmit();
      await act(async () => { box.querySelector<HTMLButtonElement>(`[data-turnstile-${kind}]`)!.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(subscribe).not.toHaveBeenCalled();
      expect(box.textContent).not.toContain('Check your email');
      const alert = box.querySelector('[role=alert]');
      expect(alert?.textContent).toContain("couldn't check that you're human");
      const submit = box.querySelector<HTMLButtonElement>('button[type=submit]')!;
      expect(submit.disabled).toBe(false);
      expect(box.querySelector<HTMLFieldSetElement>('fieldset')!.disabled).toBe(false);
      // retry
      await act(async () => { submit.click(); });
      expect(box.querySelector('[role=alert]')).toBeNull();
      await act(async () => { box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(subscribe).toHaveBeenCalledTimes(1);
      expect(box.textContent).toContain('Check your email');
    });
  }

  it('a Turnstile expiry after the token was used does not undo the sent request', async () => {
    let resolvePost!: () => void;
    subscribe.mockImplementationOnce(() => new Promise<void>((r) => { resolvePost = r; }));
    await mount();
    await typeAndSubmit();
    await act(async () => { box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click(); });
    // The POST is still in flight, so the widget is still mounted: the expiry really fires.
    const expire = box.querySelector<HTMLButtonElement>('[data-turnstile-expire]');
    expect(expire).not.toBeNull();
    await act(async () => { expire!.click(); });
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(box.querySelector('[role=alert]')).toBeNull();
    expect(box.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true);
    expect(box.querySelector<HTMLFieldSetElement>('fieldset')!.disabled).toBe(true);
    await act(async () => { resolvePost(); await new Promise((r) => setTimeout(r, 0)); });
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(box.textContent).toContain('Check your email');
  });
});
