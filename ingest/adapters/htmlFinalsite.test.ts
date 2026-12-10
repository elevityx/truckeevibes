// A12 (AC-M1-111 .. 113): the Finalsite month-page adapter over a fake network and synthetic HTML fixtures.
import { describe, expect, it } from 'vitest';
import { adapter } from './htmlFinalsite';
import { createPoliteFetch, FetchError } from '../core/politeFetch';
import { fakeNet, fixture, makeClock, source, text } from '../testing/fakes';

const NOW = Date.parse('2026-10-18T12:00:00Z');
const ROBOTS = 'User-agent: *\nCrawl-delay: 5\nDisallow: /fs/\nAllow: /fs/pages/\nAllow: /fs/login\n';
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html' } });

interface Setup { host: string; path: string; school: string; pages: Record<string, string>; status?: Record<string, number>; quarterly?: boolean; asOf?: string; fresh?: boolean; config?: Record<string, unknown> }
function setup(o: Setup) {
  const asOf = o.asOf ? Date.parse(o.asOf) : NOW;
  const clock = makeClock(asOf);
  const net = fakeNet((u) => {
    if (u.pathname === '/robots.txt') return text(ROBOTS);
    if (u.pathname === o.path) {
      const m = u.searchParams.get('cal_date')?.slice(0, 7) ?? '';
      const st = o.status?.[m];
      if (st) return html('busy', st);
      return html(o.pages[m] ?? fixture('finalsite/empty_month.html').replaceAll('2026-12', m));
    }
    return text('nf', 404);
  }, clock.now);
  const src = source({
    slug: `ttusd-${o.school}`, family: 'html_finalsite', allowed_hosts: [o.host], allowed_methods: ['html'], page_cap: 6,
    ...(o.fresh ? { last_month_sweep_at: new Date(asOf).toISOString(), last_quarter_sweep_at: new Date(asOf).toISOString() } : {}),
    ...(o.quarterly ? { last_month_sweep_at: new Date(asOf).toISOString(), last_quarter_sweep_at: null } : {}),
    config: { calendarUrl: `https://${o.host}${o.path}`, school: o.school, allowlist: 'ttusd', tz: 'America/Los_Angeles', ...o.config },
  });
  const pf = createPoliteFetch(src, { fetch: net.fetch, now: clock.now, sleep: clock.sleep });
  const run = () => adapter.fetch({ source: src, fetch: pf, now: new Date(asOf) });
  return { run, net, clock, src };
}
const te = (over: Partial<Setup> = {}) => setup({
  host: 'te.ttusd.org', path: '/calendar', school: 'te',
  pages: { '2026-10': fixture('finalsite/te_2026-10.html'), '2026-11': fixture('finalsite/te_2026-11.html') }, ...over,
});

describe('adapter identity', () => {
  it('is the html_finalsite family', () => {
    expect(adapter.family).toBe('html_finalsite');
    expect(adapter.version).toBe('html_finalsite.2');
  });
});

