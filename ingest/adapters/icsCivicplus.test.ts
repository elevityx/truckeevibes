// S1.9 icsCivicplus (AC-M1-23's "empty calendars are valid" is a DB rule; here: ok with 0 items).
import { describe, expect, it } from 'vitest';
import { adapter } from './icsCivicplus';
import { sha256Hex } from './common';
import { fakePolite, fixture, source } from '../testing/fakes';

const NOW = new Date('2026-10-15T12:00:00Z');
const ctx = (net: ReturnType<typeof fakePolite>, catIds: number[]) =>
  ({ source: source({ slug: 'parks-sample', family: 'ics_civicplus', config: { base: 'https://parks.example.test', catIds }, allowed_hosts: ['parks.example.test'] }), fetch: net.fetch as never, now: NOW });

describe('icsCivicplus', () => {
  it('requests one iCalendar.aspx feed per catID', async () => {
    const net = fakePolite((u) => ({ body: fixture(u.searchParams.get('catID') === '14' ? 'civicplus/cat_one.ics' : 'civicplus/empty.ics') }));
    const r = await adapter.fetch(ctx(net, [14, 23]));
    expect(net.urls()).toEqual([
      'https://parks.example.test/common/modules/iCalendar/iCalendar.aspx?catID=14&feed=calendar',
      'https://parks.example.test/common/modules/iCalendar/iCalendar.aspx?catID=23&feed=calendar',
    ]);
    expect(net.calls.every((c) => c.kind === 'feed')).toBe(true);
    expect(r).toMatchObject({ status: 'ok', inventoryComplete: true, inventorySeriesComplete: true, coveredFrom: '2026-10-15', coveredUntil: '2027-10-17' });
    expect(r.items).toHaveLength(1);
    expect(r.items[0].startsAt).toBe('2026-10-24T17:00:00Z');
  });
  it('keeps a previously parsed category when the next response is malformed, with no absence evidence', async () => {
    const net = fakePolite((u) => ({ body: u.searchParams.get('catID') === '14' ? fixture('civicplus/cat_one.ics') : '<html>Unavailable</html>' }));
    const r = await adapter.fetch(ctx(net, [14, 23, 24]));
    expect(r).toMatchObject({ status: 'ok', errorCode: 'partial_calendar', errorDetail: 'category_parse', coveredFrom: '2026-10-15', coveredUntil: '2026-10-15' });
    expect(r.items).toHaveLength(1);
    expect(net.calls).toHaveLength(2);
  });
  it('combines all categories before certifying which series can have unexpanded rules', async () => {
    const net = fakePolite(u => ({ body: fixture('ics/rrule_weekly.ics').replace('rrule-weekly@example.test',
      u.searchParams.get('catID') === '23' ? 'b@example.test' : 'a@example.test') }));
    const r = await adapter.fetch(ctx(net, [14, 23, 24]));
    expect(r.inventoryRuleHashes).toEqual([sha256Hex('a@example.test'), sha256Hex('b@example.test')].sort());
    expect(r.inventoryComplete).toBe(true);
    expect(r.inventorySeriesComplete).toBeUndefined();
  });
  it('one malformed event makes the combined read observations-only', async () => {
    const net = fakePolite(u => ({ body: fixture(u.searchParams.get('catID') === '14' ? 'ics/tzid_unknown.ics' : 'civicplus/cat_one.ics') }));
    const r = await adapter.fetch(ctx(net, [14, 23]));
    expect(r.items).toHaveLength(1);
    expect(r).toMatchObject({ errorCode: 'partial_calendar', coveredFrom: '2026-10-15', coveredUntil: '2026-10-15' });
    expect(r.inventoryComplete).toBeUndefined();
    expect(r.inventoryRuleHashes).toBeUndefined();
  });
  it('zero configured categories cannot certify an empty source-wide inventory', async () => {
    await expect(adapter.fetch(ctx(fakePolite(() => ({ body: '' })), []))).rejects.toThrow('config_catIds_required');
  });
  it('all calendars empty -> ok with 0 items', async () => {
    const net = fakePolite(() => ({ body: fixture('civicplus/empty.ics') }));
    const r = await adapter.fetch(ctx(net, [14, 23, 24]));
    expect(r).toMatchObject({ status: 'ok', items: [], inventoryComplete: true, inventorySeriesComplete: true,
      coveredFrom: '2026-10-15', coveredUntil: '2027-10-17' });
  });
});

// A8-1: parser version bumped so source_event_versions shows which parser stored a row.
describe('icsCivicplus parser version', () => {
  it('is ics_civicplus.2', () => { expect(adapter.version).toBe('ics_civicplus.2'); });
});
