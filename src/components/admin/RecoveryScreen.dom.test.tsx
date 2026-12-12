// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { verifyFactor, finish, requestReset, signIn } = vi.hoisted(() => ({ verifyFactor: vi.fn(), finish: vi.fn(), requestReset: vi.fn(), signIn: vi.fn() }));
vi.mock('@/lib/data/adminRecovery', () => ({ verifyAdminRecoveryFactor: verifyFactor, finishAdminRecovery: finish }));
vi.mock('@/lib/data', async () => {
  const errors = await vi.importActual<typeof import('@/lib/data/errors')>('@/lib/data/errors');
  return { ...errors, adminChangePassword: vi.fn(), adminRequestPasswordReset: requestReset, adminSignIn: signIn };
});
vi.mock('@/components/ui/Turnstile', () => ({ default: ({ onToken, resetKey }: { onToken(token: string): void; resetKey: number }) => <button type="button" data-reset-key={resetKey} onClick={() => onToken('synthetic-captcha')}>Pass synthetic captcha</button> }));

import { LoginScreen, RecoveryScreen } from './AuthScreens';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  verifyFactor.mockReset().mockResolvedValue(undefined);
  finish.mockReset().mockResolvedValue(undefined);
  requestReset.mockReset().mockResolvedValue(undefined);
  signIn.mockReset().mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function change(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('RecoveryScreen', () => {
  it('shows the intended account, permits an account without MFA, and finishes with the isolated client', async () => {
    const done = vi.fn();
    await act(async () => root.render(<RecoveryScreen email="intended@example.test" factorId={null} verified={false} onVerified={vi.fn()} onDone={done} onCancel={vi.fn()} />));
    expect(host.textContent).toContain('intended@example.test');
    const inputs = host.querySelectorAll('input[type="password"]');
    await act(async () => { change(inputs[0] as HTMLInputElement, 'a-long-new-password'); change(inputs[1] as HTMLInputElement, 'a-long-new-password'); });
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(finish).toHaveBeenCalledWith('a-long-new-password');
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('requires the account’s verified authenticator before offering password entry', async () => {
    const verified = vi.fn();
    await act(async () => root.render(<RecoveryScreen email="intended@example.test" factorId="factor-a" verified={false} onVerified={verified} onDone={vi.fn()} onCancel={vi.fn()} />));
    expect(host.querySelector('input[type="password"]')).toBeNull();
    const input = host.querySelector('input[inputmode="numeric"]') as HTMLInputElement;
    await act(async () => change(input, '123456'));
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(verifyFactor).toHaveBeenCalledWith('factor-a', '123456');
    expect(verified).toHaveBeenCalledTimes(1);
  });

  it('sends one authenticator challenge for rapid repeat submits', async () => {
    let release!: () => void;
    verifyFactor.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    const cancel = vi.fn();
    await act(async () => root.render(<RecoveryScreen email="intended@example.test" factorId="factor-a" verified={false} onVerified={vi.fn()} onDone={vi.fn()} onCancel={cancel} />));
    await act(async () => change(host.querySelector('input[inputmode="numeric"]') as HTMLInputElement, '123456'));
    const form = host.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(verifyFactor).toHaveBeenCalledTimes(1);
    const cancelButton = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!;
    expect(cancelButton.disabled).toBe(true);
    await act(async () => cancelButton.click());
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => release());
  });

  it('sends one password mutation for rapid repeat submits', async () => {
    let release!: () => void;
    finish.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    const cancel = vi.fn();
    await act(async () => root.render(<RecoveryScreen email="intended@example.test" factorId={null} verified={false} onVerified={vi.fn()} onDone={vi.fn()} onCancel={cancel} />));
    const inputs = host.querySelectorAll('input[type="password"]');
    await act(async () => { change(inputs[0] as HTMLInputElement, 'a-long-new-password'); change(inputs[1] as HTMLInputElement, 'a-long-new-password'); });
    const form = host.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(finish).toHaveBeenCalledTimes(1);
    const cancelButton = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!;
    expect(cancelButton.disabled).toBe(true);
    await act(async () => cancelButton.click());
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => release());
  });
});

describe('LoginScreen reset request', () => {
  it('clears the captcha after request success and when switching forms', async () => {
    await act(async () => root.render(<LoginScreen onDone={vi.fn()} onSignUp={vi.fn()} />));
    const click = async (label: string) => {
      const button = [...host.querySelectorAll('button')].find((b) => b.textContent === label)!;
      await act(async () => button.click());
    };
    await click('Pass synthetic captcha');
    await click('Forgot password?');
    expect(host.querySelector('[data-reset-key]')?.getAttribute('data-reset-key')).toBe('1');
    const email = host.querySelector('input[type="email"]') as HTMLInputElement;
    await act(async () => change(email, 'intended@example.test'));
    await click('Pass synthetic captcha');
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(requestReset).toHaveBeenCalledWith('intended@example.test', 'synthetic-captcha');
    await click('Back to sign in');
    expect((host.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
    await click('Forgot password?');
    expect((host.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
    expect(host.querySelector('[data-reset-key]')?.getAttribute('data-reset-key')).toBe('4');
  });

  it('sends one reset email for rapid repeat submits', async () => {
    let release!: () => void;
    requestReset.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    await act(async () => root.render(<LoginScreen onDone={vi.fn()} onSignUp={vi.fn()} />));
    const forgot = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Forgot password?')!;
    await act(async () => forgot.click());
    await act(async () => change(host.querySelector('input[type="email"]') as HTMLInputElement, 'intended@example.test'));
    await act(async () => (host.querySelector('[data-reset-key]') as HTMLButtonElement).click());
    const form = host.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(requestReset).toHaveBeenCalledTimes(1);
    await act(async () => release());
  });

  it('sends one sign-in request and consumes its captcha before the gate resolves', async () => {
    let releaseGate!: () => void;
    const onDone = vi.fn(() => new Promise<void>((resolve) => { releaseGate = resolve; }));
    await act(async () => root.render(<LoginScreen onDone={onDone} onSignUp={vi.fn()} />));
    const email = host.querySelector('input[type="email"]') as HTMLInputElement;
    const password = host.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => { change(email, 'intended@example.test'); change(password, 'old-password'); });
    await act(async () => (host.querySelector('[data-reset-key]') as HTMLButtonElement).click());
    const form = host.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect((host.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => releaseGate());
  });
});
