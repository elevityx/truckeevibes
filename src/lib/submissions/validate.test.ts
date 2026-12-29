import { describe, expect, it, vi } from 'vitest';
import { cleanLine, cleanUrl, validateCalendarForm, validateEventForm, type EventFormState, type CalendarFormState } from './validate';

vi.useFakeTimers({ now: new Date('2026-12-28T20:00:00Z'), toFake: ['Date'] });

const baseEvent = (): EventFormState => ({
  title: 'Community Jam',
  venueName: 'Town Park',
  area: 'truckee',
  startDate: '2027-01-10',
  startTime: '18:00',
  endTime: '20:00',
  endNextDay: false,
  allDay: false,
  weekly: false,
  weekdays: [],
  until: '',
  ongoing: false,
  excludedDates: [],
  description: 'A friendly evening of live music downtown for neighbors and visitors.',
  price: '',
  organizer: 'Local Arts',
  contactEmail: 'organizer@example.test',
  eventUrl: '',
  calendarUrl: '',
  calendarPermission: false,
  siteRights: false,
  socialRights: false,
  attachedCount: 0,
});

describe('validateEventForm', () => {
  it('requires title, venue, area, schedule, organizer, email, and description length', () => {
    const errs = validateEventForm({ ...baseEvent(), title: 'ab', description: 'short' });
    expect(errs.some((e) => e.field === 'title')).toBe(true);
    expect(errs.some((e) => e.field === 'description')).toBe(true);
  });

  it('accepts overnight when end_next_day is set', () => {
    const errs = validateEventForm({
      ...baseEvent(),
      startTime: '22:00',
      endTime: '01:00',
      endNextDay: true,
    });
    expect(errs.find((e) => e.field === 'endTime')).toBeUndefined();
  });

  it('rejects end before start without end_next_day', () => {
    const errs = validateEventForm({ ...baseEvent(), startTime: '22:00', endTime: '21:00' });
    expect(errs.some((e) => e.field === 'endTime')).toBe(true);
  });

  it('weekly fixed series rejects more than 26 occurrences', () => {
    const errs = validateEventForm({
      ...baseEvent(),
      weekly: true,
      weekdays: [6],
      startDate: '2027-01-03',
      until: '2027-07-03',
      ongoing: false,
    });
    expect(errs.some((e) => e.field === 'until')).toBe(true);
  });

  it('requires site rights when photos attached', () => {
    const errs = validateEventForm({ ...baseEvent(), attachedCount: 1, siteRights: false });
    expect(errs.some((e) => e.field === 'siteRights')).toBe(true);
  });

  it('requires calendar URL when monitor permission checked', () => {
    const errs = validateEventForm({ ...baseEvent(), calendarPermission: true });
    expect(errs.some((e) => e.field === 'calendarUrl')).toBe(true);
  });
});

describe('validateCalendarForm', () => {
  const cal = (): CalendarFormState => ({
    calendarUrl: 'https://example.test/events',
    organizer: 'Venue Co',
    area: 'truckee',
    contactEmail: 'c@example.test',
    calendarPermission: true,
    notes: '',
  });

  it('requires url, organizer, contact, and permission', () => {
    expect(validateCalendarForm({ ...cal(), calendarUrl: '' }).length).toBeGreaterThan(0);
    expect(validateCalendarForm({ ...cal(), calendarPermission: false }).some((e) => e.field === 'calendarPermission')).toBe(true);
  });

  it('passes a minimal valid calendar lead', () => {
    expect(validateCalendarForm({ ...cal(), area: '' })).toHaveLength(0);
  });
});

// F6 and F15: whatever the server refuses, the form refuses first, on the field, with the reason.
describe('the form and the server agree', () => {
  const err = (patch: Partial<EventFormState>, field: string) =>
    validateEventForm({ ...baseEvent(), ...patch }).find((e) => e.field === field)?.message;

  it('accepts the plain entry', () => expect(validateEventForm(baseEvent())).toEqual([]));

  it.each([
    ['https://www.example.test/@venue', /@/],
    ['https://bit.ly/abc', /Shortened/],
    [`https://example.test/${'x'.repeat(300)}`, /too long/],
    ['www.example.test/event', /https:\/\//],
    ['ftp://example.test/event', /https:\/\//],
    ['https://example.test/a b', /space/],
    ['https://127.0.0.1/a', /https:\/\//],
    ['https://example.test:8080/a', /https:\/\//],
  ])('refuses the link %s', (url, why) => {
    expect(err({ eventUrl: url }, 'eventUrl')).toMatch(why);
    expect(validateCalendarForm({ calendarUrl: url, organizer: 'XC', area: '', contactEmail: 'c@example.test', calendarPermission: true, notes: '' })[0]?.message).toMatch(why);
  });

  it('upgrades http:// instead of refusing it', () => {
    expect(err({ eventUrl: 'http://example.test/a' }, 'eventUrl')).toBeUndefined();
    expect(cleanUrl(' HTTP://Example.test/A ')).toBe('https://Example.test/A');
  });

  it.each(['title', 'venueName', 'organizer'] as const)('refuses < or > in %s', (f) => {
    expect(err({ [f]: 'Kids <3 snow' }, f)).toMatch(/< or >/);
  });

  it('turns pasted line breaks and tabs into spaces', () => {
    expect(cleanLine(' Jazz\r\nContact:\tforged\u2028x ')).toBe('Jazz Contact: forged x');
  });

  it('refuses a past date and accepts today, on the Pacific calendar', () => {
    expect(err({ startDate: '2026-12-27' }, 'startDate')).toMatch(/past/);
    expect(err({ startDate: '2026-12-28' }, 'startDate')).toBeUndefined();
    expect(validateEventForm({ ...baseEvent(), startDate: '2026-12-28' }, '2026-12-28')).toEqual([]);
  });

  const weekly = { weekly: true, weekdays: [5], startDate: '2027-01-08', until: '2027-02-26' };
  it.each([
    ['2027-01-16', /Sat, Jan 16, 2027 is not one of the weekdays/],
    ['2027-01-01', /before the series starts/],
    ['2027-03-05', /after the series ends/],
  ])('refuses the excluded date %s by name', (d, why) => expect(err({ ...weekly, excludedDates: [d] }, 'excludedDates')).toMatch(why));
  it('accepts an excluded date of the series, and rechecks it when the weekdays change', () => {
    expect(err({ ...weekly, excludedDates: ['2027-01-15'] }, 'excludedDates')).toBeUndefined();
    expect(err({ ...weekly, weekdays: [6], excludedDates: ['2027-01-15'] }, 'excludedDates')).toMatch(/not one of the weekdays/);
  });
  it('names an end date before the start date', () => expect(err({ ...weekly, until: '2027-01-01' }, 'until')).toMatch(/before the start date/));

  it('asks for permission when a calendar link is given', () => {
    expect(err({ calendarUrl: 'https://example.test/c' }, 'calendarPermission')).toMatch(/Allow us/);
  });
  it('accepts a two-letter calendar organizer and a short note', () => {
    expect(validateCalendarForm({ calendarUrl: 'https://example.test/c', organizer: 'XC', area: '', contactEmail: 'c@example.test', calendarPermission: true, notes: 'RSS' })).toEqual([]);
  });
});
