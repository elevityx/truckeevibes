// S1.4 / S1.12 admin queue + health wrappers against a mocked Supabase client (RPC names, args, mapping, error mapping).
// Interface assumptions: functions are named adminQueue, adminCardOpen, adminDecideCard, adminUpdateEvent, adminSetEventStatus,
// adminUnlockField, adminSourceHealth, adminAddSuppression, adminLogActivity; adminDecideCard(card, decision, reason, reviewSeconds).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ rpc }) }));

import * as q from './adminQueue';
import { toDataError, userMessage } from './errors';
import { DataError } from './types';

const CARD = '00000000-0000-4000-8000-0000000000c1';
const EV = '00000000-0000-4000-8000-0000000000e1';

beforeEach(() => {
  // braces: returning the mock makes vitest call it as a teardown, which re-runs the rejecting implementation unhandled
  rpc.mockReset();
});

describe('adminQueue', () => {
  it('defaults to all kinds, 50 cards', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await q.adminQueue();
    expect(rpc).toHaveBeenCalledWith('admin_queue', { p_kind: null, p_limit: 50 });
  });
  it('passes a kind and clamps the limit to 1..100', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await q.adminQueue('held_run', 500);
    expect(rpc).toHaveBeenLastCalledWith('admin_queue', { p_kind: 'held_run', p_limit: 100 });
    await q.adminQueue('event', 0);
    expect(rpc).toHaveBeenLastCalledWith('admin_queue', { p_kind: 'event', p_limit: 1 });
  });
  it('maps an event card to camelCase', async () => {
    rpc.mockResolvedValue({
      data: [{
        id: CARD, kind: 'event', created_at: '2026-11-05T01:00:00Z', opened_at: null, source_id: 's1',
        event: {
          id: EV, slug: 'x', title: 'T', summary: 'S', status: 'pending', starts_at: '2026-11-06T02:00:00Z', ends_at: null,
          all_day: false, time_known: true, confidence: 0.7, venue: 'V', address: 'A', town: 'Truckee', area: 'truckee',
          categories: ['music'], price_kind: 'free', age: 'all_ages', organizer_url: 'https://o.test/', ticket_url: null,
          locked_fields: ['title'],
        },
        sources: [{ name: 'Alibi', class: 'venue', trust: 'review', source_url: 'https://a.test/e' }],
        duplicates: [{ id: 'd1', title: 'Dup', starts_at: '2026-11-06T02:00:00Z', status: 'published' }],
        other_event: null, held_run: null,
      }],
      error: null,
    });
    const [c] = await q.adminQueue();
    expect(c.id).toBe(CARD);
    expect(c.kind).toBe('event');
    expect(c.createdAt).toBe('2026-11-05T01:00:00Z');
    expect(c.openedAt).toBeNull();
    expect(c.event?.startsAt).toBe('2026-11-06T02:00:00Z');
    expect(c.event?.priceKind).toBe('free');
    expect(c.event?.lockedFields).toEqual(['title']);
    expect(c.event?.confidence).toBe(0.7);
    expect(c.sources).toEqual([{ name: 'Alibi', class: 'venue', trust: 'review', sourceUrl: 'https://a.test/e' }]);
    expect(c.duplicates).toEqual([{ id: 'd1', title: 'Dup', startsAt: '2026-11-06T02:00:00Z', status: 'published' }]);
    expect(c.otherEvent).toBeNull();
    expect(c.heldRun).toBeNull();
  });
  it('maps a held_run card (no event)', async () => {
    rpc.mockResolvedValue({
      data: [{
        id: CARD, kind: 'held_run', created_at: 'c', opened_at: 'o', source_id: 's1', event: null, sources: [], duplicates: [], other_event: null,
        held_run: { run_id: 'r1', status: 'pending', summary: { reason: 'drop' }, item_count: 12, sample: ['A', 'B'] },
      }],
      error: null,
    });
    const [c] = await q.adminQueue('held_run');
    expect(c.event).toBeNull();
    expect(c.heldRun).toEqual({ runId: 'r1', status: 'pending', summary: { reason: 'drop' }, itemCount: 12, sample: ['A', 'B'] });
    expect(c.openedAt).toBe('o');
  });
  it('tolerates missing arrays and null data', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    expect(await q.adminQueue()).toEqual([]);
    rpc.mockResolvedValue({ data: [{ id: CARD, kind: 'source_budget', created_at: 'c', opened_at: null, source_id: 's' }], error: null });
    const [c] = await q.adminQueue();
    expect(c.sources).toEqual([]);
    expect(c.duplicates).toEqual([]);
    expect(c.event).toBeNull();
  });
});

