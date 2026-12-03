// @vitest-environment happy-dom
// AC-SEO-S4-02: plain vs modified clicks on event rows.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VibeEvent } from '@/lib/data/types';
import { EventRow } from './EventRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TZ = 'America/Los_Angeles';
const base = {
  id: 'row-id-1',
  slug: 'example-event-42',
  title: 'Example Event',
  summary: '',
  startsAt: '2026-10-16T01:00:00Z',
  endsAt: null,
  allDay: false,
  startDate: null,
  endDate: null,
  timeKnown: true,
  venue: 'Example Venue',
  address: null,
  town: 'Truckee',
  area: 'truckee',
  lat: null,
  lng: null,
  categories: ['music'],
  priceKind: 'unknown',
  priceMin: null,
  priceMax: null,
  age: 'unknown',
  featured: false,
  url: null,
  ticketUrl: null,
  sources: [],
} as VibeEvent;

let box: HTMLElement;
let root: ReturnType<typeof createRoot> | null = null;

beforeEach(() => {
  box = document.createElement('div');
  document.body.appendChild(box);
});
afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  box.remove();
});

async function mount(onOpen = vi.fn()) {
  await act(async () => {
    root = createRoot(box);
    root.render(createElement(EventRow, { e: base, tz: TZ, onOpen }));
  });
  return onOpen;
}

function anchor() {
  return box.querySelector('a.drow') as HTMLAnchorElement;
}

describe('AC-SEO-S4-02 EventRow click routing', () => {
  it('renders href to the event page', async () => {
    await mount();
    expect(anchor().getAttribute('href')).toBe('/e/example-event-42/');
  });

  it('a plain click calls onOpen with id and the anchor, and prevents default', async () => {
    const onOpen = await mount();
    const el = anchor();
    const prevent = vi.spyOn(MouseEvent.prototype, 'preventDefault');
    await act(async () => {
      el.click();
    });
    expect(prevent).toHaveBeenCalled();
    prevent.mockRestore();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledWith('row-id-1', el);
  });

  it.each([
    ['ctrl', { ctrlKey: true }],
    ['meta', { metaKey: true }],
    ['shift', { shiftKey: true }],
    ['middle button', { button: 1 }],
  ] as const)('%s click does not call onOpen or prevent default', async (_label, init) => {
    const onOpen = await mount();
    const el = anchor();
    // dispatchEvent returns false once any listener (React's root delegate included) called preventDefault.
    let notPrevented = false;
    await act(async () => {
      notPrevented = el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }));
    });
    expect(notPrevented).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
  });
});