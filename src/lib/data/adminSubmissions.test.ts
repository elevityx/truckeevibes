import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);
vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
    rpc: vi.fn(),
  }),
}));

import { adminSubmissionDecide, openSubmissionCount, SUBMISSION_APPROVE_CATEGORIES } from './adminSubmissions';

beforeEach(() => {
  fetchMock.mockReset();
});

describe('openSubmissionCount', () => {
  const rows = [
    {
      id: 'a',
      kind: 'event' as const,
      status: 'pending' as const,
      title: 'A',
      organizer: 'O',
      createdAt: '',
      notifyStatus: 'sent' as const,
      calendarDisposition: 'none' as const,
    },
    {
      id: 'b',
      kind: 'calendar' as const,
      status: 'approved' as const,
      title: 'B',
      organizer: 'O',
      createdAt: '',
      notifyStatus: null,
      calendarDisposition: 'queued_terms_review' as const,
    },
    {
      id: 'c',
      kind: 'event' as const,
      status: 'uploading' as const,
      title: 'C',
      organizer: 'O',
      createdAt: '',
      notifyStatus: null,
      calendarDisposition: 'none' as const,
    },
  ];

  it('counts pending and uploading only', () => {
    expect(openSubmissionCount(rows)).toBe(2);
  });
});

describe('SUBMISSION_APPROVE_CATEGORIES', () => {
  it('includes community and main list categories', () => {
    expect(SUBMISSION_APPROVE_CATEGORIES).toContain('community');
    expect(SUBMISSION_APPROVE_CATEGORIES).toContain('music');
    expect(SUBMISSION_APPROVE_CATEGORIES).toContain('arts');
  });
});

describe('adminSubmissionDecide', () => {
  it('posts approve_slots and maps bad_summary to a helpful error', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'bad_summary' }), { status: 400, headers: { 'Content-Type': 'application/json' } }),
    );
    await expect(
      adminSubmissionDecide('11111111-1111-4111-8111-111111111111', 'approve', {
        summary: 'short',
        approveSlots: [1],
        categories: ['community'],
      }),
    ).rejects.toEqual(
      expect.objectContaining({
        code: 'invalid_input',
        detail: expect.stringContaining('10 to 600'),
      }),
    );
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(String(init.body));
    expect(body.approve_slots).toEqual([1]);
    expect(body.categories).toEqual(['community']);
  });

  it('throws not_pending on 409', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'not_pending' }), { status: 409 }),
    );
    await expect(
      adminSubmissionDecide('11111111-1111-4111-8111-111111111111', 'decline', { note: 'nope' }),
    ).rejects.toMatchObject({ code: 'not_pending' });
  });

  it('F14 gives the reason for a flagged entry, never "already decided"', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'flags_pending' }), { status: 409 }));
    await expect(
      adminSubmissionDecide('11111111-1111-4111-8111-111111111111', 'approve', { summary: 'A fine summary here.' }),
    ).rejects.toMatchObject({ code: 'invalid_input', detail: expect.stringContaining('cannot be published') });
  });
});