describe('adminCardOpen / adminDecideCard', () => {
  beforeEach(() => rpc.mockResolvedValue({ data: null, error: null }));

  it('admin_card_open takes p_card', async () => {
    await q.adminCardOpen(CARD);
    expect(rpc).toHaveBeenCalledWith('admin_card_open', { p_card: CARD });
  });
  it('admin_decide_card sends the four named args', async () => {
    await q.adminDecideCard(CARD, 'reject', 'not local', 42);
    expect(rpc).toHaveBeenCalledWith('admin_decide_card', { p_card: CARD, p_decision: 'reject', p_reason: 'not local', p_review_seconds: 42 });
  });
  it('a missing reason is sent as null', async () => {
    await q.adminDecideCard(CARD, 'approve', undefined, 3);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_reason: null });
  });
  it('review seconds are an integer clamped to 0..600 (the column is integer)', async () => {
    for (const [given, sent] of [[12.6, 13], [-5, 0], [9999, 600], [Number.NaN, 0]] as const) {
      rpc.mockClear();
      await q.adminDecideCard(CARD, 'ack', null, given);
      expect(rpc.mock.calls[0][1].p_review_seconds).toBe(sent);
    }
  });
  it.each(['approve', 'reject', 'merge', 'distinct', 'accept', 'discard', 'ack'] as const)('passes decision %s through', async (d) => {
    await q.adminDecideCard(CARD, d, null, 1);
    expect(rpc.mock.calls[0][1].p_decision).toBe(d);
  });
});

describe('error mapping', () => {
  const cases: Array<[string, unknown, string]> = [
    ['not_pending', { message: 'not_pending' }, 'not_pending'],
    ['stale held run', { message: 'stale' }, 'stale'],
    ['forbidden', { message: 'forbidden', code: '42501' }, 'forbidden'],
    ['not_found', { message: 'not_found' }, 'not_found'],
    ['invalid_input', { message: 'invalid_input' }, 'invalid_input'],
    ['source_not_permitted', { message: 'source_not_permitted' }, 'source_not_permitted'],
    ['anything else', { message: 'duplicate key value violates' }, 'unknown'],
  ];
  it.each(cases)('decide: %s', async (_n, error, code) => {
    rpc.mockResolvedValue({ data: null, error });
    const err = await q.adminDecideCard(CARD, 'accept', null, 5).catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe(code);
  });
  it('every wrapper wraps errors (a TypeError becomes network)', async () => {
    rpc.mockRejectedValue(new TypeError('Failed to fetch'));
    const calls = [
      () => q.adminQueue(), () => q.adminCardOpen(CARD), () => q.adminSourceHealth(), () => q.adminUnlockField(EV, 'title'),
      () => q.adminSetEventStatus(EV, 'hidden', 'r'), () => q.adminUpdateEvent(EV, { title: 'x' }),
      () => q.adminAddSuppression('host', 'x.test', 'r'), () => q.adminLogActivity('takedown', 30),
    ];
    for (const c of calls) {
      const err = await c().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DataError);
      expect((err as DataError).code).toBe('network');
    }
  });
});

