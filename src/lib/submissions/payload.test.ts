import { describe, expect, it } from 'vitest';
import { buildCalendarBody, buildEventBody } from './payload';
import type { CalendarFormState, EventFormState } from './validate';

const event: EventFormState = {
  title: 'Trail Day',
  venueName: 'Forest Trailhead',
  area: 'truckee',
  startDate: '2027-03-01',
  startTime: '09:00',
  endTime: '11:00',
  endNextDay: false,
  allDay: false,
  weekly: false,
  weekdays: [],
  until: '',
  ongoing: false,
  excludedDates: [],
  description: 'Help restore a neighborhood trail with friends and neighbors.',
  price: 'Free',
  organizer: 'Trail Friends',
  contactEmail: 'trail@example.test',
  eventUrl: 'https://example.test/trail',
  calendarUrl: '',
  calendarPermission: false,
  siteRights: true,
  socialRights: false,
  attachedCount: 1,
};

describe('buildEventBody', () => {
  it('maps timed one-time events and optional media rights', () => {
    const body = buildEventBody(event, '11111111-1111-4111-8111-111111111111', 'tok', [
      { name: 'flyer.jpg', type: 'image/jpeg', size: 1200 },
    ], '');
    expect(body.kind).toBe('event');
    expect(body.weekly).toBe(false);
    expect(body.site_rights).toBe(true);
    expect(body.media).toHaveLength(1);
    expect(body.end_next_day).toBe(false);
  });

  it('sends weekly recurrence and exclusions', () => {
    const body = buildEventBody(
      {
        ...event,
        weekly: true,
        weekdays: [6, 0],
        ongoing: false,
        until: '2027-04-01',
        excludedDates: ['2027-03-14'],
      },
      '22222222-2222-4222-8222-222222222222',
      'tok',
      [],
      '',
    );
    expect(body.weekdays).toEqual([6, 0]);
    expect(body.until).toBe('2027-04-01');
    expect(body.excluded_dates).toEqual(['2027-03-14']);
  });

  it('includes honeypot website field when set', () => {
    const body = buildEventBody(event, '33333333-3333-4333-8333-333333333333', 'tok', [], 'http://spam.test');
    expect(body.website).toBe('http://spam.test');
  });
});

describe('buildCalendarBody', () => {
  const cal: CalendarFormState = {
    calendarUrl: 'https://venue.example.test/events',
    organizer: 'Venue',
    area: 'reno_carson',
    contactEmail: 'hi@venue.test',
    calendarPermission: true,
    notes: 'RSS feed on the events page.',
  };

  it('maps calendar-only leads without event schedule fields', () => {
    const body = buildCalendarBody(cal, '44444444-4444-4444-8444-444444444444', 'tok', '');
    expect(body.kind).toBe('calendar');
    expect(body.calendar_url).toBe(cal.calendarUrl);
    expect(body.start_date).toBeUndefined();
    expect(body.calendar_permission).toBe(true);
  });
});

describe('what is sent matches what was checked', () => {
  const ID = '55555555-5555-4555-8555-555555555555';
  it('cleans single-line text and links', () => {
    const b = buildEventBody({ ...event, title: 'Trail\nDay', eventUrl: 'http://example.test/trail' }, ID, 'tok', [], '');
    expect(b.title).toBe('Trail Day');
    expect(b.event_url).toBe('https://example.test/trail');
  });
  it('drops a stale "ends the next day" once the end time no longer needs it', () => {
    expect(buildEventBody({ ...event, startTime: '19:00', endTime: '22:00', endNextDay: true }, ID, 'tok', [], '').end_next_day).toBe(false);
    expect(buildEventBody({ ...event, startTime: '19:00', endTime: '01:00', endNextDay: true }, ID, 'tok', [], '').end_next_day).toBe(true);
  });
});
