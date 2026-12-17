import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/config/public-env', () => ({
  publicEnv: { supabaseUrl: 'https://example.supabase.co', supabaseKey: 'pk', turnstileSiteKey: '', siteUrl: 'https://truckeevibes.com' },
  supabaseConfigured: () => true,
}));

import { organizerFinalize, organizerSubmit } from '@/lib/data/submissions';

describe('organizerSubmit adapter', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it('maps replay flag and upload receipt', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({
        submission_id: 'aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee',
        status: 'uploading',
        replay: true,
        finalize_token: 'abc',
        uploads: [{ path: 'x/1', token: 't' }],
      }),
    });
    const out = await organizerSubmit({
      client_request_id: '11111111-1111-4111-8111-111111111111',
      turnstile_token: 'tok',
      kind: 'event',
      refresh_uploads: true,
    });
    expect(out).toMatchObject({
      ok: true,
      replay: true,
      status: 'uploading',
      finalizeToken: 'abc',
      uploads: [{ path: 'x/1', token: 't' }],
    });
  });
});

describe('organizerFinalize adapter', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it('requires explicit pending status in JSON', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ submission_id: 'x', status: 'pending' }) });
    await expect(organizerFinalize('aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee', '0'.repeat(32))).resolves.toEqual({
      ok: true,
      status: 'pending',
    });
  });

  it('does not treat bare 200 as success', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ submission_id: 'x' }) });
    await expect(organizerFinalize('aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee', '0'.repeat(32))).resolves.toEqual({
      ok: false,
      code: 'unavailable',
    });
  });
});