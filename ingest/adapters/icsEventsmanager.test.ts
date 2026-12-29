// AC-M1-57 (A2): Alibi's site-wide Events Manager export.
import { describe, expect, it } from 'vitest';
import { adapter } from './icsEventsmanager';
import { sha256Hex } from './common';
import { DESC_SENTINEL, fakePolite, fixture, source } from '../testing/fakes';

const NOW = new Date('2026-10-15T12:00:00Z');
const ICS_URL = 'https://venue-one.example.test/events.ics';
const ctx = (net: ReturnType<typeof fakePolite>, over = {}) =>
  ({ source: source({ slug: 'venue-sample', family: 'ics_eventsmanager', config: { icsUrl: ICS_URL }, allowed_hosts: ['venue-one.example.test'], allowed_methods: ['feed'], ...over }), fetch: net.fetch as never, now: NOW });
const net200 = () => fakePolite(() => ({ body: fixture('ics/eventsmanager_sitewide.ics'), headers: { etag: 'W/"em1"', 'last-modified': 'Wed, 14 Oct 2026 10:00:00 GMT' } }));

describe('icsEventsmanager', () => {
  it('retains moved events from a Tribe list export under one occurrence key and observes only the returned facts', async () => {
    const run = (utc: string, epoch: string) => {
      const raw = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Test//EN','BEGIN:VEVENT',
        'UID:723-' + epoch + '-1797116400@venue-one.example.test','DTSTART:' + utc,
        'SUMMARY:Training day','URL:https://venue-one.example.test/event/training-day/',
        'END:VEVENT','END:VCALENDAR'].join('\r\n');
      const net = fakePolite(() => ({ body: raw }));
      return adapter.fetch(ctx(net, { config: { icsUrl: ICS_URL, icsFormat: 'tribe_list' } }));
    };
    const before = await run('20261212T180000Z', '1797098400');
    const after = await run('20261212T190000Z', '1797102000');
    expect(before.items[0].externalKey).toBe('723');
    expect(after.items[0].externalKey).toBe(before.items[0].externalKey);
    expect(after.items[0].startsAt).not.toBe(before.items[0].startsAt);
    expect(after.coveredUntil).toBe(after.coveredFrom);
    expect(after.inventoryComplete).toBeUndefined();
  });
  it('preserves separate dated slots and other UIDs; ambiguous post IDs cannot replace an observation', async () => {
    const row = (uid: string, path: string) => ['BEGIN:VEVENT', 'UID:' + uid, 'SUMMARY:Sample',
      'DTSTART:20261212T180000Z', 'URL:https://venue-one.example.test/' + path, 'END:VEVENT'];
    const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN',
      ...row('5-10-20@venue-one.example.test', 'event/practice/2026-12-12/'),
      ...row('5-30-40@venue-one.example.test', 'event/practice/2026-12-12/2/'),
      ...row('6-10-20@venue-one.example.test', 'event/race/'),
      ...row('6-30-40@venue-one.example.test', 'event/race/'),
      ...row('other@example.test', 'event/other/'), 'END:VCALENDAR'].join('\r\n');
    const r = await adapter.fetch(ctx(fakePolite(() => ({ body })), { config: { icsUrl: ICS_URL, icsFormat: 'tribe_list' } }));
    expect(r.items.map(i => i.externalKey).sort()).toEqual(['5/2026-12-12', '5/2026-12-12/2', 'other@example.test#']);
    expect(r.errorCode).toBe('partial_calendar');
    expect(r.errorDetail).toBe('ambiguous_id');
    expect(r.coveredUntil).toBe(r.coveredFrom);
  });
  it('keeps ongoing events but skips a finished event from the list and treats a broken row as partial', async () => {
    const row = (uid: string, start: string, end: string) => ['BEGIN:VEVENT', 'UID:' + uid, 'SUMMARY:Training',
      'DTSTART:' + start, 'DTEND:' + end, 'END:VEVENT'];
    const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN',
      ...row('past', '20261015T080000Z', '20261015T110000Z'),
      ...row('ongoing', '20261015T100000Z', '20261015T130000Z'),
      'BEGIN:VEVENT', 'UID:today-no-end', 'SUMMARY:Open house', 'DTSTART:20261015T090000Z', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:yesterday-no-end', 'SUMMARY:Open house', 'DTSTART:20261015T060000Z', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:broken', 'SUMMARY:Missing time', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const r = await adapter.fetch(ctx(fakePolite(() => ({ body })), { config: { icsUrl: ICS_URL, icsFormat: 'tribe_list' } }));
    expect(r.items.map(i => i.externalKey)).toEqual(['ongoing#', 'today-no-end#']);
    expect(r.errorCode).toBe('partial_calendar');
    expect(r.errorDetail).toBe('invalid_event');
    expect(r.coveredUntil).toBe(r.coveredFrom);
  });
  it('distinguishes a withdrawn RDATE series from a moved occurrence reverting to its RRULE', async () => {
    const uid = 'weekly@example.test';
    const raceKey = 'race#20270616T180000Z';
    const moved = ['BEGIN:VEVENT', `UID:${uid}`, 'SUMMARY:Moved race', 'RECURRENCE-ID:20270615T180000Z',
      'DTSTART:20270617T180000Z', 'END:VEVENT'];
    async function read(announced: boolean, now: Date) {
      const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${uid}`, 'SUMMARY:Regular race',
        'DTSTART:20261020T180000Z', 'RRULE:FREQ=WEEKLY', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:race', 'SUMMARY:Race', 'DTSTART:20261018T180000Z', 'RDATE:20261101T180000Z',
        ...(announced ? ['RDATE:20270616T180000Z'] : []), 'END:VEVENT',
        ...(announced ? moved : []), 'END:VCALENDAR'].join('\r\n');
      const net = fakePolite(() => ({ body }));
      const result = await adapter.fetch({ ...ctx(net), now });
      expect(net.calls).toHaveLength(1);
      expect(result.inventoryRuleHashes).toEqual([sha256Hex(uid)]);
      return result.items;
    }
    const key = `${uid}#20270615T180000Z`;
    const before = await read(true, NOW);
    expect(before.find(i => i.externalKey === key)?.startsAt).toBe('2027-06-17T18:00:00Z');
    expect(before.find(i => i.externalKey === raceKey)?.seriesUid).toBe('race');
    const after = await read(false, NOW);
    expect(after.some(i => i.seriesUid === 'race')).toBe(true);
    expect(after.some(i => i.externalKey === key || i.externalKey === raceKey)).toBe(false);
    const nearer = await read(false, new Date('2027-05-01T00:00:00Z'));
    expect(nearer.find(i => i.externalKey === key)?.startsAt).toBe('2027-06-15T18:00:00Z');
    expect(nearer.some(i => i.externalKey === raceKey)).toBe(false);
  });

  it('omits the entire list of rule identities if more than 256 are present', async () => {
    const events = Array.from({ length: 257 }, (_, i) => ['BEGIN:VEVENT', `UID:series-${i}`,
      'SUMMARY:Sample Race', 'DTSTART:20281020T180000Z', 'RRULE:FREQ=YEARLY', 'END:VEVENT'].join('\r\n'));
    const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR'].join('\r\n');
    const result = await adapter.fetch(ctx(fakePolite(() => ({ body }))));
    expect(result.inventoryComplete).toBe(true);
    expect(result.inventoryRuleHashes).toBeUndefined();
    expect(result.inventorySeriesComplete).toBeUndefined();
  });

  describe('an empty Tribe list export', () => {
    const TRIBE = { config: { icsUrl: ICS_URL, icsFormat: 'tribe_list' } };
    const PAGE = '<!DOCTYPE html><html><head><title>Calendar</title></head><body>No upcoming events</body></html>';
    const CAPTCHA = '<html><head><meta http-equiv="refresh" content="0;/.well-known/sgcaptcha/?r=%2F"></head></html>';

    it('a 200 with no body at all is an empty calendar that is no evidence of any removed event', async () => {
      const r = await adapter.fetch(ctx(fakePolite(() => ({ body: '', headers: { 'content-type': 'text/html; charset=UTF-8' } })), TRIBE));
      expect(r).toMatchObject({ status: 'ok', items: [], httpStatus: 200 });
      expect(r.errorCode).toBeUndefined();
      expect(r.coveredUntil).toBe(r.coveredFrom);
      expect(r.inventoryComplete).toBeUndefined();
      expect(r.inventorySeriesComplete).toBeUndefined();
    });
    it.each([
      ['a web page', { body: PAGE }],
      ['a captcha page', { body: CAPTCHA }],
      ['whitespace', { body: '\r\n' }],
      ['a cut-off calendar', { body: 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\n' }],
      ['an empty body marked as a challenge', { body: '', headers: { 'sg-captcha': 'challenge' } }],
    ])('%s is still invalid_ics', async (_name, response) => {
      const r = await adapter.fetch(ctx(fakePolite(() => response), TRIBE));
      expect(r).toMatchObject({ status: 'parse_error', errorCode: 'invalid_ics', items: [] });
    });
    it('an empty 202, or an empty body from a redirect, is not an empty calendar', async () => {
      const accepted = await adapter.fetch(ctx(fakePolite(() => ({ status: 202, body: '' })), TRIBE));
      expect(accepted).toMatchObject({ status: 'http_error', httpStatus: 202 });
      const net = fakePolite(() => ({ body: '' }));
      const moved = { fetch: async (u: string, o: never) => ({ ...await net.fetch(u, o), finalUrl: 'https://venue-one.example.test/' }) };
      expect(await adapter.fetch(ctx(moved as never, TRIBE))).toMatchObject({ status: 'parse_error', errorCode: 'invalid_ics' });
    });
    it('an empty body from a source that is not a Tribe list export is still invalid_ics', async () => {
      const r = await adapter.fetch(ctx(fakePolite(() => ({ body: '' }))));
      expect(r).toMatchObject({ status: 'parse_error', errorCode: 'invalid_ics' });
    });
  });

  it('makes exactly one conditional feed request to config.icsUrl (no list page, no /ical/ per event)', async () => {
    const net = net200();
    await adapter.fetch(ctx(net));
    expect(net.calls).toEqual([{ url: ICS_URL, kind: 'feed', conditional: true }]);
  });
  it('keeps both venues, converts TZID times to UTC, drops the past VEVENT by the window', async () => {
    const r = await adapter.fetch(ctx(net200()));
    expect(r.status).toBe('ok');
    expect(r.items.map((i) => [i.externalKey, i.startsAt]).sort()).toEqual([
      ['em-1001@venue-one.example.test#', '2026-10-23T02:00:00Z'],
      ['em-1002@venue-one.example.test#', '2026-10-30T01:00:00Z'],
    ]);
    const venues = r.items.map((i) => i.venueName).sort();
    expect(venues).toEqual(['Example Pub Incline', 'Example Taproom Truckee']);
  });
  it('no output string contains the ATTACH URL or description text; validators and headers flow through', async () => {
    const r = await adapter.fetch(ctx(net200()));
    const s = JSON.stringify(r);
    expect(s).not.toContain('img.example.test');
    expect(s).not.toContain('sentinel-photo');
    expect(s).not.toContain(DESC_SENTINEL);
    expect(r.etag).toBe('W/"em1"');
    expect(r.lastModified).toBe('Wed, 14 Oct 2026 10:00:00 GMT');
    expect(r.httpStatus).toBe(200);
  });
  it('304 -> not_modified with no items', async () => {
    const net = fakePolite(() => ({ status: 304, notModified: true }));
    const r = await adapter.fetch(ctx(net));
    expect(r).toMatchObject({ status: 'not_modified', items: [] });
  });
  it('a 5xx -> http_error with the status', async () => {
    const r = await adapter.fetch(ctx(fakePolite(() => ({ status: 502, body: 'x' }))));
    expect(r).toMatchObject({ status: 'http_error', httpStatus: 502, items: [] });
  });
  it('contentHash is sha256 hex of the body', async () => {
    const r = await adapter.fetch(ctx(net200()));
    expect(r.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

// AC-M1-81 (j): fetchIcsFeed hands the grant's allowed_hosts to the parser; the parser version is bumped.
describe('icsEventsmanager non-place LOCATION (AC-M1-81 j)', () => {
  it('np-1 items carry the allowed-host LOCATION as url and have no venue; version is ics_eventsmanager.4', async () => {
    const net = fakePolite(() => ({ body: fixture('ics/location_nonplace.ics') }));
    const r = await adapter.fetch({ ...ctx(net), now: new Date('2026-11-01T12:00:00Z') } as never);
    const np1 = r.items.filter((i) => i.externalKey.startsWith('np-1@example.test#'));
    expect(np1).toHaveLength(3);
    for (const i of np1) {
      expect(i.url).toBe('https://venue-one.example.test/events/');
      expect(i.venueName).toBeUndefined();
    }
    expect(adapter.version).toBe('ics_eventsmanager.4');
  });
});
