// @vitest-environment happy-dom
// Spec_Food_Drink_S3 AC19 (#192): ListApp + the Regular nights strip in a DOM. Pattern: ListApp.dom.test.ts. Failing-first: the strip does not exist yet.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createElement, Suspense, lazy, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RegularNight } from '@/lib/regularNights';

const listEventsWithMeta = vi.fn();
const listSourcesPublic = vi.fn();
const listRegularNights = vi.fn();
vi.mock('@/config/public-env', () => ({ supabaseConfigured: () => true, publicEnv: { siteUrl: 'https://truckeevibes.com' } }));
vi.mock('@/lib/data/public', () => ({ listEventsWithMeta: () => listEventsWithMeta() }));
vi.mock('@/lib/data', () => ({ listSourcesPublic: () => listSourcesPublic(), listRegularNights: () => listRegularNights() }));
vi.mock('next/dynamic', () => ({
  default: (loader: () => Promise<{ default: ComponentType<object> }>) => {
    const L = lazy(loader);
    return (p: object) => createElement(Suspense, { fallback: null }, createElement(L, p));
  },
}));

import { parseSnapshot } from '@/components/list/snapshot';
import { firstPaint } from '@/lib/data/firstPaint';
import { loadPicks } from '@/lib/picks';
import type { ListSlug } from '@/lib/lists';
import ListApp from './ListApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fixture = (name: string) => JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures', name), 'utf8'));
const snap = parseSnapshot(fixture('snapshot-visual.json'));
const picks = loadPicks(fixture('picks-visual.json'), snap.events, () => {});
const props = (list: ListSlug, extra: Record<string, unknown> = {}) => ({ list, ...firstPaint({ builtAt: snap.builtAt, events: snap.events, sources: [] }, list), picks, mode: list === 'all' ? 'home' : 'list', ...extra }) as never;
const night = (over: Partial<RegularNight> = {}): RegularNight => ({ weekday: 'tue', start: null, end: null, label: 'Taco Tuesday', detail: null, venue: 'Tacos Jalisco', town: 'Truckee', area: 'truckee', hostUrl: 'https://t.test/tacos', ...over });
const NIGHTS = [night(), night({ weekday: 'wed', label: 'Wine Wednesday', venue: 'Uncorked', town: 'Olympic Valley', area: 'olympic_valley_northstar', hostUrl: 'https://p.test/u' }),
  night({ weekday: 'sun', label: 'Bloody Sundays', venue: 'RMU Truckee', area: 'incline_crystal_bay', hostUrl: 'https://r.test/rmu' })];

