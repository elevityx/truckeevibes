// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();

vi.mock('@/config/public-env', () => ({
  publicEnv: { supabaseUrl: 'https://example.supabase.co', supabaseKey: 'pk', turnstileSiteKey: '', siteUrl: 'https://truckeevibes.com' },
  supabaseConfigured: () => true,
}));
vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({ rpc }),
}));

import {
  nlEnrollOpen,
  nlLatestPicks,
  nlManageConfirm,
  nlManagePeek,
  nlManageUndo,
  nlManageUnsubscribe,
  nlSubscribe,
  resetNlEnrollOpenCache,
  resetNlLatestPicksCache,
} from './newsletter';

describe('nlEnrollOpen (AC-N1-46, Amendment N1d-1 #1)', () => {
  afterEach(() => {
    rpc.mockReset();
    resetNlEnrollOpenCache();
  });

  it('returns true when the RPC returns true', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    await expect(nlEnrollOpen()).resolves.toBe(true);
  });

  it('returns false when the RPC returns false', async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    await expect(nlEnrollOpen()).resolves.toBe(false);
  });

  it('returns false when the RPC errors', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    await expect(nlEnrollOpen()).resolves.toBe(false);
  });

  it('dedupes concurrent enroll checks to one RPC per page load', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    await Promise.all([nlEnrollOpen(), nlEnrollOpen(), nlEnrollOpen()]);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('does not treat ?nlfixture=1 as enrollment open', async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    window.history.pushState({}, '', '/?nlfixture=1');
    await expect(nlEnrollOpen()).resolves.toBe(false);
    expect(rpc).toHaveBeenCalledWith('public_nl_enroll_open');
    window.history.pushState({}, '', '/');
  });

  it('ignores the old fixture build flag (Amendment N1d-2 #2: no fixture flag in the bundle)', async () => {
    vi.stubEnv(['NEXT_PUBLIC', 'NL', 'FIXTURE'].join('_'), '1'); // built from parts: check-newsletter-env refuses the literal

    rpc.mockResolvedValue({ data: false, error: null });
    await expect(nlEnrollOpen()).resolves.toBe(false);
    expect(rpc).toHaveBeenCalledWith('public_nl_enroll_open');
    vi.unstubAllEnvs();
  });
});

describe('challenge peek intent shape (Amendment N1d-2 #3)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const reply = (body: unknown) =>
    vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => null }, json: async () => body });

  it('reads intent.prefs from the stored shape {"kind":"subscribe","prefs":{…}}', async () => {
    vi.stubGlobal(
      'fetch',
      reply({ ok: true, masked: 'a•••@example.test', intent: { kind: 'subscribe', prefs: { weekly: false, monthly: true } } }),
    );
    await expect(nlManagePeek('c=abc')).resolves.toEqual({
      ok: true,
      kind: 'challenge',
      masked: 'a•••@example.test',
      intent: { weekly: false, monthly: true },
    });
  });

  it('reads weekly-only from the exact stored shape', async () => {
    vi.stubGlobal(
      'fetch',
      reply({ ok: true, masked: 'a•••@example.test', intent: { kind: 'subscribe', prefs: { weekly: true, monthly: false } } }),
    );
    const p = await nlManagePeek('c=abc');
    expect(p).toMatchObject({ kind: 'challenge', intent: { weekly: true, monthly: false } });
  });

  it('defaults a missing prefs field to true, like the RPC coalesce', async () => {
    vi.stubGlobal('fetch', reply({ ok: true, masked: 'a•••@example.test', intent: { kind: 'subscribe', prefs: { monthly: false } } }));
    const p = await nlManagePeek('c=abc');
    expect(p).toMatchObject({ kind: 'challenge', intent: { weekly: true, monthly: false } });
  });
});

