// @vitest-environment happy-dom
// Amendment N1d-2 #3: Confirm through the real data layer with the exact stored/returned challenge shape.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/config/public-env', () => ({
  publicEnv: { supabaseUrl: 'https://example.supabase.co', supabaseKey: 'pk', turnstileSiteKey: '', siteUrl: 'https://truckeevibes.com' },
  supabaseConfigured: () => true,
}));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ rpc }) }));
vi.mock('@/components/newsletter/parts', async () => {
  const actual = await vi.importActual<typeof import('@/components/newsletter/parts')>('@/components/newsletter/parts');
  return { ...actual, NewsletterShell: ({ children }: { children: React.ReactNode }) => createElement('div', null, children) };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children?: unknown }) => createElement('a', { href: p.href }, p.children as never) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));

import ConfirmApp from './ConfirmApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
  vi.unstubAllGlobals();
  rpc.mockReset();
});

const json = (body: unknown) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body });

async function settle() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  });
}

for (const [prefs, labels] of [
  [{ weekly: false, monthly: true }, ['Monthly picks']],
  [{ weekly: true, monthly: false }, ['Weekly picks']],
  [{ weekly: true, monthly: true }, ['Weekly picks', 'Monthly picks']],
] as const) {
  it(`peek intent {"kind":"subscribe","prefs":${JSON.stringify(prefs)}} auto-confirms without ready rows`, async () => {
    sessionStorage.setItem('nl:cred', 'c=abc');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ ok: true, masked: 'a•••@example.test', intent: { kind: 'subscribe', prefs } }))
      .mockResolvedValueOnce(json({ ok: true, prefs_token: 'prefs-tok' }));
    vi.stubGlobal('fetch', fetchMock);
    rpc.mockResolvedValue({ data: { weekly: null, monthly: null }, error: null });
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(ConfirmApp)); });
    await settle();
    for (const label of labels) expect(box.textContent).not.toContain(label);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
}

it('monthly-only challenge auto-confirms and stores the prefs token', async () => {
  sessionStorage.setItem('nl:cred', 'c=abc');
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(json({ ok: true, masked: 'a•••@example.test', intent: { kind: 'subscribe', prefs: { weekly: false, monthly: true } } }))
    .mockResolvedValueOnce(json({ ok: true, prefs_token: 'prefs-tok' }));
  vi.stubGlobal('fetch', fetchMock);
  rpc.mockResolvedValue({ data: { weekly: null, monthly: null }, error: null });
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => { root!.render(createElement(ConfirmApp)); });
  await settle();
  expect(box.textContent).not.toContain('Confirm your picks');
  expect(sessionStorage.getItem('nl:cred')).toBe('t=prefs-tok');
  expect(sessionStorage.getItem('nl:just-confirmed')).toBe('1');
});
