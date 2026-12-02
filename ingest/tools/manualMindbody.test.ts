// Spec_Coverage_Gaps_B4 (#98): Mindbody manual mapper (AC-B4-01, 03–05, 23, 26).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EventRow } from '@/components/list/EventRow';
import EventSheet from '@/components/list/EventSheet';
import { mapEvent } from '@/lib/data/mapEvent';
import { ManualLayout } from './manual';
import { cleanTitle, ConfigMindbodyInvalid, mapMindbody, mindbodyUrls } from './manualMindbody';

const FIX = join(__dirname, '..', 'fixtures', 'mindbody');
const fx = (n: string) => readFileSync(join(FIX, n), 'utf8');
const NOW = new Date('2026-12-01T20:00:00Z');

const ROUND_CFG: Record<string, unknown> = {
  mapper: 'manual_mindbody',
  readMode: 'honest',
  widgetId: 'd2521324707',
  weeks: 4,
  link: 'https://www.truckeeroundhouse.org/classes',
  tz: 'America/Los_Angeles',
  town: 'Truckee',
  hints: ['learning'],
  venue: {
    name: 'Truckee Roundhouse',
    address: '12116 Chandelle Way, Truckee, CA 96161',
    lat: 39.320445227072,
    lng: -120.149772863832,
  },
};

const body = (text: string, url = 'https://widgets.mindbodyonline.com/x') => [{ url, text }];

const SENTINELS = ['SENTINEL STAFF', 'SENTINEL DESC', '530-555-0142', 'sentinel@example.test', 'img.example.test'];

const asRow = (it: ReturnType<typeof mapMindbody>['items'][number], i: number) =>
  mapEvent({
    id: `rh-${i}`, slug: `rh-${i}`, title: it.title, summary: '', starts_at: it.startsAt ?? '', ends_at: it.endsAt ?? null,
    all_day: Boolean(it.allDay), start_date: it.startDate ?? null, end_date: it.endDate ?? null, time_known: Boolean(it.timeKnown),
    venue: it.venueName ?? null, address: it.address ?? null, town: it.town ?? null, area: null, lat: it.lat ?? null, lng: it.lng ?? null,
    categories: [], price_kind: 'unknown', price_min: null, price_max: null, age: it.age ?? 'unknown', featured: false,
    url: it.url ?? null, ticket_url: null, sources: ['truckee-roundhouse'],
  });

describe('AC-B4-01 mindbodyUrls', () => {
  const now = new Date('2026-12-01T12:00:00-08:00');
  it('returns exactly weeks URLs with start dates T, T+7, … in America/Los_Angeles', () => {
    const urls = mindbodyUrls({ ...ROUND_CFG, widgetId: 'abc12345', weeks: 3 }, now);
    expect(urls).toEqual([
      'https://widgets.mindbodyonline.com/widgets/schedules/abc12345/load_markup?options%5Bstart_date%5D=2026-12-01',
      'https://widgets.mindbodyonline.com/widgets/schedules/abc12345/load_markup?options%5Bstart_date%5D=2026-12-08',
      'https://widgets.mindbodyonline.com/widgets/schedules/abc12345/load_markup?options%5Bstart_date%5D=2026-12-15',
    ]);
  });
  it('invalid widgetId -> ConfigMindbodyInvalid', () => {
    expect(() => mindbodyUrls({ ...ROUND_CFG, widgetId: 'BAD!' }, now)).toThrow(ConfigMindbodyInvalid);
  });
  it('weeks outside 1–6 -> ConfigMindbodyInvalid', () => {
    expect(() => mindbodyUrls({ ...ROUND_CFG, weeks: 0 }, now)).toThrow(ConfigMindbodyInvalid);
    expect(() => mindbodyUrls({ ...ROUND_CFG, weeks: 7 }, now)).toThrow(ConfigMindbodyInvalid);
  });
});