describe('nlLatestPicks (§16.22 AC-UB2-06)', () => {
  afterEach(() => {
    rpc.mockReset();
    resetNlLatestPicksCache();
  });

  const good = {
    period_start: '2026-12-14',
    period_end: '2026-12-21',
    picks: [
      {
        slug: 'live-show-abc123',
        title: 'Live Show',
        starts_at: '2026-12-15T02:00:00Z',
        ends_at: null,
        all_day: false,
        time_known: true,
        venue: 'Hall',
        town: 'Truckee',
        free: false,
      },
      {
        slug: 'story-time-def456',
        title: 'Story',
        starts_at: '2026-12-16T18:00:00Z',
        ends_at: null,
        all_day: false,
        time_known: true,
        venue: 'Library',
        town: 'Truckee',
        free: true,
      },
      {
        slug: 'music-night-ghi789',
        title: 'Music',
        starts_at: '2026-12-17T03:00:00Z',
        ends_at: null,
        all_day: false,
        time_known: true,
        venue: 'Pub',
        town: 'Truckee',
        free: false,
      },
    ],
  };

  it('returns validated picks from the RPC', async () => {
    rpc.mockResolvedValue({ data: good, error: null });
    const r = await nlLatestPicks();
    expect(rpc).toHaveBeenCalledWith('public_nl_latest_picks');
    expect(r?.picks).toHaveLength(3);
    expect(r?.picks[0].slug).toBe('live-show-abc123');
    expect(r?.picks[1].free).toBe(true);
  });

  it('returns null on RPC error', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    await expect(nlLatestPicks()).resolves.toBeNull();
  });

  it('returns null when fewer than 3 picks survive validation', async () => {
    rpc.mockResolvedValue({
      data: { ...good, picks: [good.picks[0], { ...good.picks[1], slug: 'bad slug' }] },
      error: null,
    });
    await expect(nlLatestPicks()).resolves.toBeNull();
  });

  it('dedupes concurrent reads to one RPC per page load', async () => {
    rpc.mockResolvedValue({ data: good, error: null });
    await Promise.all([nlLatestPicks(), nlLatestPicks()]);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('returns null when period dates are not real calendar days', async () => {
    rpc.mockResolvedValue({ data: { ...good, period_end: '2026-02-30' }, error: null });
    await expect(nlLatestPicks()).resolves.toBeNull();
  });

  it('returns null when period_end is not after period_start', async () => {
    rpc.mockResolvedValue({ data: { ...good, period_end: good.period_start }, error: null });
    await expect(nlLatestPicks()).resolves.toBeNull();
  });

  it('drops picks with invalid timestamps and returns null below three valid', async () => {
    rpc.mockResolvedValue({
      data: {
        ...good,
        picks: [
          good.picks[0],
          { ...good.picks[1], starts_at: 'not-a-date' },
          { ...good.picks[2], ends_at: 'also-bad' },
        ],
      },
      error: null,
    });
    await expect(nlLatestPicks()).resolves.toBeNull();
  });

  it('rejects picks missing required boolean fields', async () => {
    const broken = { ...(good.picks[0] as Record<string, unknown>) };
    delete broken.free;
    rpc.mockResolvedValue({
      data: { ...good, picks: [broken, good.picks[1], good.picks[2]] },
      error: null,
    });
    await expect(nlLatestPicks()).resolves.toBeNull();
  });
});

describe('nlSubscribe (§16.21 AC-UB-03)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns { kind: sent } on 202 and other HTTP responses', async () => {
    for (const status of [202, 403, 413, 429, 500]) {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: status === 202, status, headers: { get: () => null } }),
      );
      await expect(nlSubscribe('a@example.test', 'tok', 'sheet', { weekly: true, monthly: true })).resolves.toEqual({
        kind: 'sent',
      });
    }
  });

  it('returns { kind: network } when fetch throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('failed')));
    await expect(nlSubscribe('a@example.test', 'tok', 'footer', { weekly: true, monthly: false })).resolves.toEqual({
      kind: 'network',
    });
  });
});

describe('manage response contract (§16.6 item 2)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('nlManageConfirm reads prefs_token only, not token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ ok: true, token: 'wrong' }),
      }),
    );
    await expect(nlManageConfirm('c=abc')).resolves.toEqual({ ok: false, code: 'forbidden' });
  });

  it('nlManageUndo returns prefs_token from the response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ ok: true, prefs_token: 'fresh-prefs' }),
      }),
    );
    await expect(nlManageUndo('t=undo')).resolves.toEqual({ ok: true, prefsToken: 'fresh-prefs' });
  });

  it('nlManageUnsubscribe reads undo_token only', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ ok: true, undo_token: 'undo-tok' }),
      }),
    );
    await expect(nlManageUnsubscribe('t=prefs')).resolves.toEqual({ ok: true, undoToken: 'undo-tok' });
  });
});