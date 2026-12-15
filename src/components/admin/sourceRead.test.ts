// #288: last read attempt vs last success; human run status labels (admin Sources tab).
import { describe, expect, it } from 'vitest';
import type { SourceRun } from '@/lib/data/adminQueue';
import { dayLabel, localTime } from '@/lib/time/pacific';
import { ago } from './format';
import { lastReadLine, lastSuccessLine, runCounts, runOutcomeSummary, runStatusLabel } from './sourceRead';

const PT = 'America/Los_Angeles';
const NOW = Date.parse('2026-11-01T20:00:00Z');
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const stamp = (finishedAt: string) => `${dayLabel(finishedAt, PT)} ${localTime(Date.parse(finishedAt), PT)}`;

function run(over: Partial<SourceRun> = {}): SourceRun {
  return { status: 'ok', finishedAt: iso(2 * 60_000), found: 4, new: 0, changed: 0, errorCode: null, ...over };
}

describe('runStatusLabel', () => {
  it.each([
    ['ok', null, 'Succeeded'],
    ['partial', null, 'Partial read'],
    ['not_modified', null, 'Unchanged'],
    ['robots_blocked', 'robots_disallowed', 'Blocked by source rules (robots_disallowed)'],
    ['http_error', 'http_500', 'Could not fetch calendar (http_500)'],
    ['http_error', 'site_block', 'Could not fetch calendar (site_block)'],
    ['parse_error', 'layout_changed', 'Could not read calendar format (layout_changed)'],
    ['anomaly', 'x', 'Unusual result (x)'],
    ['skipped', null, 'Skipped'],
    ['bogus', null, 'Unknown'],
  ] as const)('%s + %s → %s', (status, errorCode, label) => {
    expect(runStatusLabel(status, errorCode)).toBe(label);
  });
});

describe('runCounts', () => {
  it('ok/partial only; includes new to the feed and changed when positive', () => {
    expect(runCounts(run({ status: 'ok', found: 12, new: 3, changed: 2 }))).toBe('12 found, 3 new to the feed, 2 changed');
    expect(runCounts(run({ status: 'partial', found: 7, changed: 1 }))).toBe('7 found, 1 changed');
    expect(runCounts(run({ found: 7, changed: 0 }))).toBe('7 found');
  });
  it('never counts on error, unchanged, skipped, or unknown', () => {
    expect(runCounts(run({ status: 'not_modified', found: 0 }))).toBe('');
    expect(runCounts(run({ status: 'http_error', found: 0 }))).toBe('');
    expect(runCounts(run({ status: 'anomaly', found: 0 }))).toBe('');
    expect(runCounts(run({ status: 'skipped', found: 0 }))).toBe('');
    expect(runCounts({ ...run({ status: 'bogus' }), found: 9 })).toBe('');
  });
});

describe('runOutcomeSummary', () => {
  it('matches the Last read and Run now done suffix', () => {
    expect(runOutcomeSummary(run({ found: 10, changed: 1, status: 'partial' }))).toBe('Partial read · 10 found, 1 changed');
    expect(runOutcomeSummary(run({ status: 'http_error', found: 0, errorCode: 'http_500' }))).toBe('Could not fetch calendar (http_500)');
  });
});

describe('lastReadLine', () => {
  it('No read recorded when there is no run history', () => {
    expect(lastReadLine(undefined)).toBe('Last read · No read recorded');
  });
  it('Pacific attempt time, label, and counts (not last success)', () => {
    const finishedAt = iso(90 * 60_000);
    expect(lastReadLine(run({ status: 'partial', finishedAt, found: 10, changed: 1 }))).toBe(
      `Last read · ${stamp(finishedAt)} · Partial read · 10 found, 1 changed`,
    );
  });
  it.each([
    ['not_modified', 'Unchanged'],
    ['http_error', 'Could not fetch calendar (http_500)'],
    ['parse_error', 'Could not read calendar format (layout_changed)'],
  ] as const)('no item counts for %s', (status, label) => {
    const finishedAt = iso(60_000);
    const errorCode = status === 'http_error' ? 'http_500' : status === 'parse_error' ? 'layout_changed' : null;
    expect(lastReadLine(run({ status, finishedAt, found: 0, changed: 0, errorCode }))).toBe(
      `Last read · ${stamp(finishedAt)} · ${label}`,
    );
    expect(lastReadLine(run({ status, finishedAt, found: 0, changed: 0, errorCode }))).not.toContain('found');
  });
});

describe('lastSuccessLine', () => {
  it('never when null', () => {
    expect(lastSuccessLine(null, NOW)).toBe('Last success · never');
  });
  it('relative ago from lastSuccessAt', () => {
    expect(lastSuccessLine(iso(3 * 60 * 60_000), NOW)).toBe(`Last success · ${ago(iso(3 * 60 * 60_000), NOW)}`);
  });
});