describe('event admin RPCs', () => {
  beforeEach(() => rpc.mockResolvedValue({ data: null, error: null }));
  it('names and args match S1.4', async () => {
    await q.adminUpdateEvent(EV, { title: 'New' });
    expect(rpc).toHaveBeenLastCalledWith('admin_update_event', { p_event: EV, p_patch: { title: 'New' } });
    await q.adminSetEventStatus(EV, 'hidden', 'dup');
    expect(rpc).toHaveBeenLastCalledWith('admin_set_event_status', { p_event: EV, p_status: 'hidden', p_reason: 'dup' });
    await q.adminUnlockField(EV, 'title');
    expect(rpc).toHaveBeenLastCalledWith('admin_unlock_field', { p_event: EV, p_field: 'title' });
    await q.adminAddSuppression('host', 'x.test', 'source request');
    expect(rpc).toHaveBeenLastCalledWith('admin_add_suppression', { p_kind: 'host', p_value: 'x.test', p_reason: 'source request' });
    await q.adminLogActivity('source_decision', 45);
    expect(rpc).toHaveBeenLastCalledWith('admin_log_activity', { p_kind: 'source_decision', p_seconds: 45 });
  });
});

describe('adminSourceHealth', () => {
  it('calls admin_source_health with no args and maps a row to SourceHealthRow', async () => {
    rpc.mockResolvedValue({
      data: [{
        slug: 'tdrpd', name: 'TDRPD', enabled: true, trust: 'auto', strict_auto: false, max_cards_7d: null,
        ingest_disposition: 'permitted', terms_recheck_at: '2027-10-14T00:00:00Z', cadence: '168h',
        consecutive_failures: 0, last_success_at: '2026-11-01T12:00:00Z',
        last_runs: [{ status: 'ok', finished_at: '2026-11-01T12:00:00Z', found: 0, new: 0, changed: 0, error_code: null }],
        open_cards_7d: 2, open_cards_14d: 3, held_runs_pending: 1,
      }],
      error: null,
    });
    const rows = await q.adminSourceHealth();
    expect(rpc).toHaveBeenCalledWith('admin_source_health');
    expect(rows).toEqual([{
      slug: 'tdrpd', name: 'TDRPD', enabled: true, trust: 'auto', strictAuto: false, maxCards7d: null, ingestDisposition: 'permitted',
      termsRecheckAt: '2027-10-14T00:00:00Z', cadence: '168h', consecutiveFailures: 0, lastSuccessAt: '2026-11-01T12:00:00Z',
      lastRuns: [{ status: 'ok', finishedAt: '2026-11-01T12:00:00Z', found: 0, new: 0, changed: 0, errorCode: null }],
      openCards7d: 2, openCards14d: 3, heldRunsPending: 1,
      // Sources V2 (AC-SV2-30): absent fields map to defaults, so a DB without the migration still maps
      manualOnly: false, automationRestricted: false, nextDueAt: null, lastGrantAt: null, forceDueAt: null, forceDueServedAt: null,
      readRequestedAt: null, readRequestServedAt: null, requestGrant: null,
    }]);
  });
  it('maps the Sources V2 fields from snake_case (AC-SV2-30)', async () => {
    rpc.mockResolvedValue({
      data: [{
        slug: 'bar-of-america', name: 'Bar of America', enabled: true, trust: 'review', strict_auto: false, max_cards_7d: null,
        ingest_disposition: 'permitted', terms_recheck_at: '2027-10-14T00:00:00Z', cadence: '24h', consecutive_failures: 0,
        last_success_at: null, last_runs: [], open_cards_7d: 0, open_cards_14d: 0, held_runs_pending: 0,
        manual_only: true, automation_restricted: true, next_due_at: '2026-11-02T17:00:00Z', last_grant_at: '2026-11-01T17:00:00Z',
        force_due_at: '2026-11-01T18:00:00Z', force_due_served_at: '2026-11-01T18:10:00Z', read_requested_at: '2026-11-01T19:00:00Z',
        read_request_served_at: '2026-10-31T19:00:00Z', request_grant: { issued_at: '2026-11-01T19:05:00Z', live: 1 },
        force_due_gen: 4, read_request_gen: 9,
      }],
      error: null,
    });
    const [r] = await q.adminSourceHealth();
    expect(r).toMatchObject({
      manualOnly: true, automationRestricted: true, nextDueAt: '2026-11-02T17:00:00Z', lastGrantAt: '2026-11-01T17:00:00Z',
      forceDueAt: '2026-11-01T18:00:00Z', forceDueServedAt: '2026-11-01T18:10:00Z', readRequestedAt: '2026-11-01T19:00:00Z',
      readRequestServedAt: '2026-10-31T19:00:00Z', requestGrant: { issuedAt: '2026-11-01T19:05:00Z', live: true },
    });
    // the generation counters are not mapped (the UI reads request_grant instead)
    expect(r).not.toHaveProperty('forceDueGen');
    expect(r).not.toHaveProperty('readRequestGen');
    rpc.mockResolvedValue({ data: [{ slug: 's', name: 'S', request_grant: { issued_at: 'x', live: false } }], error: null });
    expect((await q.adminSourceHealth())[0].requestGrant).toEqual({ issuedAt: 'x', live: false });
  });
  it('PostgREST returns count(*) as a number or numeric string; both become numbers', async () => {
    rpc.mockResolvedValue({
      data: [{ slug: 's', name: 'S', enabled: false, trust: 'review', strict_auto: false, max_cards_7d: 3, ingest_disposition: 'unknown',
        terms_recheck_at: null, cadence: '24h', consecutive_failures: 0, last_success_at: null, last_runs: [],
        open_cards_7d: '4', open_cards_14d: 5, held_runs_pending: '0' }],
      error: null,
    });
    const [r] = await q.adminSourceHealth();
    expect(r.openCards7d).toBe(4);
    expect(r.openCards14d).toBe(5);
    expect(r.heldRunsPending).toBe(0);
    expect(r.lastRuns).toEqual([]);
  });
});