describe('AC-B4-03 mapMindbody rules', () => {
  it('no .bw-widget__day -> ManualLayout', () => {
    expect(() => mapMindbody(body(fx('no-container.json')), ROUND_CFG, NOW)).toThrow(ManualLayout);
  });
  it('empty week (only bw-session--empty) is ok with 0 items', () => {
    const r = mapMindbody(body(fx('empty-week.json')), ROUND_CFG, NOW);
    expect(r.status).toBe('ok');
    expect(r.items).toHaveLength(0);
  });
  it('bad mbo-class-id -> card_unparsed', () => {
    expect(() => mapMindbody(body(fx('malformed-majority.json')), ROUND_CFG, NOW)).toThrow(ManualLayout);
  });
  it('happy path from week-a keeps Public Tour, Sewing 101, kids class; drops not_public', () => {
    const r = mapMindbody(body(fx('week-a.json')), ROUND_CFG, NOW);
    expect(r.status).toBe('ok');
    const titles = r.items.map((i) => i.title).sort();
    expect(titles).toEqual([
      'Intro to Gas Tungsten Arc Welding (TIG)',
      'KIDS! Learn to Sew: Sock Monkey',
      'Public Tour - Come Check Out the Space',
      'Sewing 101 - Practical Sewing Fundamentals',
    ]);
    expect(r.dropped.not_public).toBe(1);
  });
  it('hidden bw-session__canceled label alone does not mark a session cancelled', () => {
    const r = mapMindbody(body(fx('week-a.json')), ROUND_CFG, NOW);
    expect(r.items.every((i) => !i.cancelled)).toBe(true);
  });
  it('cancelled session is kept with cancelled true when marked bw-session--canceled', () => {
    const html = JSON.parse(fx('week-a.json')).class_sessions as string;
    const cancelled = html.replace('<div class="bw-session" id="1305080"', '<div class="bw-session bw-session--canceled" id="1305080"');
    const r = mapMindbody(body(JSON.stringify({ class_sessions: cancelled, calendar: '', filters: '{}' })), ROUND_CFG, NOW);
    const sew = r.items.find((i) => i.title === 'Sewing 101 - Practical Sewing Fundamentals');
    expect(sew?.cancelled).toBe(true);
  });
  it('started sessions drop started', () => {
    const late = new Date('2026-12-07T18:00:00-08:00');
    const r = mapMindbody(body(fx('week-a.json')), ROUND_CFG, late);
    expect(r.items.some((i) => i.title === 'KIDS! Learn to Sew: Sock Monkey')).toBe(false);
    expect(r.dropped.started).toBeGreaterThanOrEqual(1);
  });
  it('duplicate externalKey across weeks -> duplicate', () => {
    const r = mapMindbody([{ url: 'a', text: fx('week-a.json') }, { url: 'b', text: fx('overlap-dom-id.json') }], ROUND_CFG, NOW);
    expect(r.dropped.duplicate).toBe(1);
    const tour = r.items.filter((i) => i.title === 'Public Tour - Come Check Out the Space');
    expect(tour).toHaveLength(1);
  });
  it('two meetings of a 2-day class share seriesUid', () => {
    const r = mapMindbody(body(fx('week-b.json')), ROUND_CFG, NOW);
    const shop = r.items.filter((i) => i.title === 'Wood Shop 101');
    expect(shop).toHaveLength(2);
    expect(shop[0].seriesUid).toBe(shop[1].seriesUid);
    expect(shop[0].externalKey).not.toBe(shop[1].externalKey);
  });
});

describe('AC-B4-04 sentinel-free submitted fields', () => {
  it('no sentinel in items, keys, seriesUid, EventRow, or EventSheet', () => {
    const r = mapMindbody(body(fx('week-a.json')), ROUND_CFG, NOW);
    const blob = JSON.stringify(r.items);
    for (const s of SENTINELS) expect(blob).not.toContain(s);
    for (const i of r.items) {
      if (i.seriesUid) for (const s of SENTINELS) expect(i.seriesUid).not.toContain(s);
    }
    for (let i = 0; i < r.items.length; i++) {
      const e = asRow(r.items[i], i);
      const er = renderToStaticMarkup(createElement(EventRow, { e, tz: 'America/Los_Angeles', onOpen: () => {} }));
      const es = renderToStaticMarkup(createElement(EventSheet, { event: e, events: [e], now: NOW.getTime(), tz: 'America/Los_Angeles', onOpenEvent: () => {}, onClose: () => {}, onToast: () => {} }));
      for (const s of SENTINELS) {
        expect(er.toLowerCase()).not.toContain(s.toLowerCase());
        expect(es.toLowerCase()).not.toContain(s.toLowerCase());
      }
    }
  });
});

