// Coverage Gaps B3b — AC-B3B-05, AC-B3B-06
import { describe, expect, it } from 'vitest';
import { DESC_SENTINEL, fixture } from '../testing/fakes';
import { adapter, parseWebflowList, type WebflowConfig } from './htmlWebflow';

// Dec 2026 rows in asc.html are in-window for this clock (spec replay uses 2026-11-30; squarespace tests use 2027-01-04).
const NOW = Date.parse('2026-11-30T20:00:00Z');
const cfg: WebflowConfig = {
  listUrl: 'https://www.asctrainingcenter.org/events',
  attr: 'data-rc',
  tz: 'America/Los_Angeles',
  venue: { name: 'Auburn Ski Club Training Center', address: '19960 Boreal Ridge Rd, Soda Springs, CA 95728', town: 'Soda Springs', lat: 39.3364, lng: -120.3497 },
};

function run(name: string) {
  return parseWebflowList(fixture(`webflow/${name}`), cfg, new Date(NOW));
}

describe('AC-B3B-05 Webflow asc.html', () => {
  it('distinguishes a complete empty listing from one with an unvisited next page', () => {
    const html = fixture('webflow/asc-empty.html');
    const read = (body: string) => parseWebflowList(body, cfg, new Date(NOW));
    expect(read(html)).toMatchObject({ inventoryComplete: true, coveredFrom: '2026-11-30', coveredUntil: '2027-12-02' });
    expect(read(html.replace('<body>', '<head><link rel="next" href="?page=2"></head><body>'))).toMatchObject({ errorCode: 'partial_calendar', coveredUntil: '2026-11-30' });
    expect(read(html.replace('</body>', '<a class="w-pagination-next" href="?page=2">Next</a></body>'))).toMatchObject({
      errorCode: 'partial_calendar', coveredFrom: '2026-11-30', coveredUntil: '2026-11-30',
    });
  });
  it('counts race cards independently of nested category chips and the separate program directory', () => {
    const card = '<div class="w-dyn-item"><div data-rc="item"><div data-rc="name">Sample Sprint</div>'
      + '<div data-rc="date">December 20, 2026</div><div class="w-dyn-list"><div class="w-dyn-items">'
      + '<div class="w-dyn-item"><div data-rc="cat-multi">Nordic</div></div></div></div></div></div>';
    const directory = '<div class="at-event_collection w-dyn-list"><div class="at-event_grid w-dyn-items">'
      + '<div class="at-event_holder w-dyn-item"><a class="at-event-card" href="https://example.org/">Race circuit</a></div></div></div>';
    const read = (extra: string) => parseWebflowList('<section class="race-calendar_wrap"><div class="w-dyn-list">'
      + '<div class="w-dyn-items">' + card + extra + '</div></div></section>' + directory, cfg, new Date(NOW));
    const complete = read('');
    expect(complete.items.map(i => i.title)).toEqual(['Sample Sprint']);
    expect(complete.inventoryComplete).toBe(true);
    expect(read('<div class="w-dyn-item"><div>Unrecognized race</div></div>')).toMatchObject({
      errorCode: 'partial_calendar', errorDetail: 'layout_changed', coveredUntil: '2026-11-30',
    });
  });
  it('parses all-day items with keys, links and coded drops', () => {
    const r = run('asc.html');
    expect(r.status).toBe('ok');
    expect(r.items.length).toBe(8);
    expect(r.filteredBy).toMatchObject({ date_unparsed: 1, card_unparsed: 1, contact_in_fact: 2 });
    for (const i of r.items) {
      expect(i.allDay).toBe(true);
      expect(i.externalKey).toMatch(/^webflow:www\.asctrainingcenter\.org#/);
      expect(i.url).toMatch(/^https:\/\/www\.asctrainingcenter\.org/);
    }
    const hash = r.items.find((i) => i.title.includes('Hash'));
    expect(hash?.url).toBe(cfg.listUrl);
    const rel = r.items.find((i) => i.title.includes('Relative'));
    expect(rel?.url).toBe('https://www.asctrainingcenter.org/nested/sample-page');
    const s = JSON.stringify(r.items);
    expect(s).not.toContain('SYNTHETIC-DESC');
    expect(s).not.toContain(DESC_SENTINEL);
  });
  it('asc-noyear.html → no_year', () => {
    const r = run('asc-noyear.html');
    expect(r.filteredBy.no_year).toBe(1);
    expect(r.items).toHaveLength(0);
  });
  it('a page whose cards all lack a year is layout_changed, not ok with 0 items (Amendment R2 item 2)', () => {
    const r = run('asc-noyear.html');
    expect(r.status).toBe('parse_error');
    expect(r.errorCode).toBe('layout_changed');
  });
  it('no_year counts as malformed in the >50% threshold: 2 of 3 without a year → layout_changed; 1 of 3 → ok', () => {
    const card = (name: string, date: string) =>
      `<div role="listitem" class="w-dyn-item"><div data-rc="item"><div data-rc="name">${name}</div><div data-rc="date">${date}</div><a data-rc="page" href="#">Event page</a></div></div>`;
    const page = (cards: string[]) => `<!DOCTYPE html><html><body><div class="w-dyn-list"><div role="list" class="w-dyn-items">${cards.join('')}</div></div></body></html>`;
    const most = parseWebflowList(page([card('Sample One', 'January 15'), card('Sample Two', 'January 16'), card('Sample Three', 'January 17, 2027')]), cfg, new Date(NOW));
    expect(most).toMatchObject({ status: 'parse_error', errorCode: 'layout_changed', items: [] });
    expect(most.filteredBy.no_year).toBe(2);
    const few = parseWebflowList(page([card('Sample One', 'January 15'), card('Sample Two', 'January 16, 2027'), card('Sample Three', 'January 17, 2027')]), cfg, new Date(NOW));
    expect(few.status).toBe('ok');
    expect(few.filteredBy.no_year).toBe(1);
    expect(few.items.map((i) => i.title)).toEqual(['Sample Two', 'Sample Three']);
  });
  it('asc-empty.html → ok, 0', () => {
    const r = run('asc-empty.html');
    expect(r.status).toBe('ok');
    expect(r.items).toHaveLength(0);
  });
  it('asc-all-malformed.html (≥51% malformed) → layout_changed', () => {
    const r = run('asc-all-malformed.html');
    expect(r.status).toBe('parse_error');
    expect(r.errorCode).toBe('layout_changed');
  });
});

describe('AC-B3B-06 contact guard (Webflow)', () => {
  it('drops sentinel contact patterns and never reads data-rc desc', () => {
    const r = run('asc.html');
    expect(r.filteredBy.contact_in_fact).toBe(2);
    const s = JSON.stringify(r.items);
    expect(s).not.toContain('sentinel@example.test');
  });
});

describe('identity', () => {
  it('is html_webflow.2', () => {
    expect(adapter.family).toBe('html_webflow');
    expect(adapter.version).toBe('html_webflow.2');
  });
});
describe('Amendment R4 (Bugbot on #86): page link in either attribute order', () => {
  const item = (name: string, date: string, anchor: string) =>
    `<div role="listitem" class="w-dyn-item"><div data-rc="item"><div data-rc="name">${name}</div><div data-rc="date">${date}</div><div data-rc="cat">Nordic</div>${anchor}</div></div>`;
  const page = (...items: string[]) =>
    `<!DOCTYPE html><html><body><div class="w-dyn-list"><div role="list" class="w-dyn-items">${items.join('')}</div></div></body></html>`;
  it('reads href when it comes before data-rc="page"', () => {
    const html = page(
      item('Sample Href First', 'December 20, 2026', '<a href="/href-first" data-rc="page">Event page</a>'),
      item('Sample Rc First', 'December 21, 2026', '<a data-rc="page" href="/rc-first">Event page</a>'),
    );
    const r = parseWebflowList(html, cfg, new Date(NOW));
    expect(r.items.find((i) => i.title === 'Sample Href First')?.url).toBe('https://www.asctrainingcenter.org/href-first');
    expect(r.items.find((i) => i.title === 'Sample Rc First')?.url).toBe('https://www.asctrainingcenter.org/rc-first');
  });
});
