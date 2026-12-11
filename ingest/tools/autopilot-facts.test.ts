// AC-M2a-05: facts builder counts match the site's lists and fail closed on SQL errors.
import { chmodSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { countLists } from '@/lib/lists';
import { mapEvent, type EventRow } from '@/lib/data/mapEvent';
import { buildFacts, runCli } from './autopilot-facts';
import { sql } from './manualDb';

type Sql = typeof sql;

const since = new Date('2026-11-29T08:00:00Z');
const until = new Date('2026-11-30T08:00:00Z');

const rows: EventRow[] = [
  {
    id: '11111111-1111-4111-8111-111111111101', slug: 'kids-story', title: 'Story time', summary: '', starts_at: '2026-12-01T17:00:00Z',
    ends_at: '2026-12-01T18:00:00Z', all_day: false, start_date: null, end_date: null, time_known: true, venue: 'Library',
    address: null, town: 'Truckee', area: 'truckee', lat: null, lng: null, categories: ['kids'], price_kind: 'free',
    price_min: null, price_max: null, age: 'family', featured: false, url: 'https://example.test/k', ticket_url: null,
    sources: ['Truckee Library'],
  },
  {
    id: '11111111-1111-4111-8111-111111111102', slug: 'jazz-night', title: 'Jazz', summary: '', starts_at: '2026-12-02T03:00:00Z',
    ends_at: null, all_day: false, start_date: null, end_date: null, time_known: true, venue: 'Bar', address: null,
    town: 'Truckee', area: 'truckee', lat: null, lng: null, categories: ['music'], price_kind: 'paid', price_min: 10,
    price_max: null, age: '21_plus', featured: false, url: null, ticket_url: null, sources: ['Crystal Bay Casino'],
  },
];

const pendingRow = {
  id: '22222222-2222-4222-8222-222222222201', title: 'Pending show', starts_at: '2026-12-05T03:00:00Z', ends_at: null,
  venue: 'Hall', town: 'Truckee', organizer_url: 'https://example.test/o', ticket_url: null, confidence: 55,
  sources: ['libcal-truckee'], source_ok_48h: true, created_at: '2026-11-28T00:00:00Z', status: 'pending',
  reject_reason: null,
};

const regionRejectRow = {
  ...pendingRow,
  id: '33333333-3333-4333-8333-333333333301', title: 'Nevada City Victorian Christmas', status: 'rejected' as const,
  reject_reason: 'out_of_region', sources: ['visit-lake-tahoe'],
};

const dupOpen = {
  card_id: '44444444-4444-4444-8444-444444444401',
  a: {
    id: '55555555-5555-4555-8555-555555555501', title: 'Dup A', starts_at: '2026-12-10T03:00:00Z', ends_at: null,
    venue: 'A', town: 'Truckee', organizer_url: 'https://example.test/a', ticket_url: null, confidence: 50,
    sources: ['crystal-bay-casino'], source_ok_48h: true, created_at: '2026-11-20T00:00:00Z',
  },
  b: {
    id: '55555555-5555-4555-8555-555555555502', title: 'Dup B', starts_at: '2026-12-10T04:00:00Z', ends_at: null,
    venue: 'B', town: 'Truckee', organizer_url: 'https://example.test/b', ticket_url: null, confidence: 50,
    sources: ['moodys-bistro'], source_ok_48h: true, created_at: '2026-11-20T00:00:00Z',
  },
};

const dupBlockedSide = {
  card_id: '66666666-6666-4666-8666-666666666601',
  a: dupOpen.a,
  b: { ...dupOpen.b, id: pendingRow.id },
};

const dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs.length = 0; });

