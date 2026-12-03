import type { VibeEvent } from '@/lib/data/types';
import { notEndedAt, withSpan } from '@/lib/filters/predicates';

type EventSpan = Pick<VibeEvent, 'startsAt' | 'endsAt' | 'allDay' | 'startDate' | 'endDate'>;

function asEvent(e: EventSpan): VibeEvent {
  return {
    id: '',
    slug: '',
    title: '',
    summary: '',
    timeKnown: true,
    venue: null,
    address: null,
    town: null,
    area: null,
    lat: null,
    lng: null,
    categories: [],
    priceKind: 'unknown',
    priceMin: null,
    priceMax: null,
    age: 'unknown',
    featured: false,
    url: null,
    ticketUrl: null,
    sources: [],
    ...e,
  };
}

export function isOnAt(e: EventSpan, at: number): boolean {
  return notEndedAt(withSpan(asEvent(e)), at);
}

export type EventPageState = 'upcoming' | 'cancelled' | 'ended' | 'cancelled-ended';

export function pageStateAt(cancelled: boolean, e: EventSpan, at: number): EventPageState {
  const on = isOnAt(e, at);
  if (cancelled) return on ? 'cancelled' : 'cancelled-ended';
  return on ? 'upcoming' : 'ended';
}

export const isIndexableState = (s: EventPageState) => s === 'upcoming' || s === 'cancelled';