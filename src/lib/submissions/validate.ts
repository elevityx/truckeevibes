import { computeWeeklySeries, exclusionProblem, localDate, MAX_EXCLUDED, parseIsoDate, REGION_TZ, timesNeedNextDay } from './schedule';

// The same rules as the database (private.submission_line_ok, private.valid_event_url and svc_submission_create), so that an entry
// this form accepts is not refused later without a reason.
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const MAX_URL = 300;
const SHORTENERS = ['bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly', 'rebrand.ly'];

/** One line of text: pasted line breaks, tabs and repeated spaces become one space. */
export function cleanLine(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
}

/** The link as it is sent: an http:// address becomes https://. */
export function cleanUrl(raw: string): string {
  return raw.trim().replace(/^https?:\/\//i, 'https://');
}

function urlProblem(raw: string): string | null {
  const url = cleanUrl(raw);
  if (!url.startsWith('https://')) return 'Enter the full link, starting with https://.';
  if (url.length > MAX_URL) return `This link is too long (${MAX_URL} characters at most). Use a shorter page address.`;
  if (url.includes('@')) return 'Links that contain @ cannot be used. Link to another page, such as your website or ticket page.';
  if (/[\\\s\p{Cc}"'<>`]/u.test(url)) return 'This link has a space or a character that cannot be used. Copy it again from your browser.';
  const host = url.slice(8).split(/[/?#]/)[0]!.toLowerCase();
  if (SHORTENERS.some((s) => host === s || host.endsWith(`.${s}`))) return 'Shortened links cannot be used. Paste the full address of the page.';
  if (!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) || host.endsWith('.localhost')) {
    return 'Enter the full link, starting with https://.';
  }
  return null;
}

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

type Push = (field: string, focusId: string, message: string) => void;

const length = (s: string) => [...s].length; // characters, as the database counts them

function checkLine(push: Push, field: string, focusId: string, raw: string, min: number, max: number, need: string) {
  const v = cleanLine(raw);
  if (length(v) < min || length(v) > max) push(field, focusId, need);
  else if (/[<>]/.test(v)) push(field, focusId, 'Remove the < or > character.');
}

function checkUrl(push: Push, field: string, focusId: string, raw: string) {
  const problem = raw.trim() ? urlProblem(raw) : null;
  if (problem) push(field, focusId, problem);
}

function checkEmail(push: Push, focusId: string, raw: string) {
  const email = raw.trim();
  if (!email) push('contactEmail', focusId, 'Enter a contact email address.');
  else if (!EMAIL_RE.test(email) || email.length > 254) push('contactEmail', focusId, 'Enter a valid email address.');
}

export function validateEventForm(s: EventFormState, today = localDate(Date.now(), REGION_TZ)): FieldError[] {
  const errors: FieldError[] = [];
  const push: Push = (field, focusId, message) => errors.push({ field, focusId, message });
  checkLine(push, 'title', 'ev-title', s.title, 3, 80, 'Enter an event title (3–80 characters).');
  checkLine(push, 'venueName', 'ev-venue', s.venueName, 1, 80, 'Enter a venue name (up to 80 characters).');
  if (!s.area) push('area', 'ev-area', 'Choose a town or area.');
  if (!parseIsoDate(s.startDate)) push('startDate', 'ev-start-date', 'Choose a start date.');
  else if (s.startDate < today) {
    push('startDate', 'ev-start-date', s.weekly
      ? 'The start date is in the past. For a series that is already running, enter its next date.'
      : 'The start date is in the past. Choose today or a later date.');
  }

  if (!s.allDay) {
    if (!s.startTime) push('startTime', 'ev-start-time', 'Enter a start time, or mark as all-day.');
    else if (s.endTime && timesNeedNextDay(s.startTime, s.endTime) && !s.endNextDay) {
      push('endTime', 'ev-end-time', 'End time is before start time. Adjust times or check “Ends the next day”.');
    }
  }

  if (s.weekly) {
    if (s.weekdays.length === 0) push('weekdays', 'weekday-mon', 'Select at least one weekday for a weekly event.');
    if (!s.ongoing) {
      if (!parseIsoDate(s.until)) push('until', 'ev-until-date', 'Choose an end date, or mark the series as ongoing.');
      else if (parseIsoDate(s.startDate) && s.until < s.startDate) push('until', 'ev-until-date', 'The end date is before the start date.');
      else {
        const series = computeWeeklySeries({
          startDate: s.startDate,
          weekdays: s.weekdays,
          until: s.until,
          ongoing: false,
          excludedDates: s.excludedDates,
        });
        if (!series.ok && series.code === 'span_too_long') {
          push('until', 'ev-until-date', 'For a fixed series, use up to 26 dates across 180 days.');
        } else if (!series.ok && series.code === 'no_dates_left') {
          push('until', 'ev-until-date', 'This series has no dates. Remove an excluded date or adjust the weekdays or end date.');
        }
      }
    }
    const off = s.weekdays.length ? s.excludedDates.map((d) => exclusionProblem(s, d)).find(Boolean) : null;
    if (off) push('excludedDates', 'ev-exclude-date', `${off} Remove it from the excluded dates.`);
    else if (s.excludedDates.length > MAX_EXCLUDED) push('excludedDates', 'ev-exclude-date', `Exclude ${MAX_EXCLUDED} dates at most.`);
  }

  const desc = s.description.trim();
  if (length(desc) < 10 || length(desc) > 2000) push('description', 'ev-description', 'Enter a description between 10 and 2,000 characters.');
  else if (/[<>]/.test(desc)) push('description', 'ev-description', 'Description cannot contain < or >.');

  checkLine(push, 'organizer', 'ev-organizer', s.organizer, 1, 100, 'Enter an organizer name (up to 100 characters).');
  checkEmail(push, 'ev-contact', s.contactEmail);
  checkUrl(push, 'eventUrl', 'ev-event-url', s.eventUrl);
  checkUrl(push, 'calendarUrl', 'ev-monitor-cal-url', s.calendarUrl);
  if (s.calendarPermission && !s.calendarUrl.trim()) {
    push('calendarUrl', 'ev-monitor-cal-url', 'Add a calendar URL to monitor when granting monitor permission.');
  }
  if (s.calendarUrl.trim() && !s.calendarPermission) {
    push('calendarPermission', 'ev-monitor-permission', 'Allow us to check the calendar URL, or remove the URL.');
  }

  if (s.attachedCount > 0 && !s.siteRights) {
    push('siteRights', 'ev-listing-permission', 'Confirm listing permission for attached photos, or remove them before submitting.');
  }

  return errors;
}

export function validateCalendarForm(s: CalendarFormState): FieldError[] {
  const errors: FieldError[] = [];
  const push: Push = (field, focusId, message) => errors.push({ field, focusId, message });
  if (!s.calendarUrl.trim()) push('calendarUrl', 'cal-url', 'Enter a public calendar URL.');
  else checkUrl(push, 'calendarUrl', 'cal-url', s.calendarUrl);
  checkLine(push, 'organizer', 'cal-organizer', s.organizer, 1, 100, 'Enter an organizer or venue name (up to 100 characters).');
  checkEmail(push, 'cal-contact', s.contactEmail);
  if (!s.calendarPermission) push('calendarPermission', 'cal-permission', 'Confirm permission so staff may check this calendar.');
  if (length(s.notes.trim()) > 500) push('notes', 'cal-notes', 'Notes must be 500 characters or fewer.');
  else if (/[<>]/.test(s.notes)) push('notes', 'cal-notes', 'Notes cannot contain < or >.');
  return errors;
}
