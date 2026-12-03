import { timeText } from '@/components/list/when';
import type { VibeEvent } from '@/lib/data/types';
import { REGION_TZ } from '@/lib/filters/predicates';
import { AREA_LABELS } from '@/lib/filters/state';
import { dayLabel, startOfDay, toUtc } from '@/lib/time/pacific';

const SUFFIX = 'Everything happening around Truckee and North Tahoe, on one list.';

function startIso(e: VibeEvent, tz: string): string {
  if (e.allDay && e.startDate) {
    const noon = toUtc(e.startDate, '12:00', tz);
    if (noon === 'dst_gap') return new Date(startOfDay(e.startDate, tz)).toISOString();
    return noon;
  }
  return e.startsAt;
}

function townBit(e: VibeEvent): string {
  return e.town ? `, ${e.town}` : '';
}

function lead(e: VibeEvent, tz: string): string {
  const tt = timeText(e, tz);
  if (e.venue) {
    if (e.allDay) return `All day at ${e.venue}${townBit(e)}.`;
    if (!e.timeKnown) return `At ${e.venue}${townBit(e)}.`;
    return `${tt} at ${e.venue}${townBit(e)}.`;
  }
  if (e.town) return `${e.allDay ? 'All day' : tt} in ${e.town}.`;
  return `${tt}.`;
}

function pricePart(e: VibeEvent): string {
  if (e.priceKind === 'free') return 'Free';
  if (e.ticketUrl) return "Tickets on the organizer's site";
  return "Details on the organizer's site";
}

export function eventTitle(e: VibeEvent): string {
  const tz = REGION_TZ;
  const place = e.town ?? (e.area ? AREA_LABELS[e.area] : null) ?? 'North Tahoe';
  return `${e.title} · ${dayLabel(startIso(e, tz), tz)} · ${place} | TruckeeVibes`;
}

export function eventDescription(e: VibeEvent): string {
  const tz = REGION_TZ;
  return `${lead(e, tz)} ${pricePart(e)}. ${SUFFIX}`;
}