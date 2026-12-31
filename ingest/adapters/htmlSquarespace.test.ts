// Coverage Gaps B3b — AC-B3B-01 .. AC-B3B-07
import { describe, expect, it } from 'vitest';
import { createPoliteFetch, ROBOTS_TOKEN, USER_AGENT } from '../core/politeFetch';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DESC_SENTINEL, fakeNet, fakePolite, fixture, makeClock, redirect, source, text, UA } from '../testing/fakes';
import { adapter, parseSquarespaceList, type SquarespaceConfig } from './htmlSquarespace';
import { main } from '../run';

const NOW = Date.parse('2027-01-04T20:00:00Z');
const LIST = 'https://www.tahoesnowfest.org/events/';
const cfg = (over: Partial<SquarespaceConfig> = {}): SquarespaceConfig => ({
  listUrl: LIST,
  tz: 'America/Los_Angeles',
  defaultCategories: ['community'],
  venue: { name: 'Tahoe City', address: 'Tahoe City, CA 96145', town: 'Tahoe City', lat: 39.1677134, lng: -120.1451812 },
  ...over,
});

function run(fixtureName: string, config = cfg()) {
  const html = fixture(`squarespace/${fixtureName}`);
  return parseSquarespaceList(html, config, new Date(NOW));
}

it('only a complete upcoming inventory certifies far-ahead Squarespace dates', () => {
  const html = '<div class="eventlist eventlist--upcoming"></div>';
  const read = (body: string) => parseSquarespaceList(body, cfg(), new Date(NOW));
  expect(read(html)).toMatchObject({ inventoryComplete: true, coveredFrom: '2027-01-04', coveredUntil: '2028-01-06' });
  for (const markup of ['<head><link rel="next" href="?page=2"></head><body>' + html + '</body>',
    html + '<a rel="next" href="?page=2">Next</a>', fixture('squarespace/eventlist-past-only.html')]) {
    expect(read(markup)).toMatchObject({ errorCode: 'partial_calendar', coveredFrom: '2027-01-04', coveredUntil: '2027-01-04' });
  }
});

it('a real empty calendar (Upcoming and Past comments with no upcoming container) is a complete empty inventory', () => {
  const body = (mid: string) => `<!DOCTYPE html><html><body><div class="eventlist-wrap">\n<!-- Upcoming Events -->\n\n\n${mid}\n\n<!-- Past Events -->\n<div class="eventlist eventlist--past"><hr class="eventlist-past-upcoming-divider"></div></div></body></html>`;
  expect(parseSquarespaceList(body(''), cfg(), new Date(NOW))).toMatchObject({ items: [], inventoryComplete: true });
  expect(parseSquarespaceList(body(''), cfg(), new Date(NOW)).errorCode).toBeUndefined();
  expect(parseSquarespaceList(body('<p>x</p>'), cfg(), new Date(NOW))).toMatchObject({ errorCode: 'partial_calendar' });
});

describe('identity', () => {
  it('is html_squarespace.1', () => {
    expect(adapter.family).toBe('html_squarespace');
    expect(adapter.version).toBe('html_squarespace.1');
  });
});

