// @vitest-environment happy-dom
// §16.22 AC-UB2-06 / AC-UB2-07 (fold live picks + frequency spacing)
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const subscribe = vi.fn();
const latestPicks = vi.fn();
vi.mock('@/lib/data/newsletter', () => ({
  nlSubscribe: (...args: unknown[]) => subscribe(...args),
  nlLatestPicks: (...args: unknown[]) => latestPicks(...args),
}));
vi.mock('@/components/ui/Turnstile', () => ({
  default: (p: { onToken(t: string): void }) =>
    createElement('button', { type: 'button', 'data-turnstile': true, onClick: () => p.onToken('tok-1') }),
}));

import SubscribeFold from './SubscribeFold';
import './newsletter.css';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;

async function mount() {
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => {
    root!.render(createElement(SubscribeFold, { source: 'sheet', onClose: () => {}, openPulse: 1 }));
  });
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  box?.remove();
  subscribe.mockReset();
  latestPicks.mockReset();
  subscribe.mockResolvedValue({ kind: 'sent' });
  latestPicks.mockResolvedValue(null);
  vi.unstubAllGlobals();
});

describe('AC-UB2-06 live picks in signup card', () => {
  it('null RPC keeps the static Dec 7–13 sample', async () => {
    latestPicks.mockResolvedValue(null);
    await mount();
    expect(box.textContent).toContain('A recent week, around here.');
    expect(box.textContent).toContain('Mon Dec 7 – Sun Dec 13');
  });

  it('valid data replaces sample with this week copy and linked titles', async () => {
    latestPicks.mockResolvedValue({
      periodStart: '2026-12-07',
      periodEnd: '2026-12-14',
      picks: [
        {
          slug: 'craft-night-abc123',
          title: 'Live craft night',
          startsAt: '2026-12-09T01:00:00.000Z',
          endsAt: null,
          allDay: false,
          timeKnown: true,
          venue: 'Truckee Library',
          town: 'Truckee',
          free: false,
        },
        {
          slug: 'film-fest-def456',
          title: 'Film fest',
          startsAt: '2026-12-10T02:00:00.000Z',
          endsAt: null,
          allDay: false,
          timeKnown: true,
          venue: 'Casino',
          town: 'Crystal Bay',
          free: true,
        },
        {
          slug: 'open-mic-ghi789',
          title: 'Open mic',
          startsAt: '2026-12-10T02:00:00.000Z',
          endsAt: null,
          allDay: false,
          timeKnown: true,
          venue: 'Pub',
          town: 'Truckee',
          free: true,
        },
        {
          slug: 'snow-day-jkl012',
          title: 'Snow day',
          startsAt: '2026-12-11T20:15:00.000Z',
          endsAt: null,
          allDay: false,
          timeKnown: true,
          venue: 'Snowplay',
          town: 'Truckee',
          free: false,
        },
        {
          slug: 'yoga-mno345',
          title: 'Morning yoga',
          startsAt: '2026-12-12T16:00:00.000Z',
          endsAt: null,
          allDay: false,
          timeKnown: true,
          venue: 'Studio',
          town: 'Truckee',
          free: false,
        },
        {
          slug: 'brunch-pqr678',
          title: 'Sunday brunch',
          startsAt: '2026-12-13T17:00:00.000Z',
          endsAt: null,
          allDay: false,
          timeKnown: true,
          venue: 'Cafe',
          town: 'Truckee',
          free: false,
        },
      ],
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T20:00:00Z'));
    await mount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(box.textContent).toContain("This week's picks.");
    expect(box.textContent).not.toContain('A recent week, around here.');
    const links = [...box.querySelectorAll('.nl-fold-sample a[href^="/?e="]')];
    expect(links.length).toBeGreaterThanOrEqual(3);
    expect(links[0]?.getAttribute('href')).toBe('/?e=craft-night-abc123');
    const freeMarks = box.querySelectorAll('.nl-pick-free');
    expect(freeMarks.length).toBe(2);
    vi.useRealTimers();
  });

  it('success column shows picks 4–5 from live data after signup (not the static sample)', async () => {
    const fivePicks = [
      {
        slug: 'craft-night-abc123',
        title: 'Live craft night',
        startsAt: '2026-12-09T01:00:00.000Z',
        endsAt: null,
        allDay: false,
        timeKnown: true,
        venue: 'Truckee Library',
        town: 'Truckee',
        free: false,
      },
      {
        slug: 'film-fest-def456',
        title: 'Film fest',
        startsAt: '2026-12-10T02:00:00.000Z',
        endsAt: null,
        allDay: false,
        timeKnown: true,
        venue: 'Casino',
        town: 'Crystal Bay',
        free: true,
      },
      {
        slug: 'open-mic-ghi789',
        title: 'Open mic',
        startsAt: '2026-12-10T02:00:00.000Z',
        endsAt: null,
        allDay: false,
        timeKnown: true,
        venue: 'Pub',
        town: 'Truckee',
        free: true,
      },
      {
        slug: 'snow-day-jkl012',
        title: 'Snow day',
        startsAt: '2026-12-11T20:15:00.000Z',
        endsAt: null,
        allDay: false,
        timeKnown: true,
        venue: 'Snowplay',
        town: 'Truckee',
        free: false,
      },
      {
        slug: 'yoga-mno345',
        title: 'Morning yoga',
        startsAt: '2026-12-12T16:00:00.000Z',
        endsAt: null,
        allDay: false,
        timeKnown: true,
        venue: 'Studio',
        town: 'Truckee',
        free: false,
      },
    ];
    latestPicks.mockResolvedValue({
      periodStart: '2026-12-07',
      periodEnd: '2026-12-14',
      picks: fivePicks,
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T20:00:00Z'));
    await mount();
    subscribe.mockResolvedValue({ kind: 'sent' });
    const email = box.querySelector<HTMLInputElement>('#nl-email')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(email, 'you@example.test');
      email.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-turnstile]')!.click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(box.textContent).not.toContain('All times Pacific');
    expect(box.textContent).toContain('Snow day');
    expect(box.textContent).toContain('Morning yoga');
    expect(box.textContent).toContain('Truckee & North Lake Tahoe');
    vi.useRealTimers();
  });
});
