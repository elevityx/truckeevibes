// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { enrollOpen, subscribe, env } = vi.hoisted(() => ({
  enrollOpen: vi.fn<() => Promise<boolean>>(),
  subscribe: vi.fn(),
  env: { siteUrl: 'https://truckeevibes.com' },
}));

vi.mock('@/lib/data/newsletter', () => ({ nlEnrollOpen: enrollOpen, nlSubscribe: subscribe }));
vi.mock('@/config/public-env', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/config/public-env')>(),
  publicEnv: env,
}));
vi.mock('@/components/ui/Turnstile', () => ({
  default: ({ onToken }: { onToken(token: string): void }) => createElement('button', {
    type: 'button',
    'data-turnstile': true,
    onClick: () => onToken('test-token'),
  }),
}));

import { resetNlPreviewSession } from '@/components/newsletter/nlPreview';
import NewsletterPage from './page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  enrollOpen.mockReset().mockResolvedValue(true);
  subscribe.mockReset().mockResolvedValue({ kind: 'sent' });
  env.siteUrl = 'https://truckeevibes.com';
  window.history.replaceState(null, '', '/newsletter/');
  resetNlPreviewSession();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.querySelector('[data-nl-signup-portal]')?.remove();
});

async function mount() {
  await act(async () => root.render(createElement(NewsletterPage)));
}

function submitButton() {
  return host.querySelector<HTMLButtonElement>('main button[type=submit]')!;
}

describe('/newsletter/ signup', () => {
  it('uses an inline heading and sends Weekly prefs by default through the existing endpoint', async () => {
    await mount();
    const main = host.querySelector('main')!;
    expect(main.querySelector('h1')?.textContent).toBe('Get our picks');
    expect(main.querySelectorAll('input[type=radio]')).toHaveLength(3);
    expect(main.querySelector<HTMLInputElement>('input[value=weekly]')?.checked).toBe(true);
    expect(main.querySelector('.nl-signup-close')).toBeNull();
    expect(submitButton().textContent).toContain('Send my confirmation link');

    const email = main.querySelector<HTMLInputElement>('input[type=email]')!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(email, 'synthetic@example.test');
      email.dispatchEvent(new Event('input', { bubbles: true }));
      main.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await act(async () => submitButton().click());
    expect(subscribe).toHaveBeenCalledExactlyOnceWith('synthetic@example.test', 'test-token', 'sheet', { weekly: true, monthly: false });
    expect(main.querySelector('h1')?.textContent).toBe('Check your email');
    expect(document.activeElement).toBe(main.querySelector('h1'));
  });

  it('keeps the form absent while checking and after a closed response', async () => {
    let finishCheck!: (open: boolean) => void;
    enrollOpen.mockReturnValue(new Promise((resolve) => { finishCheck = resolve; }));
    await mount();
    expect(host.querySelector('main [role=status]')?.textContent).toBe('Checking sign-up availability…');
    expect(host.querySelector('main form')).toBeNull();
    await act(async () => finishCheck(false));
    expect(host.querySelector('main [role=status]')?.textContent).toBe('Newsletter sign-up is currently closed.');
    expect(host.querySelector('main form')).toBeNull();
  });

  it('treats a rejected enrollment check as closed', async () => {
    enrollOpen.mockRejectedValue(new Error('offline'));
    await mount();
    expect(host.querySelector('main [role=status]')?.textContent).toBe('Newsletter sign-up is currently closed.');
    expect(host.querySelector('main form')).toBeNull();
  });

  it('shows one preview form inline and omits the footer signup action', async () => {
    window.history.replaceState(null, '', '/newsletter/?nl=preview');
    enrollOpen.mockResolvedValue(false);
    await mount();
    expect(host.querySelector('main .nl-preview-note')?.textContent).toContain('Only test addresses get an email');
    expect(document.querySelector('[role=dialog]')).toBeNull();
    expect(document.querySelectorAll('form')).toHaveLength(1);
    expect(document.querySelectorAll('[data-turnstile]')).toHaveLength(1);
    expect(host.querySelector('footer button.nl-entry')).toBeNull();
  });

  it('allows frequency picks on staging and blocks the email POST and human check', async () => {
    env.siteUrl = 'https://staging.truckeevibes.com';
    await mount();
    const form = host.querySelector('main form')!;
    await act(async () => form.querySelector<HTMLInputElement>('input[value=monthly]')!.click());
    expect(form.querySelector<HTMLInputElement>('input[value=monthly]')?.checked).toBe(true);
    expect(form.textContent).toContain('Staging preview. Confirmation emails are turned off here.');
    expect(submitButton().disabled).toBe(true);
    expect(form.querySelector('[data-turnstile]')).toBeNull();
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(subscribe).not.toHaveBeenCalled();
  });
});