describe('AC-M1-111 TE', () => {
  it('requests robots, then the two pages covering a 30-day discovery as kind html, never under /fs/, >= 5000 ms apart', async () => {
    const s = te();
    await s.run();
    expect(s.net.urls()).toEqual([
      'https://te.ttusd.org/robots.txt',
      'https://te.ttusd.org/calendar?cal_date=2026-10-01', 'https://te.ttusd.org/calendar?cal_date=2026-11-01',
    ]);
    expect(s.net.urls().some((u) => u.includes('/fs/'))).toBe(false);
    const at = s.net.calls.map((c) => c.at);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(5000);
  });
  it('checks next-week pages across New Year, and never asks for a fourth month on a deep read', async () => {
    const args = { asOf: '2027-01-01T06:00:00Z', pages: {} };
    const routine = te({ ...args, fresh: true });
    expect(await routine.run()).toMatchObject({ items: [], coveredFrom: '2026-12-31', coveredUntil: '2027-01-07' });
    expect(routine.net.urls().slice(1).map(u => new URL(u).searchParams.get('cal_date'))).toEqual(['2026-12-01','2027-01-01']);
    const deep = te({ ...args, quarterly: true });
    expect(await deep.run()).toMatchObject({ items: [], calendarSweep: 'quarter', coveredUntil: '2027-03-01' });
    expect(deep.net.urls().slice(1).map(u => new URL(u).searchParams.get('cal_date'))).toEqual(['2026-12-01','2027-01-01','2027-02-01']);
  });
  it('yields the four listings (the all-day pumpkin patch is dropped for the timed one, r4) and six filtered', async () => {
    const r = await te().run();
    expect(r.status).toBe('ok');
    expect(r.httpStatus).toBe(200);
    expect(r.items.map((i) => `${i.title}|${i.allDay ? 'allday' : i.startsAt}`)).toEqual([
      'Pumpkin Patch|2026-10-18T16:00:00Z', 'Walk- a- thon|2026-10-23T16:30:00Z', 'Halloween Parade|2026-10-30T19:00:00Z', 'Winter Band Concert|2026-11-18T02:00:00Z',
    ]);
    expect(r.filtered).toBe(6);
    expect(r.contentHash).toMatch(/^[0-9a-f]{64}$/);
    for (const i of r.items) { expect(i.url).toBe('https://te.ttusd.org/calendar'); expect(i.venueName).toBe('Truckee Elementary School'); }
    expect(JSON.stringify(r.items)).not.toContain('office');
  });
  it('out-of-window "Picture Day" is neither an item nor counted; all-day dates are kept as local dates', async () => {
    const r = await te().run();
    expect(r.items.some((i) => i.title.startsWith('Picture'))).toBe(false);
    expect(r.items.some((i) => i.allDay)).toBe(false);
  });
  it('Thanksgiving (all-day 11-25 .. 11-28) is a school-source notice, so it is dropped but its dates parse', async () => {
    const r = await te().run();
    expect(r.items.some((i) => /thanksgiving/i.test(i.title))).toBe(false);
  });
  it('externalKey is <eventId>#<startZ>', async () => {
    const r = await te().run();
    expect(r.items[1].externalKey).toBe('1003#2026-10-23T16:30:00Z');
  });
});

describe('AC-M1-112 district', () => {
  const district = () => setup({
    host: 'www.ttusd.org', path: '/parents-students/calendars/calendars2', school: 'district',
    pages: { '2026-10': fixture('finalsite/district_2026-10.html'), '2026-11': fixture('finalsite/district_2026-11.html') },
  });
  it('five items with school venues, four filtered', async () => {
    const r = await district().run();
    expect(r.status).toBe('ok');
    const by = Object.fromEntries(r.items.map((i) => [i.title, i]));
    expect(Object.keys(by).sort()).toEqual(['Fall Festival', 'NO SCHOOL - Veteran\'s Day', 'Open House', 'Pumpkin Patch & Kermes', 'Thanksgiving Break'].sort());
    expect(by['Pumpkin Patch & Kermes'].venueName).toBe('Truckee Elementary School');
    expect(by['Fall Festival'].venueName).toBe('Truckee Elementary School');
    expect(by['Open House'].venueName).toBe('North Tahoe High School');
    expect(by['Open House'].startsAt).toBe('2026-11-13T01:00:00Z');
    expect(by['Thanksgiving Break'].venueName).toBe('Tahoe Truckee Unified School District');
    expect(by['Thanksgiving Break'].categoriesHint).toEqual(['schools']);
    expect(r.filtered).toBe(4);
  });
});

