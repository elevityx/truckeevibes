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
  sources: ['libcal-truckee'], source_ok_48h: true, created_at: '2026-11-28T00:00:00Z',
};

const dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs.length = 0; });

function mockSql(opts: { fail?: boolean; newIds?: string[] } = {}): Sql {
  const newIds = opts.newIds ?? [rows[0]!.id];
  return vi.fn(async (q: string) => {
    if (opts.fail) throw new Error('sql failed');
    const t = q.toLowerCase();
    if (t.includes('list_events')) return rows as unknown[];
    if (t.includes('published_at')) return newIds.map((id) => ({ id }));
    if (t.includes('ai_bots_blocked')) return [{ event_id: pendingRow.id }];
    if (t.includes("status = 'pending'")) return [pendingRow];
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
});