describe('adminOwnerMinutes7d (AC-M1-76 f)', () => {
  it('calls rpc admin_owner_minutes_7d with no args and returns a number', async () => {
    rpc.mockResolvedValue({ data: 4, error: null });
    expect(await q.adminOwnerMinutes7d()).toBe(4);
    expect(rpc).toHaveBeenCalledWith('admin_owner_minutes_7d');
  });
  it('accepts a numeric string', async () => {
    rpc.mockResolvedValue({ data: '4.0', error: null });
    expect(await q.adminOwnerMinutes7d()).toBe(4);
  });
  it('null data rejects with DataError unknown, never a fake 0', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await expect(q.adminOwnerMinutes7d()).rejects.toMatchObject({ code: 'unknown' });
    await expect(q.adminOwnerMinutes7d()).rejects.toBeInstanceOf(DataError);
  });
  it('a 42501 error maps to forbidden', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'forbidden' } });
    await expect(q.adminOwnerMinutes7d()).rejects.toMatchObject({ code: 'forbidden' });
  });
});

// ---- Duplicate Guard S3 (Spec_Duplicate_Guard §4 S3; AC-S3-01..06 data layer) ----
const EV2 = '00000000-0000-4000-8000-0000000000e2';
const evRow = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, slug: `s-${id.slice(-2)}`, title, summary: '', status: 'published', starts_at: '2026-12-17T02:00:00Z', ends_at: null,
  all_day: false, time_known: true, confidence: null, venue: 'Alibi Ale Works', address: null, town: 'Truckee', area: 'truckee',
  categories: [], price_kind: 'free', age: 'all_ages', organizer_url: null, ticket_url: null, locked_fields: [], ...extra,
});