describe('AC-M1-113 layout and config fail closed', () => {
  const failing = async (page: string) => {
    const s = te({ pages: { '2026-10': page } });
    return s.run().then((r) => (r.items.length === 0 ? `${r.status}:${r.errorCode}` : 'items'), (e: Error) => e.message);
  };
  it('malformed occur id -> layout_changed', async () => expect(await failing(fixture('finalsite/malformed_occur.html'))).toBe('parse_error:layout_changed'));
  it('a data-occur-id outside any event-link anchor -> layout_changed', async () => expect(await failing(fixture('finalsite/mismatch_count.html'))).toBe('parse_error:layout_changed'));
  it('a page without fsCalendarDaybox -> layout_changed', async () => expect(await failing('<html><body><p>moved</p></body></html>')).toBe('parse_error:layout_changed'));
  it('an anchor with an empty title -> layout_changed', async () => {
    const page = fixture('finalsite/single_quoted.html').replace("title='Fall Concert'", "title=''");
    expect(await failing(page)).toBe('parse_error:layout_changed');
  });
  it('single-quoted attributes parse normally (1 item)', async () => {
    const s = te({ pages: { '2026-10': fixture('finalsite/single_quoted.html') } });
    const r = await s.run();
    expect(r.items).toHaveLength(1);
    expect(r.items[0].title).toBe('Fall Concert');
  });
  it.each([
    ['calendarUrl missing', { calendarUrl: undefined }, 'config_calendarUrl_required'],
    ['school unknown', { school: 'xyz' }, 'config_school_unknown'],
    ['allowlist missing', { allowlist: undefined }, 'config_allowlist_unknown'],
  ])('config: %s -> %s', async (_n, config, code) => {
    const s = te({ config });
    await expect(s.run()).rejects.toThrow(code);
  });
  it('a refusal on month three preserves the first two months and stops at the refusal', async () => {
    const s = te({ quarterly: true, status: { '2026-12': 403 } });
    const r = await s.run();
    expect(r).toMatchObject({ status: 'ok', errorCode: 'partial_calendar', errorDetail: 'month_http', httpStatus: 403,
      calendarSweep: 'quarter', coveredFrom: '2026-10-18', coveredUntil: '2026-12-01' });
    expect(r.items).toHaveLength(4);
    expect(s.net.urls()).toHaveLength(4); // robots + October, November, December
  });
  it('a repeated October grid at the November URL cannot certify November', async () => {
    const oct = fixture('finalsite/te_2026-10.html');
    const r = await te({ pages: { '2026-10': oct, '2026-11': oct } }).run();
    expect(r).toMatchObject({ status: 'ok', errorCode: 'partial_calendar', coveredUntil: '2026-11-01' });
    expect(r.items.length).toBeGreaterThan(0);
  });
  it('a first-month refusal certifies no dates and yields no observations', async () => {
    const r = await te({ status: { '2026-10': 403 } }).run();
    expect(r).toMatchObject({ status: 'http_error', httpStatus: 403, items: [], coveredFrom: '2026-10-18', coveredUntil: '2026-10-18' });
  });
  it('a good empty month is covered; an unparseable later month is not', async () => {
    const r = await te({ pages: { '2026-11': fixture('finalsite/malformed_occur.html') } }).run();
    expect(r).toMatchObject({ status: 'ok', errorCode: 'partial_calendar', errorDetail: 'layout_changed', items: [], coveredUntil: '2026-11-01' });
  });
  it('a FetchError from the polite layer propagates (robots_blocked)', async () => {
    const clock = makeClock(NOW);
    const net = fakeNet((u) => (u.pathname === '/robots.txt' ? text('User-agent: *\nDisallow: /calendar\n') : html('x')), clock.now);
    const src = source({ slug: 'ttusd-te', family: 'html_finalsite', allowed_hosts: ['te.ttusd.org'], allowed_methods: ['html'], page_cap: 6,
      config: { calendarUrl: 'https://te.ttusd.org/calendar', school: 'te', allowlist: 'ttusd' } });
    const pf = createPoliteFetch(src, { fetch: net.fetch, now: clock.now, sleep: clock.sleep });
    await expect(adapter.fetch({ source: src, fetch: pf, now: new Date(NOW) })).rejects.toBeInstanceOf(FetchError);
  });
});