describe('AC-B3B-01 Squarespace grammar on eventlist.html', () => {
  it('yields the expected kept items and drop counts for every shape rule', () => {
    const r = run('eventlist.html');
    expect(r.status).toBe('ok');
    expect(r.items.length).toBe(13);
    expect(r.filteredBy).toMatchObject({
      long_range: 1,
      bad_range: 1,
      time_unparsed: 1,
      date_unparsed: 2,
      card_unparsed: 2,
      duplicate: 1,
      contact_in_fact: 2,
      past: 1,
    });
    expect(r.items.every((i) => !i.allDay || i.timeKnown !== true || i.startsAt)).toBe(true);
    expect(r.items.map((i) => i.title)).toEqual(expect.arrayContaining([
      'Sample All Day Fair', 'Sample Timed Start End', 'Sample Two Day Timed', 'Sample Two Day All Day',
      'Sample TZ Check', 'Sample Map Venue', 'Sample Duplicate One',
    ]));
    for (const i of r.items) {
      if (!i.allDay) expect(i.endsAt ?? i.startsAt).toBeTruthy();
    }
    const twoDay = r.items.find((i) => i.title === 'Sample Two Day Timed');
    expect(twoDay?.allDay).toBe(false);
    expect(twoDay?.endsAt).toBeDefined();
  });
  it('shape C uses two event-time-localized elements; spans over three days are long_range', () => {
    const r = run('eventlist.html');
    expect(r.filteredBy.long_range).toBe(1);
    expect(r.filteredBy.card_unparsed).toBe(2);
    expect(r.items.find((i) => i.title === 'Sample Five Day Timed')).toBeUndefined();
    const twoDay = r.items.find((i) => i.title === 'Sample Two Day Timed');
    expect(twoDay?.startsAt).toBe('2027-03-15T00:00:00Z');
    expect(twoDay?.endsAt).toBe('2027-03-15T18:00:00Z');
  });
});

describe('AC-B3B-01 shape C exactly as B.1 (Amendment R2 item 3)', () => {
  it('accepts D1 == D2 with two event-time-localized elements as a timed same-day item', () => {
    const r = run('eventlist-shape-c.html');
    expect(r.status).toBe('ok');
    const same = r.items.find((i) => i.title === 'Sample Same Day Timed');
    expect(same).toMatchObject({ allDay: false, startsAt: '2027-03-21T00:00:00Z', endsAt: '2027-03-21T04:00:00Z' });
  });
  it('D1 == D2 with t2 <= t1 is bad_range', () => {
    const r = run('eventlist-shape-c.html');
    expect(r.filteredBy.bad_range).toBe(1);
    expect(r.items.some((i) => i.title === 'Sample Same Day Reversed')).toBe(false);
  });
  it('the unspecified two-date start/end variant is card_unparsed', () => {
    const r = run('eventlist-shape-c.html');
    expect(r.filteredBy.card_unparsed).toBe(1);
    expect(r.items.some((i) => i.title === 'Sample Two Date Start End')).toBe(false);
    expect(r.items.map((i) => i.title)).toEqual(['Sample Same Day Timed', 'Sample Plain A', 'Sample Plain B']);
  });
});

describe('AC-B3B-01 time DOM parsing', () => {
  it('reads time elements in any attribute order and never turns timed cards into all-day', () => {
    const r = run('eventlist-time-order.html');
    expect(r.status).toBe('ok');
    const timed = r.items.find((i) => i.title === 'Sample Reversed Attrs');
    expect(timed).toMatchObject({ allDay: false, startsAt: '2027-03-31T01:00:00Z' });
    expect(r.filteredBy.card_unparsed).toBe(1);
    expect(r.items.some((i) => i.title === 'Sample Dup Date')).toBe(false);
  });
});

describe('AC-B3B-02 container cases', () => {
  it('eventlist-past-only.html → ok, 0 items', () => {
    const r = run('eventlist-past-only.html');
    expect(r.status).toBe('ok');
    expect(r.items).toHaveLength(0);
  });
  it('eventlist-none.html → layout_changed', () => {
    const r = run('eventlist-none.html');
    expect(r.status).toBe('parse_error');
    expect(r.errorCode).toBe('layout_changed');
  });
  it('eventlist-malformed.html (≥51% malformed) → layout_changed', () => {
    const r = run('eventlist-malformed.html');
    expect(r.status).toBe('parse_error');
    expect(r.errorCode).toBe('layout_changed');
  });
  it('eventlist-mixed-past.html counts only upcoming candidates in the malformed threshold', () => {
    const r = run('eventlist-mixed-past.html');
    expect(r.status).toBe('parse_error');
    expect(r.errorCode).toBe('layout_changed');
    expect(r.filteredBy.past).toBe(10);
  });
});

