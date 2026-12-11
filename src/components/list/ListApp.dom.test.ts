// @vitest-environment happy-dom
// AC-R1c-CO5 and AC-R1c-09: ListApp mounted in a DOM. Each live path is driven through the mocked data layer: disabling either live
// effect in ListApp (the events read or the sources read) makes a test here fail.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createElement, Suspense, lazy, type ComponentProps, type ComponentType } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VibeEvent } from '@/lib/data/types';

const listEventsWithMeta = vi.fn();
const listSourcesPublic = vi.fn();
vi.mock('@/config/public-env', () => ({ supabaseConfigured: () => true, publicEnv: { siteUrl: 'https://truckeevibes.com' } }));
vi.mock('@/lib/data/public', () => ({ listEventsWithMeta: () => listEventsWithMeta() }));
vi.mock('@/lib/data', () => ({ listSourcesPublic: () => listSourcesPublic() }));
vi.mock('next/dynamic', () => ({
  default: (loader: () => Promise<{ default: ComponentType<object> }>) => {
    const L = lazy(loader);
    return (p: object) => createElement(Suspense, { fallback: null }, createElement(L, p));
  },
}));

import { parseSnapshot } from '@/components/list/snapshot';
import { firstPaint } from '@/lib/data/firstPaint';
import { loadPicks } from '@/lib/picks';
import ListApp from './ListApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fixture = (name: string) => JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures', name), 'utf8'));
const snap = parseSnapshot(fixture('snapshot-visual.json'));
const fixturePicks = loadPicks(fixture('picks-visual.json'), snap.events, () => {});
const props = (events: VibeEvent[], picks = fixturePicks) => ({
  list: 'all' as const,
  ...firstPaint({ builtAt: snap.builtAt, events, sources: [] }, 'all'),
  picks,
});

let root: Root | null = null;
let box: HTMLElement;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function mount(p: ComponentProps<typeof ListApp>) {
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => { root!.render(createElement(ListApp, p)); });
  await flush();
  await flush();
}
async function until(cond: () => boolean) {
  for (let i = 0; i < 100 && !cond(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}
const text = () => (box.textContent ?? '').replace(/\s+/g, ' ');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-15T15:00:00Z'));
  listEventsWithMeta.mockReset();
  listSourcesPublic.mockReset();
  listSourcesPublic.mockResolvedValue([]);
  window.history.replaceState(null, '', '/');
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
  vi.useRealTimers();
});

describe('AC-R1c-CO5 live events read', () => {
  it('rejects with a non-empty snapshot: the rows stay and the AC-M1-44 notice shows', async () => {
    listEventsWithMeta.mockRejectedValue(new Error('network'));
    await mount(props(snap.events));
    expect(listEventsWithMeta).toHaveBeenCalled();
    expect(box.querySelectorAll('a.drow').length).toBeGreaterThan(0);
    expect(text()).toContain('Showing events as of');
    expect(text()).toContain('We could not reach the server, so this list may be out of date.');
    expect(text()).not.toContain("Couldn't load the list");
  });
  it('rejects with an empty snapshot: the Error card', async () => {
    listEventsWithMeta.mockRejectedValue(new Error('network'));
    await mount(props([]));
    expect(text()).toContain("Couldn't load the list");
    expect(text()).toContain('Try again');
    expect(box.querySelectorAll('a.drow')).toHaveLength(0);
  });
  it('resolves: the live rows replace the snapshot and no notice shows', async () => {
    const live = snap.events.slice(0, 3).map((e, i) => ({ ...e, title: `Live row ${i}` }));
    listEventsWithMeta.mockResolvedValue({ events: live, truncated: false });
    await mount(props(snap.events));
    expect(text()).toContain('Live row 0');
    expect(text()).not.toContain('Showing events as of');
  });
  it('shows the snapshot price before hydration and updates it when the live row arrives', async () => {
    const event = { ...snap.events[0], priceKind: 'paid', priceMin: 10, priceMax: 15 } as const;
    const list = createElement(ListApp, props([event], []));
    const live = Promise.withResolvers<{ events: VibeEvent[]; truncated: boolean }>();
    listEventsWithMeta.mockReturnValue(live.promise);
    box = document.createElement('div');
    const prerendered = new DOMParser().parseFromString(renderToString(list), 'text/html');
    box.append(...prerendered.body.childNodes);
    document.body.appendChild(box);
    const price = () => box.querySelector('.drow .price')?.textContent;
    expect(price()).toBe('$10–$15');

    const onRecoverableError = vi.fn();
    await act(async () => { root = hydrateRoot(box, list, { onRecoverableError }); });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(price()).toBe('$10–$15');

    await act(async () => { live.resolve({ events: [{ ...event, priceMin: 20, priceMax: 20 }], truncated: false }); });
    expect(price()).toBe('$20');
  });
});