describe('S3 dup card mapping (match, otherEvent, otherSources)', () => {
  const dupCard = (over: Record<string, unknown> = {}) => ({
    id: CARD, kind: 'possible_duplicate', created_at: 'c', opened_at: null, source_id: null,
    match: 'one has no place · same start · title 0.61',
    event: evRow(EV, 'B newer', { venue: null, town: null, organizer_url: 'https://o.test/' }),
    other_event: evRow(EV2, 'A older', { all_day: true, ticket_url: 'https://t.test/' }),
    sources: [{ name: 'Truckee Chamber', class: 'aggregator', trust: 'review', source_url: 'https://c.test/e' }],
    other_sources: [{ name: 'Alibi Ale Works', class: 'venue', trust: 'review', source_url: null }],
    duplicates: [], held_run: null, ...over,
  });
  it('maps match', async () => {
    rpc.mockResolvedValue({ data: [dupCard()], error: null });
    const [c] = await q.adminQueue('possible_duplicate');
    expect(c.match).toBe('one has no place · same start · title 0.61');
  });
  it('a null or missing match maps to null', async () => {
    rpc.mockResolvedValue({ data: [dupCard({ match: null })], error: null });
    expect((await q.adminQueue())[0].match).toBeNull();
    const { match: _m, ...rest } = dupCard(); // eslint-disable-line @typescript-eslint/no-unused-vars
    rpc.mockResolvedValue({ data: [rest], error: null });
    expect((await q.adminQueue())[0].match).toBeNull();
  });
  it('maps other_event to the FULL event shape (same mapper as event)', async () => {
    rpc.mockResolvedValue({ data: [dupCard()], error: null });
    const [c] = await q.adminQueue();
    expect(c.otherEvent?.id).toBe(EV2);
    expect(c.otherEvent?.title).toBe('A older');
    expect(c.otherEvent?.startsAt).toBe('2026-12-17T02:00:00Z');
    expect(c.otherEvent?.allDay).toBe(true);
    expect(c.otherEvent?.venue).toBe('Alibi Ale Works');
    expect(c.otherEvent?.town).toBe('Truckee');
    expect(c.otherEvent?.ticketUrl).toBe('https://t.test/');
    expect(c.otherEvent?.priceKind).toBe('free');
    expect(c.otherEvent?.lockedFields).toEqual([]);
    expect(c.event?.venue).toBeNull();
    expect(c.event?.organizerUrl).toBe('https://o.test/');
  });
  it('maps other_sources like sources; missing other_sources is []', async () => {
    rpc.mockResolvedValue({ data: [dupCard()], error: null });
    const [c] = await q.adminQueue();
    expect(c.sources).toEqual([{ name: 'Truckee Chamber', class: 'aggregator', trust: 'review', sourceUrl: 'https://c.test/e' }]);
    expect(c.otherSources).toEqual([{ name: 'Alibi Ale Works', class: 'venue', trust: 'review', sourceUrl: null }]);
    rpc.mockResolvedValue({ data: [dupCard({ other_sources: undefined })], error: null });
    expect((await q.adminQueue())[0].otherSources).toEqual([]);
  });
});

