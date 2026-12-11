// @vitest-environment happy-dom
// AC-SEO-S5-10: tiles are links (LIST_ROUTES_LIVE). `switch` mode takes a plain click in place; `navigate` (area pages) leaves every click alone.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Tiles from './Tiles';
import type { ListSlug } from '@/lib/lists';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('AC-SEO-S5-10 Tiles linkMode', () => {
  let root: Root;
  let container: HTMLDivElement;

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function mount(linkMode: 'switch' | 'navigate', active: ListSlug = 'all') {
    const onSelect = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(createElement(Tiles, { counts: null, active, onSelect, linkMode })));
    const music = container.querySelector<HTMLAnchorElement>('a.tile[href="/music/"]');
    expect(music).not.toBeNull();
    return { onSelect, music: music! };
  }

  /** Dispatches a click and reports whether default was prevented (React's synthetic handler runs inside dispatch). */
  function click(el: HTMLElement, init: MouseEventInit = {}) {
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
    act(() => {
      el.dispatchEvent(ev);
    });
    return ev.defaultPrevented;
  }

  it('the tiles are a nav of eight anchors with list paths', () => {
    mount('switch');
    const nav = container.querySelector('nav[aria-label="Lists"]');
    expect(nav).not.toBeNull();
    expect([...nav!.querySelectorAll('a.tile')].map((a) => a.getAttribute('href'))).toEqual([
      '/', '/art/', '/music/', '/21-plus/', '/kids/', '/family/', '/outdoors/', '/food-drink/',
    ]);
    expect(container.querySelector('button.tile')).toBeNull();
  });

  it('switch: a plain click on Music calls onSelect("music") and prevents default', () => {
    const { onSelect, music } = mount('switch');
    expect(click(music)).toBe(true);
    expect(onSelect).toHaveBeenCalledWith('music');
  });

  it.each([['ctrl', { ctrlKey: true }], ['meta', { metaKey: true }]] as const)('switch: a %s click does neither', (_k, init) => {
    const { onSelect, music } = mount('switch');
    expect(click(music, init)).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('discloses all eight routes, identifies the active list on entry and restores focus on Escape', () => {
    const { music } = mount('switch', 'kids');
    const toggle = container.querySelector<HTMLButtonElement>('.list-picker-toggle')!;
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(toggle.textContent).toContain('Kids');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel.querySelector('[aria-current="page"]')?.getAttribute('href')).toBe('/kids/');

    // happy-dom has no layout; give the toggle a visible rectangle as it has on phones.
    vi.spyOn(toggle, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 288, 44)] as unknown as DOMRectList);
    click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.querySelectorAll('a')).toHaveLength(8);
    music.focus();
    act(() => {
      music.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
  });

  it('leaves the picker open for a modified click and closes it for in-place selection', () => {
    const { music, onSelect } = mount('switch');
    const toggle = container.querySelector<HTMLButtonElement>('.list-picker-toggle')!;
    click(toggle);
    expect(click(music, { ctrlKey: true })).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(onSelect).not.toHaveBeenCalled();
    expect(click(music)).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(onSelect).toHaveBeenCalledWith('music');
  });

  it('navigate: no click is intercepted', () => {
    const { onSelect, music } = mount('navigate');
    expect(click(music)).toBe(false);
    expect(click(music, { metaKey: true })).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