function mockSql(opts: {
  fail?: boolean; newIds?: string[]; blockedIds?: string[]; dupCards?: typeof dupOpen[];
  candRows?: (typeof pendingRow)[]; stats?: unknown;
} = {}): Sql {
  const newIds = opts.newIds ?? [rows[0]!.id, pendingRow.id];
  const blockedIds = opts.blockedIds ?? [pendingRow.id];
  const dupCards = opts.dupCards ?? [dupOpen];
  const candRows = opts.candRows ?? [pendingRow, regionRejectRow];
  return vi.fn(async (q: string) => {
    if (opts.fail) throw new Error('sql failed');
    const t = q.toLowerCase();
    if (t.includes('list_events')) return rows as unknown[];
    if (t.includes('published_at >=') && t.includes('from public.events')) return newIds.map((id) => ({ id }));
    if (t.includes('ai_bots_blocked') && t.includes('distinct')) {
      return blockedIds.map((event_id) => ({ event_id }));
    }
    if (t.includes('rule:%') && t.includes('event_changes')) {
      return [{ rejected_24h: 2, published: 3, pending: 1 }];
    }
    if (t.includes('finished_at >=') && t.includes('source_runs')) return [];
    if (t.includes('group by kind') && t.includes('review_cards')) return [];
    if (t.includes('rule:region')) return candRows;
    if (t.includes('possible_duplicate') && t.includes('other_event_id')) {
      return dupCards.map((d) => ({
        card_id: d.card_id,
        a_id: d.a.id, a_title: d.a.title, a_starts_at: d.a.starts_at, a_ends_at: d.a.ends_at,
        a_venue: d.a.venue, a_town: d.a.town, a_organizer_url: d.a.organizer_url, a_ticket_url: d.a.ticket_url,
        a_confidence: d.a.confidence, a_created_at: d.a.created_at, a_sources: d.a.sources, a_source_ok: d.a.source_ok_48h,
        b_id: d.b.id, b_title: d.b.title, b_starts_at: d.b.starts_at, b_ends_at: d.b.ends_at,
        b_venue: d.b.venue, b_town: d.b.town, b_organizer_url: d.b.organizer_url, b_ticket_url: d.b.ticket_url,
        b_confidence: d.b.confidence, b_created_at: d.b.created_at, b_sources: d.b.sources, b_source_ok: d.b.source_ok_48h,
      }));
    }
    if (t.includes('held_runs')) return [];
    if (t.includes('private.dedupe_stats')) return opts.stats === undefined ? [] : [{ s: opts.stats }];
    return [];
  }) as unknown as Sql;
}