describe('AC-R1c-CO5 live sources read', () => {
  it('3 active sources: the proof line ends after the count, no calendars clause or /sources/ link', async () => {
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    listSourcesPublic.mockResolvedValue(
      ['A', 'B', 'C'].map((n) => ({ name: `Example Source ${n}`, homepageUrl: `https://example.org/${n}`, status: 'active' })),
    );
    await mount(props(snap.events));
    expect(listSourcesPublic).toHaveBeenCalled();
    expect(text()).not.toContain('local calendar');
    expect(text()).not.toContain('checked daily');
    expect(document.querySelector('p.proof a[href="/sources/"]')).toBeNull();
    expect(document.querySelector('p.proof.dsk')!.textContent).toMatch(/ events through [A-Z][a-z]{2} \d+\.$/);
  });
  it('before the read there is no calendars clause, and a failed read keeps it that way', async () => {
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    listSourcesPublic.mockRejectedValue(new Error('network'));
    await mount(props(snap.events));
    expect(text()).not.toContain('local calendars');
  });
});

describe('AC-R1c-09 sheet shows the pick line', () => {
  const picked = fixturePicks[0];
  const other = snap.events.find((e) => !fixturePicks.some((p) => p.event.id === e.id))!;
  it('a picked event opened from the URL shows Our pick and its line', async () => {
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    window.history.replaceState(null, '', `/?event=${picked.event.id}`);
    await mount(props(snap.events));
    await until(() => box.querySelector('[role="dialog"]') !== null);
    const dlg = box.querySelector('[role="dialog"]')!;
    expect(dlg).not.toBeNull();
    expect(dlg.textContent).toContain('Our pick');
    expect(dlg.textContent).toContain(picked.line);
  });
  it('an unpicked event shows neither', async () => {
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    window.history.replaceState(null, '', `/?event=${other.id}`);
    await mount(props(snap.events));
    await until(() => box.querySelector('[role="dialog"]') !== null);
    const dlg = box.querySelector('[role="dialog"]')!;
    expect(dlg).not.toBeNull();
    expect(dlg.textContent).not.toContain('Our pick');
    expect(dlg.querySelector('.pickline')).toBeNull();
  });
  it('a pick whose event is gone from the live read drops out of the row', async () => {
    const live = snap.events.filter((e) => e.id !== picked.event.id);
    listEventsWithMeta.mockResolvedValue({ events: live, truncated: false });
    await mount(props(snap.events));
    expect(box.querySelectorAll('.card.pick')).toHaveLength(2);
  });
});

describe('AC-SEO-S4-04 slug ?e= redirect', () => {
  it('/?e=<slug>&utm_* redirects to the event page with utm params only', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {});
    window.history.replaceState(null, '', '/?e=example-event-05&utm_source=newsletter&x=1');
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    await mount(props(snap.events));
    expect(replace).toHaveBeenCalledWith('/e/example-event-05/?utm_source=newsletter');
    replace.mockRestore();
  });

  it('/?e=Bad%20Slug stays on /', async () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {});
    window.history.replaceState(null, '', '/?e=Bad%20Slug');
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    await mount(props(snap.events));
    expect(replace).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/');
    replace.mockRestore();
  });
});

describe('AC-SEO-S4-02 rows are anchors', () => {
  it('renders event rows as links to /e/<slug>/', async () => {
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    await mount(props(snap.events));
    const rows = [...box.querySelectorAll('a.drow')];
    expect(rows.length).toBeGreaterThan(0);
    for (const a of rows) {
      const href = a.getAttribute('href') ?? '';
      expect(href).toMatch(/^\/e\/[a-z0-9-]+\/$/);
    }
  });
});

