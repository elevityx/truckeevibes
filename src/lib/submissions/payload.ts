import type { CalendarFormState, EventFormState } from './validate';

export interface IntakeMediaMeta {
  name: string;
  type: string;
  size: number;
}

export interface OrganizerIntakeBody {
  client_request_id: string;
  turnstile_token: string;
  /** Replay while still uploading: mint new finalize token + upload paths (no Turnstile re-check). */
  refresh_uploads?: boolean;
  website?: string | null;
  kind: 'event' | 'calendar';
  title?: string | null;
  description?: string | null;
  venue_name?: string | null;
  area?: string | null;
  organizer?: string | null;
  contact_email?: string | null;
  start_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  end_next_day?: boolean | null;
  all_day?: boolean | null;
  weekly?: boolean | null;
  weekdays?: number[] | null;
  until?: string | null;
  excluded_dates?: string[] | null;
  price?: string | null;
  event_url?: string | null;
  calendar_url?: string | null;
  calendar_permission?: boolean | null;
  site_rights?: boolean | null;
  social_rights?: boolean | null;
  media?: IntakeMediaMeta[] | null;
}

export function buildEventBody(
  s: EventFormState,
  clientRequestId: string,
  turnstileToken: string,
  media: IntakeMediaMeta[],
  honeypot: string,
): OrganizerIntakeBody {
  return {
    client_request_id: clientRequestId,
    turnstile_token: turnstileToken,
    website: honeypot || null,
    kind: 'event',
    title: s.title.trim(),
    description: s.description.trim(),
    venue_name: s.venueName.trim(),
    area: s.area || null,
    organizer: s.organizer.trim(),
    contact_email: s.contactEmail.trim(),
    start_date: s.startDate,
    start_time: s.allDay ? null : s.startTime || null,
    end_time: s.allDay ? null : s.endTime || null,
    end_next_day: s.allDay ? false : s.endNextDay,
    all_day: s.allDay,
    weekly: s.weekly,
    weekdays: s.weekly ? s.weekdays : null,
    until: s.weekly && !s.ongoing ? s.until : null,
    excluded_dates: s.weekly && s.excludedDates.length ? s.excludedDates : null,
    price: s.price.trim() || null,
    event_url: s.eventUrl.trim() || null,
    calendar_url: s.calendarUrl.trim() || null,
    calendar_permission: s.calendarUrl.trim() ? s.calendarPermission : null,
    site_rights: media.length ? s.siteRights : null,
    social_rights: media.length ? s.socialRights : null,
    media: media.length ? media : null,
  };
}

export function buildCalendarBody(
  s: CalendarFormState,
  clientRequestId: string,
  turnstileToken: string,
  honeypot: string,
): OrganizerIntakeBody {
  const notes = s.notes.trim();
  return {
    client_request_id: clientRequestId,
    turnstile_token: turnstileToken,
    website: honeypot || null,
    kind: 'calendar',
    title: s.organizer.trim(),
    description: notes || 'Calendar suggestion for staff review.',
    organizer: s.organizer.trim(),
    contact_email: s.contactEmail.trim(),
    area: s.area || null,
    calendar_url: s.calendarUrl.trim(),
    calendar_permission: s.calendarPermission,
  };
}