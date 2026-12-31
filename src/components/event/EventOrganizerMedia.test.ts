import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/config/public-env', () => ({ supabaseConfigured: () => false }));

import EventOrganizerMedia from './EventOrganizerMedia';

describe('EventOrganizerMedia', () => {
  it('renders nothing before load when Supabase is not configured', () => {
    const html = renderToStaticMarkup(
      createElement(EventOrganizerMedia, { eventId: 'aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee', title: 'Potluck' }),
    );
    expect(html).toBe('');
  });
});