describe('AC-B4-05 cleanTitle', () => {
  const cases: [string, string][] = [
    ['Intermediate Silversmithing: Bezel Making and Stone Setting - 1 Day - $140', 'Intermediate Silversmithing: Bezel Making and Stone Setting'],
    ['Intro to Gas Tungsten Arc Welding (TIG) - 2 Days -$145', 'Intro to Gas Tungsten Arc Welding (TIG)'],
    ['Learn to Sew: Holiday Stocking - 1 Day - $65', 'Learn to Sew: Holiday Stocking'],
    ['Butcher Blocks for Beginners- $115 all materials included-2 sessions', 'Butcher Blocks for Beginners'],
    ['Wood Shop 101 - 2 Days - $145', 'Wood Shop 101'],
    [
      'Woodworking Through ASL: Butcher Board Workshop for the Deaf and Hard of Hearing - 2 Days - $115 - all materials included',
      'Woodworking Through ASL: Butcher Board Workshop for the Deaf and Hard of Hearing',
    ],
    ['Crochet Open Studio - Free to Member, $45 Non-Members', 'Crochet Open Studio'],
  ];
  it.each(cases)('%s -> %s', (raw, want) => {
    expect(cleanTitle(raw)).toBe(want);
  });
  it('synthetic 95-char name truncates to <= 80 ending with …', () => {
    const long = `${'Sample'.repeat(12)} Extra Words Here`;
    expect(long.length).toBeGreaterThan(80);
    const out = cleanTitle(long);
    expect(out.length).toBeLessThanOrEqual(80);
    expect(out.endsWith('…')).toBe(true);
  });
});

describe('AC-B4-23 externalKey stability', () => {
  it('same mbo-class-id across renders -> identical externalKey mindbody:d2521324707#27896', () => {
    const a = mapMindbody(body(fx('week-a.json')), ROUND_CFG, NOW);
    const b = mapMindbody(body(fx('overlap-dom-id.json')), ROUND_CFG, NOW);
    const ka = a.items.find((i) => i.externalKey.endsWith('#27896'))!.externalKey;
    const kb = b.items.find((i) => i.externalKey.endsWith('#27896'))!.externalKey;
    expect(ka).toBe('mindbody:d2521324707#27896');
    expect(kb).toBe(ka);
  });
});