describe('FinderBar in the page', () => {
  const chip = (label: string) => box.querySelector<HTMLButtonElement>(`.active-filters button[aria-label="${label}"]`)!;
  const typeSearch = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('uses complete baseline counts on the unfiltered homepage while its embedded snapshot is partial', async () => {
    listEventsWithMeta.mockImplementation(() => new Promise(() => {}));
    const complete = props(snap.events);
    await mount({ ...complete, initialSnapshot: { ...complete.initialSnapshot, events: complete.initialSnapshot.events.slice(0, 1) } });
    const areas = [...box.querySelectorAll('.rail .filter-choice')].map((row) => row.textContent);
    expect(areas).toEqual(['Truckee22', 'Incline & Crystal Bay13']);
    expect(box.querySelector('input[type="search"]')?.getAttribute('placeholder')).toBe('Search 35 events');
    expect(box.querySelector('.when-in')?.textContent).toContain('Next 7 days 9');
    expect(box.querySelector('.switches .n')).toBeNull();
  });

  async function switchTile(slug: string) {
    const tile = box.querySelector<HTMLAnchorElement>(`.tiles a[href^="/${slug}/"]`)!;
    await act(async () => { tile.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); });
  }

  it('keeps complete finder counts and refinements when switching away from a full homepage', async () => {
    listEventsWithMeta.mockImplementation(() => new Promise(() => {}));
    window.history.replaceState(null, '', '/?when=7d');
    await mount(props(snap.events));
    await switchTile('music');
    expect(box.querySelectorAll('.when-in .n')).toHaveLength(3);
    expect(box.querySelectorAll('.switches .n')).toHaveLength(2);
    expect(window.location.search).toBe('?when=7d');
  });

  it('limits a complete scoped snapshot to its own list, even when a sibling has the same count', async () => {
    listEventsWithMeta.mockImplementation(() => new Promise(() => {}));
    const categories = [['music'], ['music', 'food-drink'], ['food-drink']];
    const events = snap.events.slice(0, 3).map((event, i) => ({ ...event, categories: categories[i] }));
    const scoped = firstPaint({ ...snap, events }, 'music');
    expect(scoped.counts.lists.music).toBe(2);
    expect(scoped.counts.lists['food-drink']).toBe(2);
    window.history.replaceState(null, '', '/music/?when=7d');
    await mount({ ...props(events), ...scoped, list: 'music', mode: 'list' });
    expect(box.querySelectorAll('.switches .n')).toHaveLength(2);
    await switchTile('food-drink');
    expect(box.querySelector('.switches .n')).toBeNull();
    expect(window.location.search).toBe('?when=7d');
    await switchTile('food-drink');
    expect(window.location.pathname).toBe('/');
    expect(box.querySelector('.when-in .n')).toBeNull();
  });

  it('hides only proven global zero choices while refined counts are pending', async () => {
    listEventsWithMeta.mockImplementation(() => new Promise(() => {}));
    window.history.replaceState(null, '', '/?cat=music');
    const complete = props(snap.events);
    await mount({ ...complete, initialSnapshot: { ...complete.initialSnapshot, events: complete.initialSnapshot.events.slice(0, 1) } });
    const areas = [...box.querySelectorAll('.rail .filter-choice')].map((row) => row.textContent);
    expect(areas).toEqual(['Truckee', 'Incline & Crystal Bay']);
    expect(box.querySelector('input[type="search"]')?.getAttribute('placeholder')).toBe('Search 35 events');
    expect(box.querySelector('.when-in .n')).toBeNull();
  });

  it('typing in search filters the list and writes ?q= after 250 ms', async () => {
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    await mount(props(snap.events));
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-10-15T15:00:00Z'));
    const input = box.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Sunday Market');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(window.location.search).toBe('');
    await act(async () => { vi.advanceTimersByTime(260); });
    expect(window.location.search).toBe('?q=Sunday+Market');
    const titles = [...box.querySelectorAll('a.drow strong')].map((n) => n.textContent);
    expect(titles.length).toBeGreaterThan(0);
    expect(titles.every((t) => t === 'Example Sunday Market')).toBe(true);
  });
  it('the URL filters apply after mount, including cat, kids and q', async () => {
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    window.history.replaceState(null, '', '/?cat=music&q=event');
    await mount(props(snap.events));
    expect(box.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe('event');
    const rail = box.querySelector('aside.rail')!;
    const kind = [...rail.querySelectorAll('.filter-fold-toggle')].find((el) => el.querySelector('strong')?.textContent === 'Kind');
    expect(kind?.getAttribute('aria-expanded')).toBe('false');
    expect(kind?.textContent).toContain('Music');
  });
  it('clearing an unmatched search preserves the filters and external URL state and refocuses the visible input', async () => {
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    const url = '/?when=7d&area=truckee&cat=music&free=1&kids=1&utm_source=test&q=NoSuchEvent#dates';
    window.history.replaceState(null, '', url);
    await mount(props(snap.events));
    const clear = [...box.querySelectorAll('button')].find((button) => button.textContent === 'Clear search');
    expect(clear).toBeDefined();
    const [hidden, visible] = box.querySelectorAll<HTMLInputElement>('input[type="search"]');
    // happy-dom has no media queries. Only the desktop search has a rendered rectangle here.
    vi.spyOn(hidden, 'getClientRects').mockReturnValue([] as unknown as DOMRectList);
    vi.spyOn(visible, 'getClientRects').mockReturnValue([visible.getBoundingClientRect()] as unknown as DOMRectList);
    await act(async () => {
      clear!.focus();
      clear!.click();
    });
    const expected = new URLSearchParams(url.split('?')[1].split('#')[0]);
    expected.delete('q');
    expect([...new URLSearchParams(window.location.search)].sort()).toEqual([...expected].sort());
    expect(window.location.hash).toBe('#dates');
    expect(hidden.value).toBe('');
    expect(visible.value).toBe('');
    expect(document.activeElement).toBe(visible);
  });
  it('the Kind checkbox writes cat= to the URL', async () => {
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    await mount(props(snap.events));
    const kind = [...box.querySelectorAll<HTMLButtonElement>('aside.rail .filter-fold-toggle')]
      .find((el) => el.querySelector('strong')?.textContent === 'Kind')!;
    await act(async () => { kind.click(); });
    const music = [...box.querySelectorAll<HTMLLabelElement>('aside.rail li label')].find((l) => l.textContent?.startsWith('Music'))!;
    await act(async () => { music.querySelector('input')!.click(); });
    expect(window.location.search).toBe('?cat=music');
  });

  it('removes one choice from a shared URL and keeps pending search and keyboard focus', async () => {
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    window.history.replaceState(null, '', '/?when=date:2026-10-17&area=truckee,incline_crystal_bay&cat=music,arts&free=1&kids=1&utm_source=test&q=old#dates');
    await mount(props(snap.events));
    expect(chip('Remove Sat Oct 17 filter')).not.toBeNull();
    const [hidden, visible] = box.querySelectorAll<HTMLInputElement>('input[type="search"]');
    vi.spyOn(hidden, 'getClientRects').mockReturnValue([] as unknown as DOMRectList);
    vi.spyOn(visible, 'getClientRects').mockReturnValue([visible.getBoundingClientRect()] as unknown as DOMRectList);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-10-15T15:00:00Z'));
    const historySize = window.history.length;
    await act(async () => {
      typeSearch(visible, 'new search');
      chip('Remove Truckee filter').focus();
      chip('Remove Truckee filter').click();
      vi.advanceTimersByTime(260);
    });
    expect(document.activeElement).toBe(chip('Remove Incline & Crystal Bay filter'));
    expect(window.location.search).toBe('?utm_source=test&when=date:2026-10-17&area=incline_crystal_bay&cat=music,arts&free=1&kids=1&q=new+search');
    expect(window.location.hash).toBe('#dates');
    expect(window.history.length).toBe(historySize);

    await act(async () => {
      typeSearch(visible, 'another query');
      const clear = visible.closest('.search')!.querySelector<HTMLButtonElement>('.search-clear')!;
      clear.focus();
      clear.click();
      vi.advanceTimersByTime(260);
    });
    expect(window.location.search).toBe('?utm_source=test&when=date:2026-10-17&area=incline_crystal_bay&cat=music,arts&free=1&kids=1');
    expect(document.activeElement).toBe(visible);
    expect(visible.value).toBe('');
  });

  it('clears pending search immediately from the field without showing a filter chip', async () => {
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    await mount(props(snap.events));
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-10-15T15:00:00Z'));
    const input = box.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => { typeSearch(input, 'draft'); });
    expect(box.querySelector('[aria-label="Active filters"]')).toBeNull();
    const clear = input.closest('.search')!.querySelector<HTMLButtonElement>('.search-clear')!;
    await act(async () => {
      clear.click();
      vi.advanceTimersByTime(260);
    });
    expect(window.location.search).toBe('');
    expect(input.value).toBe('');
    expect(input.closest('.search')!.querySelector('.search-clear')).toBeNull();
  });

  it('restores shared filters on history navigation without replaying the previous search draft', async () => {
    listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
    window.history.replaceState(null, '', '/?when=weekend&q=here');
    await mount(props(snap.events));
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-10-15T15:00:00Z'));
    const input = box.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      typeSearch(input, 'draft');
      window.history.pushState(null, '', '/music/?cat=arts&q=here#dates');
      window.dispatchEvent(new PopStateEvent('popstate'));
      vi.advanceTimersByTime(260);
    });
    expect(input.value).toBe('here');
    expect(chip('Remove This weekend filter')).toBeNull();
    expect(chip('Remove Arts filter')).not.toBeNull();
    expect(window.location.href).toMatch(/\/music\/\?cat=arts&q=here#dates$/);
  });
});
