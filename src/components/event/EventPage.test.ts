// AC14, AC15 (#192, Spec_Food_Drink_S1): the event page's tag pills follow the main category, and its breadcrumb list is the main list.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { VibeEvent } from '@/lib/data/types';
import type { EventRoute } from '@/lib/seo/routes';

vi.mock('@/config/public-env', () => ({ supabaseConfigured: () => false, publicEnv: { siteUrl: 'https://truckeevibes.com' } }));

import EventPage from './EventPage';

const BUILT = Date.parse('2026-12-04T18:00:00Z');
const base = {
  id: 'a', slug: 'example-event-aa0001', title: 'Example Event', summary: 'Synthetic summary.', startsAt: '2026-12-12T20:00:00Z', endsAt: null, allDay: false, startDate: null, endDate: null,
  timeKnown: true, venue: 'Example Hall', address: null, town: 'Truckee', area: 'truckee', lat: null, lng: null, categories: ['music'],
  priceKind: 'unknown', priceMin: null, priceMax: null, age: 'unknown', featured: false, url: 'https://example.org/e', ticketUrl: null, sources: ['Example Source A'],
} as VibeEvent;
const render = (o: Partial<VibeEvent>) => {
  const event = { ...base, ...o } as VibeEvent;
  const route: EventRoute = { slug: event.slug, state: 'upcoming', event, fromList: true };
  return renderToStaticMarkup(createElement(EventPage, { route, allRoutes: new Map([[event.slug, route]]), builtAtMs: BUILT })).replace(/<!-- -->/g, '').replace(/&amp;/g, '&');
};
const pills = (h: string) => [...h.matchAll(/<span class="tg">([^<]*)<\/span>/g)].map((m) => m[1]);

describe('AC15 EventPage pills', () => {
  it('pancake breakfast {food-drink, outdoors, family, kids, learning}: Kids, Outdoors', () => {
    expect(pills(render({ categories: ['food-drink', 'outdoors', 'family', 'kids', 'learning'] }))).toEqual(['Kids', 'Outdoors']);
  });
  it('line dance {food-drink, arts, nightlife}: Arts, Food & drink', () => {
    expect(pills(render({ categories: ['food-drink', 'arts', 'nightlife'] }))).toEqual(['Arts', 'Food & drink']);
  });
  it('a band at a bar {food-drink, music}: Music, Food & drink', () => {
    expect(pills(render({ categories: ['food-drink', 'music'] }))).toEqual(['Music', 'Food & drink']);
  });
});

const crumb = (h: string) => /<nav aria-label="Breadcrumb"[\s\S]*?<\/nav>/.exec(h)![0];

describe('AC17 the breadcrumb uses the main list', () => {
  it('a kids+music event crumbs to Kids', () => {
    const h = render({ categories: ['kids', 'music'] });
    expect(crumb(h)).toContain('<a href="/kids/">Kids</a>');
  });
  it('a music+arts event crumbs to Music (main), not Art', () => {
    const h = render({ categories: ['arts', 'music'] });
    expect(crumb(h)).toContain('<a href="/music/">Music</a>');
  });
});

describe('AC-SEO-A5-01 the page passes source homepages into the Event JSON-LD', () => {
  it('Alibi source → organizer name and its homepage', () => {
    const event = { ...base, sources: ['Alibi Ale Works (Truckee)'] } as VibeEvent;
    const route: EventRoute = { slug: event.slug, state: 'upcoming', event, fromList: true };
    const h = renderToStaticMarkup(
      createElement(EventPage, {
        route,
        allRoutes: new Map([[event.slug, route]]),
        builtAtMs: BUILT,
        sourceHomes: new Map([['Alibi Ale Works (Truckee)', 'https://www.alibialeworks.com/truckee']]),
      }),
    );
    const blocks = [...h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    const ev = blocks.find((b) => b['@type'] === 'Event');
    expect(ev.organizer).toEqual({ '@type': 'Organization', name: 'Alibi Ale Works', url: 'https://www.alibialeworks.com/truckee' });
  });
});
