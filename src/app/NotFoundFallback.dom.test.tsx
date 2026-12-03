// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const listEventsWithMeta = vi.fn();
let mockConfigured = true;

vi.mock('@/config/public-env', () => ({
  supabaseConfigured: () => mockConfigured,
}));

vi.mock('@/lib/data/public', () => ({
  listEventsWithMeta: () => listEventsWithMeta(),
}));

import NotFoundFallback from './NotFoundFallback';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('AC-SEO-S3-15 NotFoundFallback', () => {
  let root: Root;
  let container: HTMLDivElement;
  const replace = vi.fn();

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    mockConfigured = true;
    listEventsWithMeta.mockReset();
    replace.mockReset();
  });

  function mount(pathname: string) {
    Object.defineProperty(window, 'location', {
      value: { pathname, replace },
      writable: true,
      configurable: true,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(createElement(NotFoundFallback));
    });
  }

  it('replaces to home sheet when slug is live', async () => {
    listEventsWithMeta.mockResolvedValue({
      events: [{ id: '00000000-0000-4000-8000-000000000005', slug: 'example-event-05' }],
      truncated: false,
    });
    mount('/e/example-event-05/');
    await vi.waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/?event=00000000-0000-4000-8000-000000000005');
    });
  });

  it('does nothing for unknown slug', async () => {
    listEventsWithMeta.mockResolvedValue({ events: [], truncated: false });
    mount('/e/never-seen-abc123/');
    await vi.waitFor(() => expect(listEventsWithMeta).toHaveBeenCalled());
    expect(replace).not.toHaveBeenCalled();
  });

  it('does nothing for a path outside /e/ (A2-8)', async () => {
    listEventsWithMeta.mockResolvedValue({
      events: [{ id: '00000000-0000-4000-8000-000000000005', slug: 'example-event-05' }],
      truncated: false,
    });
    mount('/x/example-event-05/');
    await new Promise((r) => setTimeout(r, 20));
    expect(listEventsWithMeta).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('does nothing for a slug that is not lowercase-kebab ("Bad Slug") (A2-8)', async () => {
    listEventsWithMeta.mockResolvedValue({
      events: [{ id: '00000000-0000-4000-8000-000000000005', slug: 'Bad Slug' }],
      truncated: false,
    });
    for (const p of ['/e/Bad Slug/', '/e/Bad%20Slug/', '/e/BadSlug/']) {
      mount(p);
      await new Promise((r) => setTimeout(r, 20));
      act(() => root.unmount());
      container.remove();
    }
    mount('/'); // afterEach unmounts this one
    expect(listEventsWithMeta).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('does nothing when Supabase not configured', () => {
    mockConfigured = false;
    mount('/e/example-event-05/');
    expect(listEventsWithMeta).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });
});