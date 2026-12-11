// AC-R1b-06: day groups on the visual fixture.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'cheerio';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { parseSnapshot } from '@/components/list/snapshot';
import { applyFilters, withSpan } from '@/lib/filters/predicates';
import { EMPTY_FILTERS } from '@/lib/filters/state';
import { listBySlug, mainList } from '@/lib/lists';
import DayGroup, { planDays } from './DayGroup';

const enrollment = vi.hoisted(() => ({ preview: false, enrollOpen: true }));
vi.mock('@/components/newsletter/useNlEnrollment', () => ({ useNlEnrollment: () => enrollment }));

const TZ = 'America/Los_Angeles';
const NOW = Date.parse('2026-10-15T15:00:00Z');
const snap = parseSnapshot(JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures/snapshot-visual.json'), 'utf8')));
const all = snap.events.map((e) => withSpan(e, TZ));
const strip = (h: string) => h.replace(/<!-- -->/g, '').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');

describe('AC-R1b-06 planDays (no filters, list all)', () => {
  const plan = planDays(applyFilters(all, EMPTY_FILTERS, NOW, TZ), { now: NOW, tz: TZ, fillEmpty: true });
  it('7 day heads Thu Oct 15 to Wed Oct 21', () => {
    expect(plan.days.map((d) => d.date)).toEqual(['2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18', '2026-10-19', '2026-10-20', '2026-10-21']);
    expect(plan.days.map((d) => d.events.length)).toEqual([1, 2, 0, 3, 1, 1, 1]);
  });
  it('Later: 26 more through Nov 11', () => {
    expect(plan.later.total).toBe(26);
    expect(plan.later.last).toBe('2026-11-11');
  });
});

describe('AC-R1b-06 DayGroup render', () => {
  const html = (events = all, o: Partial<{ filtered: boolean; fillEmpty: boolean }> = {}) =>
    strip(renderToStaticMarkup(createElement(DayGroup, { events, tz: TZ, now: NOW, fillEmpty: o.fillEmpty ?? true, onOpen: () => {} })));
  it('every day is shown; an empty day says so', () => {
    const h = html(applyFilters(all, EMPTY_FILTERS, NOW, TZ));
    expect(h).toContain('Today · Thursday, Oct 15');
    expect(h).toContain('Today · Thu Oct 15');
    expect(h).toContain('Saturday, Oct 17');
    expect(h).toContain('aria-label="Jump to a day"');
    const shortcuts = [...h.matchAll(/href="#(events-[0-9-]+)"/g)];
    expect(shortcuts).toHaveLength(3);
    for (const [, id] of shortcuts) expect(h).toContain(`id="${id}"`);
    expect(h).toContain('Wed Oct 21');
    expect(h.match(/<h2 class="gh"[^>]*>/g)!.length).toBeGreaterThanOrEqual(7);
    expect(h.match(/Nothing listed yet\. Organizers: <a href="\/sources\/#add">add your calendar<\/a>\./g)).toHaveLength(1);
  });
  it('Later divider, exactly 6 Later rows, then Show the rest (20 more)', () => {
    const h = html(applyFilters(all, EMPTY_FILTERS, NOW, TZ));
    expect(h).toContain('26 more through Nov 11');
    expect(h).toContain('Show the rest (20 more)');
    const later = h.slice(h.indexOf('class="later"'));
    expect(later.match(/class="drow"/g)).toHaveLength(6);
    const before = h.slice(0, h.indexOf('class="later"'));
    expect(before.match(/class="drow"/g)).toHaveLength(9);
  });
  it('with the Truckee filter there is no empty-day placeholder', () => {
    const f = applyFilters(all, { ...EMPTY_FILTERS, areas: ['truckee'] }, NOW, TZ);
    const h = html(f, { fillEmpty: false });
    expect(h).not.toContain('Nothing listed yet');
  });
});

describe('calendar signup invitation placement', () => {
  it.each([0, 1, 2, 3, 4])('places at most one invitation among %i event rows', (count) => {
    const events = [all[0], ...all.slice(9, 13)].slice(0, count);
    const $ = load(renderToStaticMarkup(createElement(DayGroup, {
      events, tz: TZ, now: NOW, fillEmpty: true, newsletterInvite: true, onOpen: () => {},
    })));
    expect($('.nl-banner')).toHaveLength(count > 0 ? 1 : 0);
    expect($('.rows > li')).toHaveLength(count);
    expect($('.rows .nl-banner')).toHaveLength(0);
    const sequence = $('.drow, .nl-banner').toArray();
    expect(sequence.filter((el) => $(el).hasClass('drow'))).toHaveLength(count);
    if (count > 0) expect($(sequence[Math.min(count, 3)]).hasClass('nl-banner')).toBe(true);
    if (count > 1) expect($('.later .nl-banner')).toHaveLength(1);
  });

  it('keeps the invitation between event-only lists when it lands mid-day', () => {
    const events = all.slice(0, 4).map((event) => ({ ...event, startsAt: all[0].startsAt }));
    const $ = load(renderToStaticMarkup(createElement(DayGroup, {
      events, tz: TZ, now: NOW, fillEmpty: false, newsletterInvite: true, onOpen: () => {},
    })));
    expect($('.nl-banner').prev('ul').children()).toHaveLength(3);
    expect($('.nl-banner').next('ul').children()).toHaveLength(1);
    expect($('.dayh .cnt').text()).toBe('4');
  });
});

describe('Today chip at the Pacific midnight boundary', () => {
  const at = (iso: string) => Date.parse(iso);
  const renderAt = (now: number) =>
    strip(
      renderToStaticMarkup(
        createElement(DayGroup, {
          events: applyFilters(all, EMPTY_FILTERS, now, TZ),
          tz: TZ,
          now,
          fillEmpty: true,
          onOpen: () => {},
        }),
      ),
    );
  it('23:59 PDT Oct 15 labels Today with chip day 15; 00:01 PDT Oct 16 labels 16', () => {
    const h15 = renderAt(at('2026-10-16T06:59:00Z'));
    expect(h15.match(/class="dchip day today"/g)).toHaveLength(1);
    expect(h15.match(/class="dchip day today"[^>]*>[\s\S]*?<span class="dd">15<\/span>/)).toBeTruthy();
    const h16 = renderAt(at('2026-10-16T07:01:00Z'));
    expect(h16.match(/class="dchip day today"/g)).toHaveLength(1);
    expect(h16.match(/class="dchip day today"[^>]*>[\s\S]*?<span class="dd">16<\/span>/)).toBeTruthy();
  });
  it('places a date chip immediately before every dated heading', () => {
    const $ = load(renderAt(NOW));
    const dated = $('.dayh > .dchip.day + h2.gh');
    expect(dated).toHaveLength($('h2.gh').length - 1); // exclude the standalone "Later" heading
    expect(dated).toHaveLength($('.dchip.day').length);
  });
});

describe('active list row tones', () => {
  it('active music colors every glyph tone-music', () => {
    const music = applyFilters(all, EMPTY_FILTERS, NOW, TZ).filter((e) => listBySlug('music')!.match(e));
    const h = strip(
      renderToStaticMarkup(
        createElement(DayGroup, {
          events: music,
          tz: TZ,
          now: NOW,
          fillEmpty: true,
          active: 'music',
          onOpen: () => {},
        }),
      ),
    );
    const tones = [...h.matchAll(/class="glyph dsk tone-([^"]+)"/g)].map((m) => m[1]);
    expect(tones.length).toBeGreaterThan(0);
    expect(tones.every((t) => t === 'music')).toBe(true);
  });
});

describe('AC16 (#192) row tone is the main list', () => {
  it('on the visual fixture every glyph tone equals tone-${mainList(e)} (all music here: the fixture has no kids rows)', () => {
    const music = applyFilters(all, EMPTY_FILTERS, NOW, TZ).filter((e) => listBySlug('music')!.match(e));
    expect(music.every((e) => mainList(e) === 'music')).toBe(true);
    const h = strip(renderToStaticMarkup(createElement(DayGroup, { events: music, tz: TZ, now: NOW, fillEmpty: true, active: 'music', onOpen: () => {} })));
    const tones = [...h.matchAll(/class="glyph dsk tone-([^"]+)"/g)].map((m) => m[1]);
    expect(tones).toHaveLength(music.length);
    expect(tones).toEqual(music.map((e) => mainList(e) ?? 'other'));
  });
  it('a kids+music row on the Music list takes the kids tone (the main), not the active list', () => {
    const e = { ...all.find((x) => listBySlug('music')!.match(x))!, categories: ['kids', 'music'], age: 'unknown' as const };
    const h = strip(renderToStaticMarkup(createElement(DayGroup, { events: [e], tz: TZ, now: NOW, fillEmpty: true, active: 'music', onOpen: () => {} })));
    expect(h).toContain('class="glyph dsk tone-kids"');
  });
});
