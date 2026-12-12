// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { verifyFactor, finish } = vi.hoisted(() => ({ verifyFactor: vi.fn(), finish: vi.fn() }));
vi.mock('@/lib/data/adminRecovery', () => ({ verifyAdminRecoveryFactor: verifyFactor, finishAdminRecovery: finish }));
vi.mock('@/lib/data', async () => {
  const errors = await vi.importActual<typeof import('@/lib/data/errors')>('@/lib/data/errors');
  return { ...errors, adminChangePassword: vi.fn() };
});
vi.mock('@/components/ui/Turnstile', () => ({ default: () => null }));

import { RecoveryScreen } from './AuthScreens';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  verifyFactor.mockReset().mockResolvedValue(undefined);
  finish.mockReset().mockResolvedValue(undefined);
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
});
