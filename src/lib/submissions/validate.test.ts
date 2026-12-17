import { describe, expect, it } from 'vitest';
import { validateCalendarForm, validateEventForm, type EventFormState, type CalendarFormState } from './validate';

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