// AC-NA-51: staff-only newsletter admin RPC wrappers (POST-only rpc, mapping, errors).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const rpc = vi.fn();
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ rpc }) }));

import * as nl from './adminNewsletter';
import { DataError } from './types';

const PID = 'aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee';

beforeEach(() => {
  rpc.mockReset();
});

describe('adminNlOverview', () => {
  it('calls rpc with exactly two arguments', async () => {
    rpc.mockResolvedValue({
      data: {
        as_of: '2031-06-15T19:00:00Z',
        counts: { active: 0, paused: 0, pending: 0, unsubscribed: 0, suppressed: 0 },
        cadence: { both: 0, weekly_only: 0, monthly_only: 0, neither: 0 },
        weekly_signups: [],
        switches: { enroll_open: false, send_on: false },
        next: null,
      },
      error: null,
    });
    await nl.adminNlOverview();
    expect(rpc.mock.calls[0].length).toBe(2);
    expect(rpc).toHaveBeenCalledWith('admin_nl_overview', { p_include_tests: false });
  });
});

describe('adminNlSubscribers', () => {
  it('passes query, status, includeTests, cursor and limit 25', async () => {
    rpc.mockResolvedValue({
      data: { as_of: 'x', rows: [], next_cursor: null, counts: { all: 0, active: 0, paused: 0, pending: 0, unsubscribed: 0, suppressed: 0 } },
      error: null,
    });
    await nl.adminNlSubscribers({ query: 'gma', status: 'active', includeTests: true, cursor: 'c' });
    expect(rpc.mock.calls[0].length).toBe(2);
    expect(rpc).toHaveBeenLastCalledWith('admin_nl_subscribers', {
      p_query: 'gma', p_status: 'active', p_include_tests: true, p_cursor: 'c', p_limit: 25,
    });
  });

  it('maps a subscriber row to camelCase', async () => {
    rpc.mockResolvedValue({
      data: {
        as_of: '2031-06-15T19:00:00Z',
        next_cursor: null,
        counts: { all: 1, active: 1, paused: 0, pending: 0, unsubscribed: 0, suppressed: 0 },
        rows: [{
          public_id: PID, email: 'a@example.test', status: 'paused', paused_until: '2031-07-01',
          signed_up_at: '2031-06-01T12:00:00Z', confirmed_at: null, weekly: true, monthly: false,
          last_accepted_at: null, source: 'sheet', block_reason: null, test: false,
        }],
      },
      error: null,
    });
    const page = await nl.adminNlSubscribers({ query: '', status: null, includeTests: false, cursor: null });
    expect(page.rows[0]).toMatchObject({
      publicId: PID, email: 'a@example.test', status: 'paused', pausedUntil: '2031-07-01', weekly: true, monthly: false,
    });
  });
});

describe('adminNlRemove', () => {
  it('maps ok and not_found', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true }, error: null });
    await expect(nl.adminNlRemove(PID)).resolves.toEqual({ ok: true });
    rpc.mockResolvedValueOnce({ data: { ok: false, code: 'not_found' }, error: null });
    await expect(nl.adminNlRemove(PID)).resolves.toEqual({ ok: false, code: 'not_found' });
    expect(rpc).toHaveBeenCalledWith('admin_nl_remove', { p_public_id: PID });
  });

  it('unknown payload shape throws DataError unknown', async () => {
    rpc.mockResolvedValue({ data: { ok: false, code: 'gone' }, error: null });
    await expect(nl.adminNlRemove(PID)).rejects.toMatchObject({ code: 'unknown' });
    rpc.mockResolvedValue({ data: 'nope', error: null });
    await expect(nl.adminNlRemove(PID)).rejects.toMatchObject({ code: 'unknown' });
  });
});

describe('adminNlIssues and adminNlIssue', () => {
  it('adminNlIssues uses limit 10', async () => {
    rpc.mockResolvedValue({
      data: { as_of: 'x', upcoming: [], history: [], next_cursor: null },
      error: null,
    });
    await nl.adminNlIssues(false, null);
    expect(rpc).toHaveBeenCalledWith('admin_nl_issues', { p_include_tests: false, p_cursor: null, p_limit: 10 });
  });

  it('adminNlIssue maps picks', async () => {
    rpc.mockResolvedValue({
      data: {
        code: 'W-2031-06-09',
        status: 'sent',
        picks: [{
          letter: 'A', title: 'T', starts_at: null, start_day: '2031-06-09', all_day: true, time_known: false,
          venue_name: 'Hall', area_label: null, url_class: 'organizer', chosen_by: 'owner', content_class: 'event',
          headline: false, free: true,
        }],
        clicks: { state: 'off' },
      },
      error: null,
    });
    const d = await nl.adminNlIssue('W-2031-06-09');
    expect(d.picks[0].startDay).toBe('2031-06-09');
    expect(d.picks[0].free).toBe(true);
    expect(d.clicks).toEqual({ state: 'off' });
  });

  it('reads code and status from the nested issue object', async () => {
    rpc.mockResolvedValue({
      data: {
        issue: { code: 'W-2031-06-09', status: 'sent' },
        picks: [],
        clicks: { state: 'off' },
      },
      error: null,
    });
    const d = await nl.adminNlIssue('W-2031-06-09');
    expect(d.code).toBe('W-2031-06-09');
    expect(d.status).toBe('sent');
  });
});