describe('AC-B3B-03 times in cfg.tz match Google Calendar UTC', () => {
  it('Sample TZ Check is 2027-02-24 5–9pm America/Los_Angeles → 20270225T010000Z / 050000Z', () => {
    const r = run('eventlist.html');
    const e = r.items.find((i) => i.title === 'Sample TZ Check');
    expect(e).toMatchObject({ startsAt: '2027-02-25T01:00:00Z', endsAt: '2027-02-25T05:00:00Z', allDay: false });
  });
});

describe('AC-B3B-04 venue mapping', () => {
  it('reads name before map link and address from q= without United States', () => {
    const r = run('eventlist.html');
    const m = r.items.find((i) => i.title === 'Sample Map Venue');
    expect(m).toMatchObject({ venueName: 'Sample Tap Haus', address: '475 N Sample Blvd Tahoe City, CA, 96145' });
  });
  it('does not inherit fallback coordinates when the card names another venue', () => {
    const r = run('eventlist.html');
    const m = r.items.find((i) => i.title === 'Sample Map Venue');
    expect(m?.lat).toBeUndefined();
    expect(m?.lng).toBeUndefined();
    const n = r.items.find((i) => i.title === 'Sample No Venue');
    expect(n?.lat).toBe(cfg().venue!.lat);
    expect(n?.lng).toBe(cfg().venue!.lng);
  });
  it('uses cfg.venue when the card has no venue name', () => {
    const r = run('eventlist.html');
    const n = r.items.find((i) => i.title === 'Sample No Venue');
    expect(n?.venueName).toBe('Tahoe City');
  });
  it('drops no_venue when cfg.venue is absent', () => {
    const r = run('eventlist.html', cfg({ venue: undefined }));
    expect(r.filteredBy.no_venue).toBeGreaterThanOrEqual(1);
    expect(r.items.some((i) => i.title === 'Sample No Venue')).toBe(false);
  });
});

