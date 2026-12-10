// @vitest-environment happy-dom
// AC-N1-44: peek on load, confirm POST only on button click
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const peek = vi.fn();
const confirm = vi.fn();
const nextSends = vi.fn();
const latestPicks = vi.fn();
vi.mock('@/lib/data/newsletter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/data/newsletter')>();
  return {
    ...actual,
    nlManagePeek: (...a: unknown[]) => peek(...a),
    nlManageConfirm: (...a: unknown[]) => confirm(...a),
    nlNextSends: (...a: unknown[]) => nextSends(...a),
    nlLatestPicks: (...a: unknown[]) => latestPicks(...a),
  };
});
latestPicks.mockResolvedValue(null);
vi.mock('@/components/newsletter/parts', async () => {
  const actual = await vi.importActual<typeof import('@/components/newsletter/parts')>('@/components/newsletter/parts');
  return { ...actual, NewsletterShell: ({ children }: { children: React.ReactNode }) => createElement('div', null, children) };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children?: unknown }) => createElement('a', { href: p.href }, p.children as never) }));

import { resetNlLatestPicksCache } from '@/lib/data/newsletter';
import * as picksHook from './useLatestPicks';
import ConfirmApp from './ConfirmApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;

async function mount() {
  sessionStorage.setItem('nl:cred', 'c=abc');
  peek.mockResolvedValue({ ok: true, kind: 'challenge', masked: 'a•••@example.test', intent: { weekly: true, monthly: true } });
  confirm.mockResolvedValue({ ok: true, prefsToken: 'prefs-tok' });
  nextSends.mockResolvedValue({ weekly: null, monthly: null });
  latestPicks.mockResolvedValue(null);
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => { root!.render(createElement(ConfirmApp)); });
  await act(async () => { await Promise.resolve(); });
}

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
  peek.mockReset();
  confirm.mockReset();
  latestPicks.mockReset();
  resetNlLatestPicksCache();
});

describe('AC-N1-44 Confirm page', () => {
  it('renders peek before any confirm POST', async () => {
    await mount();
    expect(peek).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
    expect(box.textContent).toContain('Confirm your picks');
    expect(box.textContent).toContain('a•••@example.test');
    expect(box.textContent).toContain('Weekly picks');
    expect(box.textContent).toContain('Monthly picks');
  });

  it('posts confirm only when Confirm is clicked', async () => {
    await mount();
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(confirm).toHaveBeenCalledOnce();
    expect(box.textContent).toContain("You're in");
    expect(box.textContent).toMatch(/will go to.*a•••@example\.test/s);
  });

  it('done view shows date chip only when nlNextSends returns a weekly date', async () => {
    await mount();
    nextSends.mockResolvedValue({ weekly: '2026-12-14T02:00:00.000Z', monthly: null });
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(box.querySelector('.nl-date-chip')).not.toBeNull();
    expect(box.textContent).toContain("You're in");
  });

  it('done view uses rule-7 unsubscribe fine print', async () => {
    await mount();
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent).toContain('Unsubscribe in one click, in every email');
    expect(box.textContent).not.toContain('No account, no password');
  });

  it('weekly-only intent shows only the weekly receipt row', async () => {
    sessionStorage.setItem('nl:cred', 'c=abc');
    peek.mockResolvedValue({ ok: true, kind: 'challenge', masked: 'a•••@example.test', intent: { weekly: true, monthly: false } });
    confirm.mockResolvedValue({ ok: true, prefsToken: 'prefs-tok' });
    nextSends.mockResolvedValue({ weekly: null, monthly: null });
    latestPicks.mockResolvedValue(null);
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    await act(async () => { root!.render(createElement(ConfirmApp)); });
    await act(async () => { await Promise.resolve(); });
    expect(box.textContent).toContain('Weekly picks');
    expect(box.textContent).not.toContain('Monthly picks');
  });

  it('done view omits the date chip when nlNextSends is all null', async () => {
    await mount();
    nextSends.mockResolvedValue({ weekly: null, monthly: null });
    await act(async () => { box.querySelector<HTMLButtonElement>('.btn.primary')!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(box.querySelector('.nl-date-chip')).toBeNull();
    expect(box.textContent).toContain("You're in");
  });

  it('AC-UB2-06 done view shows two live picks with From this week email when nlLatestPicks returns data', async () => {
    resetNlLatestPicksCache();
    const live = {
      periodStart: '2026-12-07',
      periodEnd: '2026-12-14',
      picks: [
        {
          slug: 'pick-one-abc123',
          title: 'Pick One',
          startsAt: '2026-12-09T01:00:00.000Z',
          endsAt: null,
          allDay: false,
          timeKnown: true,
          venue: 'Hall',
          town: 'Truckee',
          free: false,
        },
        {
          slug: 'pick-two-def456',
          title: 'Pick Two',
          startsAt: '2026-12-10T02:00:00.000Z',
          endsAt: null,
          allDay: false,
          timeKnown: true,
          venue: 'Pub',
          town: 'Truckee',
          free: false,
        },
        {
          slug: 'pick-three-ghi789',
          title: 'Pick Three',
          startsAt: '2026-12-11T03:00:00.000Z',
          endsAt: null,
          allDay: false,
          timeKnown: true,
          venue: 'Deck',
          town: 'Truckee',
          free: false,
        },
      ],
    };
    vi.spyOn(picksHook, 'useLatestPicks').mockReturnValue(live);
    await mount();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('.btn.primary')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(box.textContent).toContain('From this week');
    expect(box.querySelectorAll('.nl-confirmed-picks .nl-pick')).toHaveLength(2);
    vi.mocked(picksHook.useLatestPicks).mockRestore();
  });

  it('links to plain /newsletter/manage/ without a token in the URL', async () => {
    await mount();
    await act(async () => {
      for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
    });
    expect(box.textContent).toContain('Confirm your picks');
    const confirmBtn = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Confirm')!;
    await act(async () => { confirmBtn.click(); });
    await act(async () => { await Promise.resolve(); });
    const link = [...box.querySelectorAll<HTMLAnchorElement>('a')].find((a) =>
      a.textContent?.includes('Change what I get'),
    )!;
    expect(link.getAttribute('href')).toBe('/newsletter/manage/');
    expect(link.getAttribute('href')).not.toMatch(/[#?]t=/);
  });
});