describe('AC-M2a-05 buildFacts', () => {
  it('upcoming equals countLists; new_count uses published_at window', async () => {
    const mapped = rows.map(mapEvent);
    const counts = countLists(mapped);
    const { facts } = await buildFacts({ sql: mockSql() }, since, until);
    for (const list of facts.lists) {
      expect(list.upcoming).toBe(counts[list.slug]);
    }
    const kids = facts.lists.find((l) => l.slug === 'kids');
    expect(kids?.new_count).toBe(1);
    const music = facts.lists.find((l) => l.slug === 'music');
    expect(music?.new_count).toBe(0);
  });

  it('a LibCal-contributed pending event lands only in regex_only', async () => {
    const { candidates } = await buildFacts({ sql: mockSql() }, since, until);
    expect(candidates.regex_only.some((c) => c.id === pendingRow.id)).toBe(true);
    expect(candidates.pending.some((c) => c.id === pendingRow.id)).toBe(false);
  });

  it('AC-M2a-07 rule:region reject without moderated_at is in region_rejects_7d', async () => {
    const { candidates } = await buildFacts({ sql: mockSql() }, since, until);
    expect(candidates.region_rejects_7d.some((c) => c.id === regionRejectRow.id)).toBe(true);
    expect(candidates.pending.some((c) => c.id === regionRejectRow.id)).toBe(false);
  });

  it('AC-S2-12 facts no longer emit dup_cards: the duplicate guard owns duplicates (an open card is not a candidate, AI-blocked or not)', async () => {
    const sqlMock = mockSql();
    const { candidates } = await buildFacts({ sql: sqlMock }, since, until);
    expect('dup_cards' in candidates).toBe(false);
    expect(JSON.stringify(candidates)).not.toContain('dup_cards');
    expect(JSON.stringify(candidates)).not.toContain(dupOpen.card_id);
    const blocked = await buildFacts({ sql: mockSql({ dupCards: [dupBlockedSide] }) }, since, until);
    expect('dup_cards' in blocked.candidates).toBe(false);
  });

  it('AC-S2-12 facts no longer query open duplicate cards (the dupRows query is gone)', async () => {
    const sqlMock = mockSql();
    await buildFacts({ sql: sqlMock }, since, until);
    const texts = (sqlMock as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]).toLowerCase());
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.some((t) => t.includes('possible_duplicate') && t.includes('other_event_id'))).toBe(false);
    // the other candidate lists are unchanged
    const { candidates } = await buildFacts({ sql: mockSql() }, since, until);
    expect(candidates.pending.length + candidates.regex_only.length).toBeGreaterThan(0);
    expect(candidates.region_rejects_7d.some((c) => c.id === regionRejectRow.id)).toBe(true);
  });

  it('AC-M2a-07 new_top title from AI-blocked source is withheld', async () => {
    const kid = rows[0]!.id;
    const { facts } = await buildFacts({ sql: mockSql({ newIds: [kid], blockedIds: [kid] }) }, since, until);
    const allTop = facts.lists.flatMap((l) => l.new_top);
    const hit = allTop.find((t) => t.title.includes('withheld'));
    expect(hit).toBeDefined();
    expect(hit?.title).toBe('(title withheld: source blocks AI)');
  });

  const stats = (merged: unknown[]) => ({
    merged_auto: 12, waiting: 3, not_same: 1, mode: 'on', last_run_at: '2026-11-30T07:00:00Z', hours_since_run: 1.5, merged,
  });

  it('AC-S4-01 facts.duplicates comes from private.dedupe_stats(since)', async () => {
    const sql = mockSql({
      stats: stats([
        { loser_id: rows[0]!.id, survivor_id: rows[1]!.id, title: 'Jazz', day: '2026-12-12' },
        { loser_id: dupOpen.a.id, survivor_id: dupOpen.b.id, title: 'Story time', day: '2026-12-09' },
      ]),
      blockedIds: [],
    });
    const { facts } = await buildFacts({ sql }, since, until);
    const call = (sql as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => c[0])
      .find((q) => q.toLowerCase().includes('private.dedupe_stats'));
    expect(call).toBeDefined();
    expect(call).toContain(`'${since.toISOString()}'::timestamptz`);
    expect(call!.toLowerCase()).toMatch(/\bas s\b/);
    expect(facts.duplicates).toEqual({
      merged_auto: 12, waiting: 3, not_same: 1, mode: 'on', hours_since_run: 1.5,
      merged: [{ title: 'Jazz', day: '2026-12-12' }, { title: 'Story time', day: '2026-12-09' }],
    });
  });

  it('AC-S4-01 a merged row whose loser or survivor is AI-blocked gets the withheld title', async () => {
    const blockedLoser = '77777777-7777-4777-8777-777777777701';
    const blockedSurvivor = '77777777-7777-4777-8777-777777777702';
    const { facts } = await buildFacts({
      sql: mockSql({
        blockedIds: [blockedLoser, blockedSurvivor],
        stats: stats([
          { loser_id: blockedLoser, survivor_id: rows[0]!.id, title: 'Loser secret', day: '2026-12-11' },
          { loser_id: rows[1]!.id, survivor_id: blockedSurvivor, title: 'Survivor secret', day: '2026-12-12' },
          { loser_id: rows[1]!.id, survivor_id: rows[0]!.id, title: 'Open show', day: '2026-12-13' },
        ]),
      }),
    }, since, until);
    expect(facts.duplicates.merged).toEqual([
      { title: '(title withheld: source blocks AI)', day: '2026-12-11' },
      { title: '(title withheld: source blocks AI)', day: '2026-12-12' },
      { title: 'Open show', day: '2026-12-13' },
    ]);
    expect(JSON.stringify(facts.duplicates)).not.toMatch(/secret/i);
  });

  it('AC-S4-01 never-run guard keeps hours_since_run null; mode off passes through', async () => {
    const { facts } = await buildFacts({
      sql: mockSql({ stats: { merged_auto: 0, waiting: 2, not_same: 0, mode: 'off', last_run_at: null, hours_since_run: null, merged: [] } }),
    }, since, until);
    expect(facts.duplicates).toEqual({ merged_auto: 0, waiting: 2, not_same: 0, mode: 'off', hours_since_run: null, merged: [] });
  });

  it('SQL error exits 1 and writes no output files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tv-facts-'));
    chmodSync(dir, 0o700);
    dirs.push(dir);
    const code = await runCli(['--since', since.toISOString(), '--until', until.toISOString(), '--out', dir], {
      sql: mockSql({ fail: true }),
      now: () => until,
    });
    expect(code).toBe(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('each failure case prints a fixed reason to stderr and never the raw error message', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await runCli(['--since', since.toISOString()], { sql: mockSql({}) })).toBe(1);
      expect(err).toHaveBeenLastCalledWith('autopilot-facts: missing --since or --out');

      expect(await runCli(['--since', 'not-a-date', '--out', '/tmp/x'], { sql: mockSql({}) })).toBe(1);
      expect(err).toHaveBeenLastCalledWith('autopilot-facts: unparseable --since or --until date');

      const code = await runCli(['--since', since.toISOString(), '--until', until.toISOString(), '--out', '/tmp/x'], {
        sql: mockSql({ fail: true }),
      });
      expect(code).toBe(1);
      expect(err).toHaveBeenLastCalledWith('autopilot-facts: build or write failed (Error)');
      expect(err.mock.calls.flat().join(' ')).not.toMatch(/sql failed/);
    } finally {
      err.mockRestore();
    }
  });
});