describe('adminDupHistory (AC-S3-04, AC-S3-05)', () => {
  it('calls admin_queue with p_kind dup_history and p_limit 100', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await q.adminDupHistory();
    expect(rpc).toHaveBeenCalledWith('admin_queue', { p_kind: 'dup_history', p_limit: 100 });
  });
  it('maps an auto_merged row', async () => {
    rpc.mockResolvedValue({
      data: [{
        kind: 'auto_merged', at: '2026-12-03T20:00:00Z',
        loser: { id: EV2, title: 'Model Railroad', starts_at: '2026-12-03T23:00:00Z', ends_at: '2026-12-04T01:00:00Z', all_day: false, venue: 'Truckee Community Recreation Center' },
        survivor_id: EV, note: 'same title, place and time', undoable: true,
      }],
      error: null,
    });
    const [r] = await q.adminDupHistory();
    expect(r).toEqual({
      kind: 'auto_merged', at: '2026-12-03T20:00:00Z', loserId: EV2, survivorId: EV, title: 'Model Railroad',
      startsAt: '2026-12-03T23:00:00Z', endsAt: '2026-12-04T01:00:00Z', allDay: false, venue: 'Truckee Community Recreation Center',
      note: 'same title, place and time', undoable: true,
    });
  });
  it('auto_merged: null venue/ends_at and undoable false map through', async () => {
    rpc.mockResolvedValue({
      data: [{ kind: 'auto_merged', at: 'a', loser: { id: EV2, title: 'T', starts_at: 's', ends_at: null, all_day: true, venue: null }, survivor_id: EV, note: null, undoable: false }],
      error: null,
    });
    const [r] = await q.adminDupHistory();
    expect(r).toMatchObject({ kind: 'auto_merged', endsAt: null, allDay: true, venue: null, undoable: false });
  });
  it('maps a remembered row (both scopes)', async () => {
    rpc.mockResolvedValue({
      data: [
        { kind: 'remembered', event_lo: EV, event_hi: EV2, title_a: 'Ski Lesson Kids', title_b: 'Ski Lesson Adults', venue: 'Palisades Tahoe', scope: 'titles_at_venue', decided_at: 'd1' },
        { kind: 'remembered', event_lo: EV2, event_hi: CARD, title_a: 'X', title_b: 'Y', venue: null, scope: 'pair', decided_at: 'd2' },
      ],
      error: null,
    });
    const rows = await q.adminDupHistory();
    expect(rows[0]).toEqual({ kind: 'remembered', eventLo: EV, eventHi: EV2, titleA: 'Ski Lesson Kids', titleB: 'Ski Lesson Adults', venue: 'Palisades Tahoe', scope: 'titles_at_venue', decidedAt: 'd1' });
    expect(rows[1]).toMatchObject({ kind: 'remembered', venue: null, scope: 'pair', decidedAt: 'd2' });
  });
  it('null data is []; a 42501 maps to forbidden', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    expect(await q.adminDupHistory()).toEqual([]);
    rpc.mockResolvedValue({ data: null, error: { message: 'forbidden', code: '42501' } });
    await expect(q.adminDupHistory()).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('adminUnmergeEvent / adminForgetNotDuplicate', () => {
  it('admin_unmerge_event takes p_loser and returns the survivor id', async () => {
    rpc.mockResolvedValue({ data: EV, error: null });
    expect(await q.adminUnmergeEvent(EV2)).toBe(EV);
    expect(rpc).toHaveBeenCalledWith('admin_unmerge_event', { p_loser: EV2 });
  });
  it('admin_forget_not_duplicate takes p_a, p_b and returns the boolean', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    expect(await q.adminForgetNotDuplicate(EV, EV2)).toBe(true);
    expect(rpc).toHaveBeenCalledWith('admin_forget_not_duplicate', { p_a: EV, p_b: EV2 });
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await q.adminForgetNotDuplicate(EV, EV2)).toBe(false);
  });
  it('busy and not_undoable keep their codes (not unknown); not_undoable keeps its detail', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'busy', code: '55P03' } });
    await expect(q.adminUnmergeEvent(EV2)).rejects.toMatchObject({ code: 'busy' });
    rpc.mockResolvedValue({ data: null, error: { message: 'not_undoable', details: 'admin_changed', code: 'P0001' } });
    await expect(q.adminUnmergeEvent(EV2)).rejects.toMatchObject({ code: 'not_undoable', detail: 'admin_changed' });
    rpc.mockResolvedValue({ data: null, error: { message: 'busy' } });
    await expect(q.adminForgetNotDuplicate(EV, EV2)).rejects.toMatchObject({ code: 'busy' });
  });
  it('toDataError and userMessage (AC-S3-06)', () => {
    expect(toDataError({ message: 'busy' }).code).toBe('busy');
    expect(toDataError({ message: 'not_undoable' }).code).toBe('not_undoable');
    expect(userMessage(new DataError('busy' as never))).toBe('The duplicate check is running. Try again in a minute.');
    expect(userMessage(new DataError('not_undoable' as never))).toBe("That merge changed since, so it can't be undone here.");
  });
});