describe('adminNlHealth and adminNlStats', () => {
  it('adminNlHealth maps nested fields', async () => {
    rpc.mockResolvedValue({
      data: {
        as_of: 'x',
        failures_30d: [{ path: 'confirm', state: 'failed', error_code: 'http_422', n: 2, last_at: '2031-06-12T08:41:00Z' }],
        apply_errors_30d: [], alerts: [], worker: { lease_until: null, retention_day: null, issues_retention_day: null },
        other_mail_seen: { utc_day: 0, month: 0 },
      },
      error: null,
    });
    const h = await nl.adminNlHealth();
    expect(h.failures[0].errorCode).toBe('http_422');
  });

  it('maps failures_30d and apply_errors_30d and ignores the short names', async () => {
    rpc.mockResolvedValueOnce({
      data: {
        as_of: 'x',
        failures_30d: [
          { path: 'confirm', state: 'failed', error_code: 'http_422', n: 2, last_at: '2031-06-12T08:41:00Z' },
          { path: 'confirm', state: 'ambiguous', error_code: 'timeout', n: 1, last_at: '2031-06-11T08:41:00Z' },
          { path: 'issue', state: 'failed', error_code: 'bounce', n: 4, last_at: '2031-06-10T08:41:00Z' },
        ],
        apply_errors_30d: [{ code: 'timeout', n: 3 }, { code: 'parse', n: 1 }],
        alerts: [],
        worker: { lease_until: null, retention_day: null, issues_retention_day: null },
        other_mail_seen: { utc_day: 0, month: 0 },
      },
      error: null,
    });
    const h = await nl.adminNlHealth();
    expect(h.failures.map((f) => f.errorCode)).toEqual(['http_422', 'timeout', 'bounce']);
    expect(h.applyErrors).toEqual([{ code: 'timeout', n: 3 }, { code: 'parse', n: 1 }]);
    rpc.mockResolvedValueOnce({
      data: {
        as_of: 'x',
        failures: [{ path: 'confirm', state: 'failed', error_code: 'hidden', n: 9, last_at: 'x' }],
        apply_errors: [{ code: 'hidden', n: 9 }],
        alerts: [], worker: {}, other_mail_seen: {},
      },
      error: null,
    });
    const wrong = await nl.adminNlHealth();
    expect(wrong.failures).toEqual([]);
    expect(wrong.applyErrors).toEqual([]);
  });

  it('adminNlStats maps budget; forbidden envelope throws', async () => {
    rpc.mockResolvedValueOnce({
      data: {
        budget: {
          utc_day: '2031-06-15', limit_day: 100, limit_month: 3000, other_senders_day: 5, other_senders_month: 5,
          day_used: { confirm: 4, report: 1, issue: 0 }, month_used: { confirm: 0, report: 0, issue: 0 },
        },
        provider_backlog: 0,
      },
      error: null,
    });
    const s = await nl.adminNlStats();
    expect(s.budget.dayUsed.issue).toBe(0);
    expect(s.budget.otherSendersDay).toBe(5);
    rpc.mockResolvedValueOnce({ data: { ok: false, code: 'forbidden' }, error: null });
    await expect(nl.adminNlStats()).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('PostgREST errors', () => {
  it('maps forbidden, post_only and 22P02', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'forbidden' } });
    await expect(nl.adminNlOverview()).rejects.toMatchObject({ code: 'forbidden' });
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'post_only' } });
    await expect(nl.adminNlSubscribers({ query: '', status: null, includeTests: false, cursor: null })).rejects.toMatchObject({ code: 'unknown' });
    rpc.mockResolvedValueOnce({ data: null, error: { code: '22P02', message: 'invalid' } });
    await expect(nl.adminNlRemove(PID)).rejects.toMatchObject({ code: 'unknown' });
  });
});

describe('source guard', () => {
  it('has no GET/HEAD rpc options and no console usage', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(join(dir, 'adminNewsletter.ts'), 'utf8');
    expect(src).not.toMatch(/\b(get|head)\s*:\s*true\b/);
    expect(src).not.toMatch(/console\./);
  });
});