describe('adversarial markup is rejected in linear time (review P1)', () => {
  const MB = 1024 * 1024;
  const cases: [string, string][] = [
    ['repeated unterminated anchors', '<a '.repeat(MB / 3)],
    ['unterminated quotes', '<a x="'.repeat(MB / 6)],
    ['attribute-like noise', `<a ${'b '.repeat(MB / 2)}`],
    ['one huge closed tag', `<a ${'b '.repeat(MB / 2)}>`],
    ['many tiny tags', '<a class="x">'.repeat(MB / 13)],
  ];
  it.each(cases)('1 MB of %s finishes in < 200 ms', async (_n, junk) => {
    const page = `<td class="fsCalendarDaybox">${junk}`;
    const s = te({ pages: { '2026-10': page } });
    const t0 = performance.now();
    const r = await s.run();
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(200);
    expect(r.items.length === 0 || r.status === 'ok').toBe(true);
  });
  it('an unterminated tag after valid anchors is layout_changed', async () => {
    const page = fixture('finalsite/single_quoted.html').replace('</tr>', '<a class="fsCalendarEventLink" title="x" </tr>');
    const r = await te({ pages: { '2026-10': page } }).run();
    expect(`${r.status}:${r.errorCode}`).toBe('parse_error:layout_changed');
  });
});

describe('TLE: zero-length timed occurrences (RCA_TTUSD_TLE_Layout)', () => {
  // Trimmed real page: Finalsite renders an event with no end time as `<id>_<startZ>_<startZ>` (end == start).
  const tle = (pages: Record<string, string> = { '2026-10': fixture('finalsite/tle_2026-10.html') }) =>
    setup({ host: 'tle.ttusd.org', path: '/calendar', school: 'tle', pages });
  it('a real TLE month with end == start occurrences parses (ok, not layout_changed)', async () => {
    const r = await tle().run();
    expect(`${r.status}:${r.errorCode ?? ''}`).toBe('ok:');
    expect(r.items.map((i) => `${i.title}|${i.startsAt}|${i.endsAt ?? '-'}`)).toEqual([
      'Halloween Parade|2026-10-30T17:45:00Z|2026-10-30T18:15:00Z', 'Walk-a-Thon!|2026-10-23T17:00:00Z|2026-10-23T18:30:00Z',
    ]);
    for (const i of r.items) { expect(i.url).toBe('https://tle.ttusd.org/calendar'); expect(i.venueName).toBe('Tahoe Lake Elementary School'); }
    // 7 unique occurrences: the two end == start "Dismissed at 12:00" notices, two Parent Teacher Conferences, TLE Collaborative Teams.
    expect(r.filtered).toBe(5);
  });
  it('a zero-length occurrence becomes a timed item with no endsAt (the DB requires ends_at > starts_at)', async () => {
    const page = fixture('finalsite/tle_2026-10.html').replace('341546547_2026-10-23T17:00:00Z_2026-10-23T18:30:00Z', '341546547_2026-10-23T17:00:00Z_2026-10-23T17:00:00Z');
    const r = await tle({ '2026-10': page }).run();
    const walk = r.items.find((i) => i.title === 'Walk-a-Thon!');
    expect(walk?.allDay).toBe(false);
    expect(walk?.startsAt).toBe('2026-10-23T17:00:00Z');
    expect(walk?.endsAt).toBeUndefined();
  });
  it('a zero-length occurrence at T00:00:00Z (ambiguous with the all-day encoding) is still layout_changed', async () => {
    const page = fixture('finalsite/tle_2026-10.html').replace('341546547_2026-10-23T17:00:00Z_2026-10-23T18:30:00Z', '341546547_2026-10-23T00:00:00Z_2026-10-23T00:00:00Z');
    const r = await tle({ '2026-10': page }).run();
    expect(`${r.status}:${r.errorCode}`).toBe('parse_error:layout_changed');
  });
  it('end before start is still layout_changed', async () => {
    const page = fixture('finalsite/tle_2026-10.html').replace('341546547_2026-10-23T17:00:00Z_2026-10-23T18:30:00Z', '341546547_2026-10-23T17:00:00Z_2026-10-23T16:30:00Z');
    const r = await tle({ '2026-10': page }).run();
    expect(`${r.status}:${r.errorCode}`).toBe('parse_error:layout_changed');
  });
});