let root: Root | null = null;
let box: HTMLElement;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function mount(p: never, url = '/') {
  window.history.replaceState(null, '', url);
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => { root!.render(createElement(ListApp, p)); });
  await flush(); await flush(); await flush();
}
const strip = () => box.querySelector('section.rn');
const text = () => (box.textContent ?? '').replace(/\s+/g, ' ');
const tileText = (slug: string) => box.querySelector(`.tiles-sec a.tile[href="${slug}"]`)?.textContent ?? '';
const clickTile = (href: string) => act(async () => {
  box.querySelector(`.tiles-sec a.tile[href="${href}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  await new Promise((r) => setTimeout(r, 0));
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-13T17:00:00Z'));
  listEventsWithMeta.mockReset(); listSourcesPublic.mockReset(); listRegularNights.mockReset();
  listEventsWithMeta.mockResolvedValue({ events: snap.events, truncated: false });
  listSourcesPublic.mockResolvedValue([]);
  listRegularNights.mockResolvedValue(NIGHTS);
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null; box?.remove(); vi.useRealTimers();
});

describe('AC19 where the strip shows', () => {
  it('is absent on All, on Music and on an area page, and the data is not even read', async () => {
    await mount(props('all'));
    expect(strip()).toBeNull();
    await act(async () => { root!.unmount(); }); box.remove();
    await mount(props('music'), '/music/');
    expect(strip()).toBeNull();
    await act(async () => { root!.unmount(); }); box.remove();
    await mount(props('all', { mode: 'area', area: 'truckee' }), '/area/truckee/');
    expect(strip()).toBeNull();
    expect(listRegularNights).not.toHaveBeenCalled();
  });
  it('on list="food-drink" it appears after the data resolves, with Tonight on the Tuesday row (Pacific Tuesday 10:00)', async () => {
    await mount(props('food-drink'), '/food-drink/');
    expect(listRegularNights).toHaveBeenCalledTimes(1);
    expect(strip()).not.toBeNull();
    expect(text()).toContain('Regular nights');
    expect(box.querySelectorAll('.rn-item')).toHaveLength(3);
    const tonight = box.querySelectorAll('.rn-item.is-tonight');
    expect(tonight).toHaveLength(1);
    expect(tonight[0].textContent).toContain('Taco Tuesday');
  });
  it('switching tiles All -> Food & drink loads once and shows it; switching away and back does not reload', async () => {
    await mount(props('all'));
    expect(strip()).toBeNull();
    await clickTile('/food-drink/'); await flush(); await flush();
    expect(strip()).not.toBeNull();
    expect(listRegularNights).toHaveBeenCalledTimes(1);
    await clickTile('/food-drink/'); await flush(); // the active tile goes back to All
    expect(strip()).toBeNull();
    await clickTile('/food-drink/'); await flush(); await flush();
    expect(strip()).not.toBeNull();
    expect(listRegularNights).toHaveBeenCalledTimes(1);
  });
  it('a failed load retries on the next switch', async () => {
    listRegularNights.mockRejectedValueOnce(new Error('network'));
    await mount(props('all'));
    await clickTile('/food-drink/'); await flush(); await flush();
    expect(strip()).toBeNull();
    expect(listRegularNights).toHaveBeenCalledTimes(1);
    await clickTile('/food-drink/'); await flush(); // back to All
    await clickTile('/food-drink/'); await flush(); await flush(); // Food & drink again: retry
    expect(listRegularNights).toHaveBeenCalledTimes(2);
    expect(strip()).not.toBeNull();
  });
  it('with area=incline_crystal_bay only matching rows show; with free=1 the strip is hidden', async () => {
    await mount(props('food-drink'), '/food-drink/?area=incline_crystal_bay');
    expect([...box.querySelectorAll('.rn-label')].map((e) => e.textContent)).toEqual(['Bloody Sundays']);
    await act(async () => { root!.unmount(); }); box.remove();
    await mount(props('food-drink'), '/food-drink/?free=1');
    expect(strip()).toBeNull();
  });
  it('the Food & drink tile count and the event row count are identical with nights present or not', async () => {
    await mount(props('food-drink'), '/food-drink/');
    const withNights = { tile: tileText('/food-drink/'), rows: box.querySelectorAll('a.drow').length, rail: [...box.querySelectorAll('aside, .rail')].map((e) => e.textContent).join('|') };
    expect(strip()).not.toBeNull();
    await act(async () => { root!.unmount(); }); box.remove();
    listRegularNights.mockResolvedValue([]);
    await mount(props('food-drink'), '/food-drink/');
    expect(strip()).toBeNull();
    expect({ tile: tileText('/food-drink/'), rows: box.querySelectorAll('a.drow').length, rail: [...box.querySelectorAll('aside, .rail')].map((e) => e.textContent).join('|') }).toEqual(withNights);
    expect(withNights.rows).toBeGreaterThan(0);
  });
  it('in the DOM the strip comes after the finder block and before .cols', async () => {
    await mount(props('food-drink'), '/food-drink/');
    const rn = strip()!;
    const finder = box.querySelector('.tiles-sec')!.closest('div[class=""], div:not([class])') ?? box.querySelector('input[type="search"], input[type="text"]')!.closest('div')!;
    const cols = box.querySelector('.wrap.cols')!;
    expect(cols).not.toBeNull();
    expect(rn.compareDocumentPosition(cols) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(finder.compareDocumentPosition(rn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('no setState runs synchronously in an effect body (source check: hydrated is set inside the deferred timeout)', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/list/ListApp.tsx'), 'utf8');
    expect(src).toContain('setHydrated');
    const m = /setTimeout\(\(\) => \{([\s\S]*?)\}, 0\);/.exec(src.slice(src.indexOf('setHydrated') - 600));
    expect(src).toMatch(/setTimeout\(\(\) => \{\s*setHydrated\(true\)/);
    expect(m).not.toBeNull();
  });
});