describe('AC-B4-03 Mindbody boundary cases', () => {
  const weekHtml = () => JSON.parse(fx('week-a.json')).class_sessions as string;
  const inject = (sessionHtml: string, anchor: string) => mapMindbody(body(JSON.stringify({
    class_sessions: weekHtml().replace(anchor, `${sessionHtml}${anchor}`),
    calendar: '',
    filters: '{}',
  })), ROUND_CFG, NOW);
  const day7 = '</div></div><div class="bw-widget__day"><div class="bw-widget__date date-2026-12-07">';
  it('invalid calendar date -> date_unparsed; >50% malformed -> ManualLayout', () => {
    const html = '<div class="bw-widget__day"><div class="bw-session" data-bw-widget-mbo-class-id="1"><time class="hc_starttime" datetime="2026-02-30T10:00"></time><time class="hc_endtime" datetime="2026-02-30T12:00"></time><div class="bw-session__name"><span class="bw-session__type">Learning - </span>Bad Date</div></div></div>';
    expect(() => mapMindbody(body(JSON.stringify({ class_sessions: html, calendar: '', filters: '{}' })), ROUND_CFG, NOW)).toThrow(ManualLayout);
  });
  it('end before start -> bad_range', () => {
    const bad = '<div class="bw-session" data-bw-widget-mbo-class-id="9991"><div class="bw-session__time"><time class="hc_starttime" datetime="2026-12-06T14:00"></time><time class="hc_endtime" datetime="2026-12-06T12:00"></time></div><div class="bw-session__name"><span class="bw-session__type">Learning - </span>Reversed Range</div></div>';
    const r = inject(bad, day7);
    expect(r.dropped.bad_range).toBe(1);
    expect(r.items.length).toBeGreaterThanOrEqual(4);
  });
  it('session longer than 12 hours -> bad_range', () => {
    const bad = '<div class="bw-session" data-bw-widget-mbo-class-id="9992"><div class="bw-session__time"><time class="hc_starttime" datetime="2026-12-06T08:00"></time><time class="hc_endtime" datetime="2026-12-06T21:00"></time></div><div class="bw-session__name"><span class="bw-session__type">Learning - </span>Long Day</div></div>';
    const r = inject(bad, day7);
    expect(r.dropped.bad_range).toBe(1);
  });
  it('price left in cleaned title -> price_in_title', () => {
    const r = mapMindbody(body(fx('price-in-title.json')), ROUND_CFG, NOW);
    expect(r.dropped.price_in_title).toBe(1);
    expect(r.items).toHaveLength(0);
  });
  it('cleaned title under 3 chars -> no_title', () => {
    const bad = '<div class="bw-session" data-bw-widget-mbo-class-id="9993"><div class="bw-session__time"><time class="hc_starttime" datetime="2026-12-06T10:00"></time><time class="hc_endtime" datetime="2026-12-06T12:00"></time></div><div class="bw-session__name"><span class="bw-session__type">Learning - </span>ab</div></div>';
    const r = inject(bad, day7);
    expect(r.dropped.no_title).toBe(1);
  });
  it('beyond weeks window -> out_of_window', () => {
    const far = '<div class="bw-widget__day"><div class="bw-session" data-bw-widget-mbo-class-id="9994"><div class="bw-session__time"><time class="hc_starttime" datetime="2027-02-01T10:00"></time><time class="hc_endtime" datetime="2027-02-01T12:00"></time></div><div class="bw-session__name"><span class="bw-session__type">Learning - </span>Far Future</div></div></div>';
    const r = mapMindbody(body(JSON.stringify({ class_sessions: weekHtml() + far, calendar: '', filters: '{}' })), ROUND_CFG, NOW);
    expect(r.dropped.out_of_window).toBe(1);
  });
});

