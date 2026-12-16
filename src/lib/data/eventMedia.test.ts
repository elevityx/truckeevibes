import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ rpc }) }));
vi.mock('@/config/public-env', () => ({
  publicEnv: { supabaseUrl: 'https://proj.supabase.co', supabaseKey: 'pk', turnstileSiteKey: '', siteUrl: 'https://truckeevibes.com' },
  supabaseConfigured: () => true,
}));

import { eventMediaObjectUrl, fetchEventMedia, mapEventMediaResponse } from './eventMedia';

describe('eventMedia', () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it('mapEventMediaResponse keeps only v1 paths and maps alt', () => {
    const out = mapEventMediaResponse({
      v: 1,
      items: [
        { path: 'v1/aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee.jpg', width: 10, height: 20, alt: 'Lodge' },
        { path: '../../../evil.jpg', width: 1, height: 1, alt: 'x' },
        { path: 'v1/bbbbbbbb-bbbb-4ccc-dddd-eeeeeeeeeeee.png', width: 3, height: 4, alt: null },
      ],
    });
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      path: 'v1/aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee.jpg',
      width: 10,
      height: 20,
      alt: 'Lodge',
      src: 'https://proj.supabase.co/storage/v1/object/public/event-media/v1/aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee.jpg',
    });
    expect(out[1].alt).toBeNull();
  });

  it('eventMediaObjectUrl rejects unknown shapes', () => {
    expect(eventMediaObjectUrl('not-a-url', 'v1/aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee.jpg')).toBeNull();
    expect(eventMediaObjectUrl('https://proj.supabase.co', 'v1/bad.jpg')).toBeNull();
  });

  it('fetchEventMedia calls public_event_media once per id', async () => {
    rpc.mockResolvedValue({
      data: { v: 1, items: [{ path: 'v1/aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee.png', width: 100, height: 50, alt: 'A' }] },
      error: null,
    });
    const id = 'aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee';
    const rows = await fetchEventMedia(id);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('public_event_media', { p_event_id: id });
    expect(rows[0]?.src).toContain('/storage/v1/object/public/event-media/');
  });
});