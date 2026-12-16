import { computeWeeklySeries, parseIsoDate, timesNeedNextDay } from './schedule';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface FieldError {
  field: string;
  message: string;
  focusId: string;
}

export interface EventFormState {
  title: string;
  venueName: string;
  area: string;
  startDate: string;
  startTime: string;
  endTime: string;
  endNextDay: boolean;
  allDay: boolean;
  weekly: boolean;
  weekdays: number[];
  until: string;
  ongoing: boolean;
  excludedDates: string[];
  description: string;
  price: string;
  organizer: string;
  contactEmail: string;
  eventUrl: string;
  calendarUrl: string;
  calendarPermission: boolean;
  siteRights: boolean;
  socialRights: boolean;
  attachedCount: number;
}

export interface CalendarFormState {
  calendarUrl: string;
  organizer: string;
  area: string;
  contactEmail: string;
  calendarPermission: boolean;
  notes: string;
}

function pushUrl(errors: FieldError[], field: string, focusId: string, raw: string, label: string) {
  const val = raw.trim();
  if (!val) return;
  try {
    const u = new URL(val);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname.includes('.')) {
      errors.push({ field, focusId, message: `Enter a full ${label} starting with https:// or http://.` });
    }
  } catch {
    errors.push({ field, focusId, message: `Enter a full ${label} starting with https:// or http://.` });
  }
}

export function validateEventForm(s: EventFormState): FieldError[] {
  const errors: FieldError[] = [];
  const t = s.title.trim();
  if (t.length < 3 || t.length > 80) errors.push({ field: 'title', focusId: 'ev-title', message: 'Enter an event title (3–80 characters).' });
  if (!s.venueName.trim()) errors.push({ field: 'venueName', focusId: 'ev-venue', message: 'Enter a venue name.' });
  if (!s.area) errors.push({ field: 'area', focusId: 'ev-area', message: 'Choose a town or area.' });
  if (!parseIsoDate(s.startDate)) errors.push({ field: 'startDate', focusId: 'ev-start-date', message: 'Choose a start date.' });

  if (!s.allDay) {
    if (!s.startTime) errors.push({ field: 'startTime', focusId: 'ev-start-time', message: 'Enter a start time, or mark as all-day.' });
    else if (s.endTime && timesNeedNextDay(s.startTime, s.endTime) && !s.endNextDay) {
      errors.push({
        field: 'endTime',
        focusId: 'ev-end-time',
        message: 'End time is before start time. Adjust times or check “Ends the next day”.',
      });
    }
  }

  if (s.weekly) {
    if (s.weekdays.length === 0) {
      errors.push({ field: 'weekdays', focusId: 'weekday-mon', message: 'Select at least one weekday for a weekly event.' });
    }
    if (!s.ongoing) {
      if (!parseIsoDate(s.until)) {
        errors.push({ field: 'until', focusId: 'ev-until-date', message: 'Choose an end date, or mark the series as ongoing.' });
      } else {
        const series = computeWeeklySeries({
          startDate: s.startDate,
          weekdays: s.weekdays,
          until: s.until,
          ongoing: false,
          excludedDates: s.excludedDates,
        });
        if (!series.ok) {
          const msg =
            series.code === 'span_too_long'
              ? 'For a fixed series, use up to 26 dates across 180 days.'
              : 'All dates in this weekly series are excluded. Remove an excluded date or adjust the range.';
          errors.push({ field: 'until', focusId: 'ev-until-date', message: msg });
        }
      }
    }
  }

  const desc = s.description.trim();
  if (desc.length < 10 || desc.length > 2000) {
    errors.push({ field: 'description', focusId: 'ev-description', message: 'Enter a description between 10 and 2,000 characters.' });
  }
  if (desc.includes('<') || desc.includes('>')) {
    errors.push({ field: 'description', focusId: 'ev-description', message: 'Description cannot contain < or >.' });
  }

  if (!s.organizer.trim()) errors.push({ field: 'organizer', focusId: 'ev-organizer', message: 'Enter an organizer name.' });
  const email = s.contactEmail.trim();
  if (!email) errors.push({ field: 'contactEmail', focusId: 'ev-contact', message: 'Enter a contact email address.' });
  else if (!EMAIL_RE.test(email)) errors.push({ field: 'contactEmail', focusId: 'ev-contact', message: 'Enter a valid email address.' });

  pushUrl(errors, 'eventUrl', 'ev-event-url', s.eventUrl, 'URL');
  pushUrl(errors, 'calendarUrl', 'ev-monitor-cal-url', s.calendarUrl, 'calendar URL');

  if (s.calendarPermission && !s.calendarUrl.trim()) {
    errors.push({
      field: 'calendarUrl',
      focusId: 'ev-monitor-cal-url',
      message: 'Add a calendar URL to monitor when granting monitor permission.',
    });
  }

  if (s.attachedCount > 0 && !s.siteRights) {
    errors.push({
      field: 'siteRights',
      focusId: 'ev-listing-permission',
      message: 'Confirm listing permission for attached photos, or remove them before submitting.',
    });
  }

  return errors;
}

export function validateCalendarForm(s: CalendarFormState): FieldError[] {
  const errors: FieldError[] = [];
  const url = s.calendarUrl.trim();
  if (!url) errors.push({ field: 'calendarUrl', focusId: 'cal-url', message: 'Enter a public calendar URL.' });
  else pushUrl(errors, 'calendarUrl', 'cal-url', url, 'URL');

  if (!s.organizer.trim()) errors.push({ field: 'organizer', focusId: 'cal-organizer', message: 'Enter an organizer or venue name.' });

  const email = s.contactEmail.trim();
  if (!email) errors.push({ field: 'contactEmail', focusId: 'cal-contact', message: 'Enter a contact email address.' });
  else if (!EMAIL_RE.test(email)) errors.push({ field: 'contactEmail', focusId: 'cal-contact', message: 'Enter a valid email address.' });

  if (!s.calendarPermission) {
    errors.push({
      field: 'calendarPermission',
      focusId: 'cal-permission',
      message: 'Confirm permission so staff may check this calendar.',
    });
  }

  if (s.notes.length > 500) {
    errors.push({ field: 'notes', focusId: 'cal-notes', message: 'Notes must be 500 characters or fewer.' });
  }

  return errors;
}