describe('AC-B3B-19 sentinel chain: contaminated fixture → real adapter + runner → submitted payload = golden = pgTAP 41 payload', () => {
  const INGEST_URL = 'https://ref.example.test/functions/v1/ingest';
  // The tahoe-snowfest row exactly as migration 20261201000500 inserts it.
  const SNOWFEST_CONFIG = {
    listUrl: LIST, tz: 'America/Los_Angeles', defaultCategories: ['community'],
    venue: { name: 'Tahoe City', address: 'Tahoe City, CA 96145', town: 'Tahoe City', lat: 39.1677134, lng: -120.1451812 },
  };
  const SENTINELS = ['sentinel@example.test', 'sentinel%40example.test', '530-555-0142', 'img.example.test', 'SENTINEL', 'SYNTHETIC-EXCERPT', DESC_SENTINEL];
  const goldenPath = join(process.cwd(), 'ingest/fixtures/squarespace/golden-payload.json');
  const golden = () => JSON.parse(readFileSync(goldenPath, 'utf8')) as Record<string, unknown>[];
  const pgtapGolden = () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/tests/41_squarespace_sources.test.sql'), 'utf8');
    const block = /-- BEGIN golden squarespace\n([\s\S]*?)\n-- END golden squarespace/.exec(sql)?.[1] ?? '';
    const body = /\$golden\$([\s\S]*?)\$golden\$/.exec(block)?.[1];
    if (!body) throw new Error('pgTAP 41 has no golden squarespace block');
    return JSON.parse(body) as Record<string, unknown>[];
  };

  async function submitThroughRunner() {
    const clock = makeClock(NOW);
    const submits: { run: Record<string, unknown>; items: Record<string, unknown>[] }[] = [];
    const net = fakeNet(async (u, init) => {
      if (u.href === INGEST_URL) {
        const body = JSON.parse(String(init.body));
        if (body.op === 'due_sources') {
          return new Response(JSON.stringify({ grants: [{ grant: 'g-sf', run_id: 'r-sf', source: source({
            slug: 'tahoe-snowfest', family: 'html_squarespace', allowed_hosts: ['www.tahoesnowfest.org', 'tahoesnowfest.org'],
            allowed_methods: ['html'], page_cap: 2, config: SNOWFEST_CONFIG,
          }) }] }), { status: 200 });
        }
        if (body.op === 'submit_batch') {
          submits.push({ run: body.run, items: body.items });
          return new Response(JSON.stringify({ run_id: 'r-sf', status: 'ok', new: body.items.length, changed: 0, gone: 0, geocode: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ public_changed: false, processed: 0, remaining: 0 }), { status: 200 });
      }
      if (u.pathname === '/robots.txt') return text('User-agent: *\nAllow: /\n');
      if (u.href === LIST) return text(fixture('squarespace/eventlist-golden.html'), 200, { 'content-type': 'text/html' });
      return text('nf', 404);
    }, clock.now);
    const logs: string[] = [];
    const code = await main({
      env: { INGEST_URL, INGEST_HMAC_KEY: 'test-key' }, fetch: net.fetch,
      now: () => new Date(clock.now()), sleep: clock.sleep, log: (l) => logs.push(l),
    });
    return { code, submits, logs, urls: net.urls() };
  }

  it('the fixture is contaminated in every retained field and in excerpt, description and image', () => {
    const html = fixture('squarespace/eventlist-golden.html');
    expect(html).toMatch(/eventlist-title-link">[^<]*sentinel@example\.test<\/a>/); // title
    expect(html).toMatch(/eventlist-meta-address event-meta-item">[^<]*530-555-0142<a /); // venue name
    expect(html).toMatch(/href="\/events\/call-530-555-0142" class="eventlist-title-link"/); // href path → url and key
    expect(html).toMatch(/href="\/events\/golden-query\?q=sentinel%40example\.test" class="eventlist-title-link"/); // href query
    expect(html).toMatch(/href="http:\/\/maps\.google\.com\?q=1 Sentinel Way sentinel@example\.test[^"]*" class="eventlist-meta-address-maplink"/); // address
    for (const s of ['eventlist-excerpt"><p>SYNTHETIC-EXCERPT', DESC_SENTINEL, 'img.example.test/SENTINEL-IMG']) expect(html).toContain(s);
  });

  it('the real adapter drops every contact-bearing card as contact_in_fact and keeps two clean items', () => {
    const r = run('eventlist-golden.html');
    expect(r.status).toBe('ok');
    expect(r.filteredBy).toEqual({ contact_in_fact: 5 });
    expect(r.items.map((i) => i.title)).toEqual(['Golden Sample Night', 'Golden Fallback Morning']);
  });

  it('the payload the runner submits equals golden-payload.json and the pgTAP 41 golden block, with no sentinel', async () => {
    const { code, submits, urls } = await submitThroughRunner();
    expect(code).toBe(0);
    expect(urls).toContain(LIST);
    expect(submits).toHaveLength(1);
    expect(submits[0]!.run).toMatchObject({ status: 'ok', parser_version: 'html_squarespace.1-c6' });
    const sent = submits[0]!.items;
    expect(sent.length).toBe(2);
    expect(sent).toEqual(golden());
    expect(pgtapGolden()).toEqual(sent);
    const flat = JSON.stringify(sent);
    for (const bad of SENTINELS) expect(flat).not.toContain(bad);
    // named venue: geocoded by address later, so no fallback coordinates; fallback venue keeps config coordinates
    expect(sent[0]).not.toHaveProperty('lat');
    expect(sent[1]).toMatchObject({ venueName: 'Tahoe City', lat: 39.1677134, lng: -120.1451812 });
  });
});

describe('AC-B3B-06 contact guard and sentinel fields', () => {
  it('drops contact patterns and never emits excerpt, description or image sentinels', () => {
    const r = run('eventlist.html');
    const s = JSON.stringify(r.items);
    for (const bad of ['sentinel@example.test', '530-555-0142', 'img.example.test', DESC_SENTINEL, 'SYNTHETIC-EXCERPT', 'SENTINEL-IMG']) {
      expect(s).not.toContain(bad);
    }
    expect(r.filteredBy.contact_in_fact).toBe(2);
  });
});

describe('AC-B3B-07 createPoliteFetch scheduled path', () => {
  it('requests robots then listUrl with our UA; follows a same-host 301 within page_cap 2', async () => {
    const clock = makeClock(NOW);
    const body = fixture('squarespace/eventlist-past-only.html');
    const robots = `User-agent: *\nDisallow: /private\n\nUser-agent: ${ROBOTS_TOKEN}\nAllow: /\n`;
    const net = fakeNet((url) => {
      if (url.pathname === '/robots.txt') return text(robots);
      if (url.href === LIST) return redirect(`${LIST}?v=1`);
      if (url.href === `${LIST}?v=1`) return text(body, 200, { 'content-type': 'text/html' });
      return text('nf', 404);
    }, clock.now);
    const src = source({
      slug: 'tahoe-snowfest', family: 'html_squarespace', allowed_hosts: ['www.tahoesnowfest.org', 'tahoesnowfest.org'],
      allowed_methods: ['html'], page_cap: 2,
      config: { listUrl: LIST, tz: 'America/Los_Angeles' },
    });
    const polite = createPoliteFetch(src, { fetch: net.fetch, now: clock.now, sleep: clock.sleep });
    const r = await adapter.fetch({ source: src, fetch: polite as never, now: new Date(NOW) });
    expect(net.urls()).toEqual(['https://www.tahoesnowfest.org/robots.txt', LIST, `${LIST}?v=1`]);
    expect(UA).toBe(USER_AGENT);
    expect(r).toMatchObject({ status: 'ok', items: [] });
  });
  it('robots Disallow → robots_blocked with zero content requests', async () => {
    const clock = makeClock(NOW);
    const pf = fakePolite((url) => {
      if (url.pathname === '/robots.txt') return { body: `User-agent: ${ROBOTS_TOKEN}\nDisallow: /` };
      return { body: 'nope' };
    });
    const src = source({
      slug: 'tahoe-snowfest', family: 'html_squarespace', allowed_hosts: ['www.tahoesnowfest.org'],
      allowed_methods: ['html'], page_cap: 2, config: { listUrl: LIST },
    });
    const polite = createPoliteFetch(src, { fetch: pf.fetch as never, now: clock.now, sleep: clock.sleep });
    await expect(polite(LIST, { kind: 'html' })).rejects.toMatchObject({ code: 'robots_blocked' });
    expect(pf.urls()).toEqual(['https://www.tahoesnowfest.org/robots.txt']);
  });
});
describe('issue #99 multi-day past filter uses end, not start', () => {
  const page = (...cards: string[]) =>
    `<!DOCTYPE html><html><body><div class="eventlist eventlist--upcoming">${cards.join('\n')}</div></body></html>`;
  const timedRange = (slug: string, title: string, d0: string, d1: string, t0: string, t1: string) =>
    `<article class="eventlist-event eventlist-event--upcoming">
  <h1 class="eventlist-title"><a href="/events/${slug}" class="eventlist-title-link">${title}</a></h1>
  <ul class="eventlist-meta event-meta">
    <li class="eventlist-meta-item eventlist-meta-date event-meta-item"><time class="event-date" datetime="${d0}">${d0}</time></li>
    <li class="eventlist-meta-item eventlist-meta-date event-meta-item"><time class="event-date" datetime="${d1}">${d1}</time></li>
    <li class="eventlist-meta-item eventlist-meta-time event-meta-item"><time class="event-time-localized" datetime="${d0}">${t0}</time><time class="event-time-localized" datetime="${d1}">${t1}</time></li>
  </ul>
</article>`;
  const allDayRange = (slug: string, title: string, d0: string, d1: string) =>
    `<article class="eventlist-event eventlist-event--upcoming">
  <h1 class="eventlist-title"><a href="/events/${slug}" class="eventlist-title-link">${title}</a></h1>
  <ul class="eventlist-meta event-meta">
    <li class="eventlist-meta-item eventlist-meta-date event-meta-item"><time class="event-date" datetime="${d0}">${d0}</time></li>
    <li class="eventlist-meta-item eventlist-meta-date event-meta-item"><time class="event-date" datetime="${d1}">${d1}</time></li>
  </ul>
</article>`;
  const timedOneDay = (slug: string, title: string, day: string, start: string, end?: string) => {
    const endLi = end
      ? `<time class="event-time-localized-end" datetime="${day}">${end}</time>`
      : '';
    return `<article class="eventlist-event eventlist-event--upcoming">
  <h1 class="eventlist-title"><a href="/events/${slug}" class="eventlist-title-link">${title}</a></h1>
  <ul class="eventlist-meta event-meta">
    <li class="eventlist-meta-item eventlist-meta-date event-meta-item"><time class="event-date" datetime="${day}">${day}</time></li>
    <li class="eventlist-meta-item eventlist-meta-time event-meta-item"><time class="event-time-localized-start" datetime="${day}">${start}</time>${endLi}</li>
  </ul>
</article>`;
  };
  const allDayOne = (slug: string, title: string, day: string) =>
    `<article class="eventlist-event eventlist-event--upcoming">
  <h1 class="eventlist-title"><a href="/events/${slug}" class="eventlist-title-link">${title}</a></h1>
  <ul class="eventlist-meta event-meta">
    <li class="eventlist-meta-item eventlist-meta-date event-meta-item"><time class="event-date" datetime="${day}">${day}</time></li>
  </ul>
</article>`;

  // 2027-01-04 noon America/Los_Angeles (same calendar day as NOW in cfg tz)
  const dayTwo = new Date('2027-01-04T20:00:00Z');

  it('(a) keeps a 3-day timed card on day two while endsAt is still in the future', () => {
    const html = page(timedRange('md-a', 'Multi Day Timed Active', '2027-01-02', '2027-01-05', '5:00 PM', '11:00 AM'));
    const r = parseSquarespaceList(html, cfg(), dayTwo);
    expect(r.items.some((i) => i.title === 'Multi Day Timed Active')).toBe(true);
    expect(r.filteredBy.past ?? 0).toBe(0);
  });

  it('(b) keeps a 2-day all-day card when yesterday–today spans are still open (exclusive end tomorrow)', () => {
    const html = page(allDayRange('md-b', 'Multi Day All Day Active', '2027-01-03', '2027-01-04'));
    const r = parseSquarespaceList(html, cfg(), dayTwo);
    expect(r.items.some((i) => i.title === 'Multi Day All Day Active')).toBe(true);
    expect(r.filteredBy.past ?? 0).toBe(0);
  });

  it('(c) drops a timed card past when endsAt is before now', () => {
    const html = page(timedRange('md-c', 'Multi Day Timed Ended', '2027-01-01', '2027-01-03', '5:00 PM', '9:00 AM'));
    const r = parseSquarespaceList(html, cfg(), dayTwo);
    expect(r.items.some((i) => i.title === 'Multi Day Timed Ended')).toBe(false);
    expect(r.filteredBy.past).toBe(1);
  });

  it('(d) drops a single-day timed card with no end when start is before now', () => {
    const html = page(timedOneDay('md-d', 'Single Timed Started', '2027-01-04', '8:00 AM'));
    const r = parseSquarespaceList(html, cfg(), dayTwo);
    expect(r.items.some((i) => i.title === 'Single Timed Started')).toBe(false);
    expect(r.filteredBy.past).toBe(1);
  });

  it('(e) drops an all-day card when exclusive endDate is on or before today', () => {
    const html = page(
      allDayRange('md-e1', 'All Day Span Ended', '2027-01-01', '2027-01-02'),
      allDayOne('md-e2', 'All Day Single Ended', '2027-01-03'),
    );
    const r = parseSquarespaceList(html, cfg(), dayTwo);
    expect(r.items).toHaveLength(0);
    expect(r.filteredBy.past).toBe(2);
  });
});

describe('Amendment R4 (Bugbot on #86): venue fallback and q= decoding', () => {
  const card = (slug: string, title: string, day: string, meta: string) => `<article class="eventlist-event eventlist-event--upcoming">
  <h1 class="eventlist-title"><a href="/events/${slug}" class="eventlist-title-link">${title}</a></h1>
  <ul class="eventlist-meta event-meta">
    <li class="eventlist-meta-item eventlist-meta-date event-meta-item"><time class="event-date" datetime="${day}">${day}</time></li>
    <li class="eventlist-meta-item eventlist-meta-time event-meta-item"><time class="event-time-localized-start" datetime="${day}">5:00 PM</time></li>
    ${meta}
  </ul>
</article>`;
  const page = (...cards: string[]) => `<!DOCTYPE html><html><body><div class="eventlist eventlist--upcoming">${cards.join('\n')}</div></body></html>`;
  const mapLi = (q: string) => `<li class="eventlist-meta-item eventlist-meta-address event-meta-item"><a href="http://maps.google.com?q=${q}" class="eventlist-meta-address-maplink">(map)</a></li>`;

  it('an unnamed card with its own different address keeps it and gets no fallback pin or name', () => {
    const r = parseSquarespaceList(page(card('kb', 'Sample Kings Beach Night', '2027-02-10', mapLi('8318 N Lake Blvd, Kings Beach, CA, 96143 United States'))), cfg(), new Date(NOW));
    const it0 = r.items.find((i) => i.title === 'Sample Kings Beach Night');
    expect(it0).toBeDefined();
    expect(it0?.address).toBe('8318 N Lake Blvd, Kings Beach, CA, 96143');
    expect(it0?.lat).toBeUndefined();
    expect(it0?.lng).toBeUndefined();
    expect(it0?.venueName).toBe('Kings Beach');
    expect(it0?.town).toBe('Kings Beach');
  });

  it('an unnamed card with only a street line and no town gets no venue name, town or pin from cfg', () => {
    const r = parseSquarespaceList(page(card('st', 'Sample Street Only', '2027-02-14', mapLi('8318 N Lake Blvd'))), cfg(), new Date(NOW));
    const it0 = r.items.find((i) => i.title === 'Sample Street Only');
    expect(it0?.venueName).toBeUndefined();
    expect(it0?.town).toBeUndefined();
    expect(it0?.lat).toBeUndefined();
  });

  it('an unnamed card whose address equals cfg.venue.address keeps the fallback pin', () => {
    const r = parseSquarespaceList(page(card('tc', 'Sample Same Address', '2027-02-11', mapLi('tahoe city,  CA 96145'))), cfg(), new Date(NOW));
    const it0 = r.items.find((i) => i.title === 'Sample Same Address');
    expect(it0?.lat).toBe(cfg().venue!.lat);
    expect(it0?.lng).toBe(cfg().venue!.lng);
    expect(it0?.venueName).toBe('Tahoe City');
    // The real SnowFest "Street Faire" card says "Tahoe City, CA" (no ZIP): still the same place.
    const r2 = parseSquarespaceList(page(card('sf', 'Sample No Zip', '2027-02-11', mapLi('Tahoe City, CA'))), cfg(), new Date(NOW));
    expect(r2.items.find((i) => i.title === 'Sample No Zip')?.lat).toBe(cfg().venue!.lat);
  });

  it('invalid percent-encoding in q= does not abort the list', () => {
    const html = page(
      card('bad', 'Sample Bad Encoding', '2027-02-12', `<li class="eventlist-meta-item eventlist-meta-address event-meta-item">Sample Hall<a href="http://maps.google.com?q=50%25 off%ZZ Main St" class="eventlist-meta-address-maplink">(map)</a></li>`),
      card('ok', 'Sample Fine Card', '2027-02-13', ''),
    );
    const r = parseSquarespaceList(html, cfg(), new Date(NOW));
    expect(r.items.map((i) => i.title).sort()).toEqual(['Sample Bad Encoding', 'Sample Fine Card']);
  });
});