describe('AC-B4-26 price_in_title', () => {
  it('Pottery $40 drop-in drops price_in_title; observed names have no $ in submitted title', () => {
    const r = mapMindbody(body(fx('price-in-title.json')), ROUND_CFG, NOW);
    expect(r.items).toHaveLength(0);
    expect(r.dropped.price_in_title).toBe(1);
    const good = mapMindbody(body(fx('week-a.json')), ROUND_CFG, NOW);
    for (const i of good.items) expect(i.title).not.toMatch(/\$/);
  });
});
// Re-review loop cap (conductor, frontier fix): DST gap, exact malformed threshold, golden parity with pgTAP 42.
describe('AC-B4-03 Mindbody DST gap and malformed threshold (conductor R3)', () => {
  const ses = (id: string, start: string, end: string, name: string) =>
    `<div class="bw-session" data-bw-widget-mbo-class-id="${id}"><div class="bw-session__time"><time class="hc_starttime" datetime="${start}"></time><time class="hc_endtime" datetime="${end}"></time></div><div class="bw-session__name"><span class="bw-session__type">Wood Shop - </span>${name}</div><div class="bw-session__canceled">Cancelled</div></div>`;
  const page = (...sessions: string[]) => body(JSON.stringify({ class_sessions: `<div class="bw-widget__day"><div class="bw-widget__date date-x">d</div>${sessions.join('')}</div>`, calendar: '', filters: '{}' }));
  const MAR = new Date('2027-03-10T20:00:00Z');
  it('02:30 on the spring-forward day (2027-03-14) -> date_unparsed; neighbours kept', () => {
    const r = mapMindbody(page(
      ses('7001', '2027-03-12T10:00', '2027-03-12T12:00', 'Wood Shop 101'),
      ses('7002', '2027-03-14T02:30', '2027-03-14T04:00', 'Night Owl Turning'),
      ses('7003', '2027-03-14T10:00', '2027-03-14T12:00', 'Butcher Blocks for Beginners'),
    ), ROUND_CFG, MAR);
    expect(r.dropped.date_unparsed).toBe(1);
    expect(r.items.map((i) => i.externalKey)).toEqual(['mindbody:d2521324707#7001', 'mindbody:d2521324707#7003']);
    expect(r.items[1].startsAt).toBe('2027-03-14T17:00:00Z');
  });
  it('exactly 50% malformed (2 of 4) is still ok with 2 items', () => {
    const r = mapMindbody(page(
      ses('7101', '2027-03-12T10:00', '2027-03-12T12:00', 'Wood Shop 101'),
      ses('7102', '2027-03-12T13:00', '2027-03-12T15:00', 'Butcher Blocks for Beginners'),
      ses('x', '2027-03-12T16:00', '2027-03-12T17:00', 'Bad Id Session'),
      ses('7104', '2027-02-30T10:00', '2027-02-30T12:00', 'Bad Date Session'),
    ), ROUND_CFG, MAR);
    expect(r.items).toHaveLength(2);
    expect(r.dropped).toMatchObject({ card_unparsed: 1, date_unparsed: 1 });
  });
  it('3 of 5 malformed (60%) -> ManualLayout', () => {
    expect(() => mapMindbody(page(
      ses('7201', '2027-03-12T10:00', '2027-03-12T12:00', 'Wood Shop 101'),
      ses('7202', '2027-03-12T13:00', '2027-03-12T15:00', 'Butcher Blocks for Beginners'),
      ses('x', '2027-03-12T16:00', '2027-03-12T17:00', 'Bad Id Session'),
      ses('7204', '2027-02-30T10:00', '2027-02-30T12:00', 'Bad Date Session'),
      ses('7205', '2027-03-12T18:00', '2027-03-12T17:00', 'Reversed Session'),
    ), ROUND_CFG, MAR)).toThrow(ManualLayout);
  });
});

describe('AC-B4-13 golden parity: pgTAP 42 payload equals the real mapper output', () => {
  it('the $golden$ JSON in supabase/tests/42_b4_sources.test.sql is byte-for-byte the week-a payload at NOW', () => {
    const sql = readFileSync(join(__dirname, '..', '..', 'supabase', 'tests', '42_b4_sources.test.sql'), 'utf8');
    const m = /\$golden\$(\[[\s\S]*?\])\$golden\$/.exec(sql);
    expect(m).not.toBeNull();
    const golden = JSON.parse(m![1]);
    const out = mapMindbody(body(fx('week-a.json')), ROUND_CFG, NOW);
    expect(JSON.parse(JSON.stringify(out.items))).toEqual(golden);
    expect(golden).toHaveLength(4);
  });
});

describe('AC-B4-03 hidden cancelled label inside the name (Bugbot on #106)', () => {
  it('a .bw-session__canceled node nested in .bw-session__name never reaches the title, and the session is not cancelled', () => {
    const html = '<div class="bw-widget__day"><div class="bw-session" data-bw-widget-mbo-class-id="7301"><div class="bw-session__time"><time class="hc_starttime" datetime="2026-12-05T13:00"></time><time class="hc_endtime" datetime="2026-12-05T13:30"></time></div><div class="bw-session__name"><span class="bw-session__type">Public Tour - </span>Public Tour - Come Check Out the Space<div class="bw-session__canceled">Cancelled</div></div></div></div>';
    const r = mapMindbody(body(JSON.stringify({ class_sessions: html, calendar: '', filters: '{}' })), ROUND_CFG, NOW);
    expect(r.items.map((i) => [i.title, i.cancelled ?? false])).toEqual([['Public Tour - Come Check Out the Space', false]]);
  });
});
