'use client';

import Turnstile from '@/components/ui/Turnstile';
import { AREA_DEFS } from '@/lib/areas';
import { supabaseConfigured } from '@/config/public-env';
import {
  organizerFinalize,
  organizerSubmit,
  submitUserMessage,
  uploadSubmissionMedia,
} from '@/lib/data/submissions';
import { emptyRetryState, type IntakeRetryState } from '@/lib/submissions/intakeHandle';
import { runOrganizerIntakeFlow } from '@/lib/submissions/intakeFlow';
import { buildCalendarBody, buildEventBody, type IntakeMediaMeta } from '@/lib/submissions/payload';
import { MAX_IMAGES, preparePhoto } from '@/lib/submissions/photo';
import {
  computeWeeklySeries,
  defaultWeekdayFromStart,
  exclusionProblem,
  formatDateCompact,
  MAX_EXCLUDED,
  timesNeedNextDay,
  weeklySummaryLabel,
} from '@/lib/submissions/schedule';
import {
  validateCalendarForm,
  validateEventForm,
  type CalendarFormState,
  type EventFormState,
  type FieldError,
} from '@/lib/submissions/validate';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import './submit.css';

const WEEKDAYS = [
  { v: 1, label: 'Mon' },
  { v: 2, label: 'Tue' },
  { v: 3, label: 'Wed' },
  { v: 4, label: 'Thu' },
  { v: 5, label: 'Fri' },
  { v: 6, label: 'Sat' },
  { v: 0, label: 'Sun' },
];

type Attached = { id: string; file: File; preview: string };

const emptyCalendar = (): CalendarFormState => ({
  calendarUrl: '',
  organizer: '',
  area: '',
  contactEmail: '',
  calendarPermission: false,
  notes: '',
});

const emptyEvent = (): EventFormState => ({
  title: '',
  venueName: '',
  area: '',
  startDate: '',
  startTime: '',
  endTime: '',
  endNextDay: false,
  allDay: false,
  weekly: false,
  weekdays: [],
  until: '',
  ongoing: false,
  excludedDates: [],
  description: '',
  price: '',
  organizer: '',
  contactEmail: '',
  eventUrl: '',
  calendarUrl: '',
  calendarPermission: false,
  siteRights: false,
  socialRights: false,
  attachedCount: 0,
});

export default function SubmitApp() {
  const search = useSearchParams();
  const initialMode = search.get('mode');
  const [kind, setKind] = useState<'event' | 'calendar'>(() => (initialMode === 'calendar' ? 'calendar' : 'event'));
  const [event, setEvent] = useState(emptyEvent);
  const [cal, setCal] = useState(emptyCalendar);
  const [schedule, setSchedule] = useState<'single' | 'weekly'>('single');
  const [attached, setAttached] = useState<Attached[]>([]);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [summaryErrors, setSummaryErrors] = useState<FieldError[]>([]);
  const [token, setToken] = useState('');
  const [turnstileKey, setTurnstileKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [honeypot, setHoneypot] = useState('');
  const [success, setSuccess] = useState(false);
  const [formError, setFormError] = useState('');
  const clientRequestId = useRef(crypto.randomUUID());
  const intakeRetry = useRef<IntakeRetryState>(emptyRetryState());
  const nextImgId = useRef(1);
  const sending = useRef(false);
  /** What the last failed try contained. A different entry is a new request, never a replay of the old one. */
  const lastTry = useRef<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const noticeRef = useRef<HTMLDivElement>(null);
  const [noticeTick, setNoticeTick] = useState(0);

  // The messages are above a long form and the button is below it: bring the message to the person after every press.
  useEffect(() => {
    if (!noticeTick) return;
    noticeRef.current?.scrollIntoView({ block: 'start' });
    noticeRef.current?.focus({ preventScroll: true });
  }, [noticeTick]);
  const showNotice = () => setNoticeTick((n) => n + 1);

  const weeklySeries = useMemo(() => {
    if (!event.weekly) return null;
    return computeWeeklySeries({
      startDate: event.startDate,
      weekdays: event.weekdays,
      until: event.ongoing ? null : event.until,
      ongoing: event.ongoing,
      excludedDates: event.excludedDates,
    });
  }, [event]);

  const scheduleSummary = useMemo(() => {
    if (!event.weekly || !weeklySeries?.ok) return '';
    return weeklySummaryLabel({
      startDate: event.startDate,
      weekdays: event.weekdays,
      until: event.until,
      ongoing: event.ongoing,
      excludedDates: event.excludedDates,
      series: weeklySeries,
    });
  }, [event, weeklySeries]);

  const setEv = useCallback((patch: Partial<EventFormState>) => setEvent((e) => ({ ...e, ...patch })), []);

  function applyErrors(errs: FieldError[]) {
    const map: Record<string, string> = {};
    for (const e of errs) map[e.field] ??= e.message;
    setFieldErrors(map);
    setSummaryErrors(errs);
  }

  function clearErrors() {
    setFieldErrors({});
    setSummaryErrors([]);
    setFormError('');
    setSuccess(false);
  }

  async function onFiles(files: File[]) {
    if (!files.length) return;
    clearErrors();
    setPreparing(true);
    const added: Attached[] = [];
    let problem = '';
    for (const file of files) {
      if (attached.length + added.length >= MAX_IMAGES) {
        problem ||= `You can attach ${MAX_IMAGES} photos. The others were not added.`;
        break;
      }
      const photo = await preparePhoto(file);
      if (!photo.ok) {
        problem ||= photo.message;
        continue;
      }
      if ([...attached, ...added].some((a) => a.file.name === photo.file.name && a.file.size === photo.file.size)) continue;
      added.push({ id: `img-${nextImgId.current++}`, file: photo.file, preview: URL.createObjectURL(photo.file) });
    }
    if (added.length) {
      setAttached((list) => [...list, ...added]);
      setEv({ siteRights: false, socialRights: false });
    }
    if (problem) setFieldErrors({ media: problem });
    setPreparing(false);
  }

  function removeImage(id: string) {
    setAttached((list) => {
      const rem = list.find((x) => x.id === id);
      if (rem) URL.revokeObjectURL(rem.preview);
      return list.filter((x) => x.id !== id);
    });
  }

  function newBotCheck() {
    setTurnstileKey((k) => k + 1);
    setToken('');
  }

  function newRequest() {
    clientRequestId.current = crypto.randomUUID();
    intakeRetry.current = emptyRetryState();
    lastTry.current = null;
  }

  function resetForm() {
    attached.forEach((a) => URL.revokeObjectURL(a.preview));
    setAttached([]);
    setEvent(emptyEvent());
    setCal(emptyCalendar());
    setSchedule('single');
    clearErrors();
    newBotCheck();
    newRequest();
  }

  function fail(message: string) {
    setFormError(message);
    showNotice();
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (sending.current || preparing) return;
    clearErrors();
    const evState = { ...event, weekly: schedule === 'weekly', attachedCount: attached.length };
    const errs = kind === 'event' ? validateEventForm(evState) : validateCalendarForm(cal);
    if (errs.length) {
      applyErrors(errs);
      showNotice();
      return;
    }
    if (!supabaseConfigured()) return fail(submitUserMessage('config'));
    if (!token) return fail('The bot check has not finished. Wait a few seconds, then press Submit again.');

    const media: IntakeMediaMeta[] = attached.map((a) => ({
      name: a.file.name,
      type: a.file.type,
      size: a.file.size,
    }));
    const build = () =>
      kind === 'event'
        ? buildEventBody(evState, clientRequestId.current, token, media, honeypot)
        : buildCalendarBody(cal, clientRequestId.current, token, honeypot);
    const content = JSON.stringify([{ ...build(), client_request_id: '', turnstile_token: '' }, attached.map((a) => a.id)]);
    if (lastTry.current !== null && lastTry.current !== content) newRequest();
    lastTry.current = content;

    sending.current = true;
    setBusy(true);
    const outcome = await runOrganizerIntakeFlow(
      { body: build(), files: attached.map((a) => a.file), retry: intakeRetry.current },
      {
        submit: organizerSubmit,
        upload: uploadSubmissionMedia,
        finalize: organizerFinalize,
      },
    );
    sending.current = false;
    setBusy(false);

    if (outcome.ok) {
      resetForm(); // an empty form cannot send the same entry twice
      setSuccess(true);
      showNotice();
      return;
    }
    intakeRetry.current = outcome.retry;
    if (outcome.code === 'expired') newRequest();
    newBotCheck();
    if (outcome.code === 'photo') {
      fail('A photo could not be used. Remove it or choose another one, then press Submit again. Everything you typed is still here.');
    } else if (outcome.code === 'upload') {
      fail('A photo could not be uploaded. Press Submit to try again, or remove the photo.');
    } else if (outcome.code === 'finalize') {
      fail('Could not finish the upload. Press Submit to try again, or remove the photo.');
    } else {
      fail(submitUserMessage(outcome.code));
    }
  }

  // The summary at the top is announced; each message is also tied to its field.
  const errFor = (field: string, id: string) => (
    <p id={`${id}-err`} className="field-error">
      {fieldErrors[field] ?? ''}
    </p>
  );
  const a11y = (field: string, id: string, hint?: string) => ({
    'aria-invalid': !!fieldErrors[field],
    'aria-describedby': hint ? `${hint} ${id}-err` : `${id}-err`,
  });

  return (
    <div className="submit-page">
      <div className="page-head">
        <p className="eyebrow">Submit</p>
        <div className="rule" aria-hidden="true" />
        <h1 className="hero">Add an event or calendar</h1>
        <p className="proof">Share a local event or a public calendar page for staff review.</p>
      </div>

      {summaryErrors.length > 0 && (
        <div className="error-summary" role="alert" tabIndex={-1} ref={noticeRef}>
          <h2 className="h2">Check these fields before continuing</h2>
          <ul>
            {summaryErrors.map((er) => (
              <li key={er.focusId + er.message}>
                <a
                  href={`#${er.focusId}`}
                  onClick={(ev) => {
                    ev.preventDefault();
                    document.getElementById(er.focusId)?.focus();
                  }}
                >
                  {er.message}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {success && (
        <div className="submit-notice" role="status" tabIndex={-1} ref={noticeRef}>
          <strong>Thanks — we received your submission.</strong>
          <p className="small" style={{ margin: '8px 0 0' }}>
            It is pending staff review. We will follow up by email if we need anything else.
          </p>
        </div>
      )}

      {formError && (
        <div className="error-summary" role="alert" tabIndex={-1} ref={noticeRef}>
          <p>{formError}</p>
        </div>
      )}

      <section className="form-card" aria-labelledby="submit-form-title">
        <h2 id="submit-form-title" className="sr-only">
          Submission form
        </h2>
        <form onSubmit={onSubmit} noValidate>
          <input
            className="hp"
            type="text"
            name="website"
            tabIndex={-1}
            autoComplete="off"
            value={honeypot}
            onChange={(e) => setHoneypot(e.target.value)}
            aria-hidden="true"
          />

          <p className="field-hint form-key">
            Fields marked <span className="req-mark" aria-hidden="true">*</span>
            <span className="sr-only">as required</span> must be filled in.
          </p>
          <fieldset className="form-section">
            <legend className="form-legend">Submission type</legend>
            <div className="seg-group" role="radiogroup" aria-label="Choose event or calendar">
              <label className="seg-option">
                <input
                  type="radio"
                  name="kind"
                  checked={kind === 'event'}
                  onChange={() => {
                    setKind('event');
                    clearErrors();
                  }}
                />
                <span className="seg-pill">Event</span>
              </label>
              <label className="seg-option">
                <input
                  type="radio"
                  name="kind"
                  checked={kind === 'calendar'}
                  onChange={() => {
                    setKind('calendar');
                    clearErrors();
                  }}
                />
                <span className="seg-pill">Calendar only</span>
              </label>
            </div>
            <p className="mode-hint">
              {kind === 'event'
                ? 'Submit a single event or a weekly recurring series.'
                : 'Suggest a public calendar page for staff to qualify.'}
            </p>
          </fieldset>

          {kind === 'event' && (
            <>
              <fieldset className="form-section">
                <legend className="form-legend">Event details</legend>
                <div className="field-block">
                  <label className="field-label" htmlFor="ev-title">
                    <span>
                      Event title<span className="req-mark" aria-hidden="true">*</span>
                    </span>
                  </label>
                  <input
                    id="ev-title"
                    className="field"
                    value={event.title}
                    onChange={(e) => setEv({ title: e.target.value })}
                    maxLength={80}
                    required
                    {...a11y('title', 'ev-title')}
                  />
                  {errFor('title', 'ev-title')}
                </div>
                <div className="field-grid-2">
                  <div className="field-block">
                    <label className="field-label" htmlFor="ev-venue">
                      <span>
                        Venue<span className="req-mark" aria-hidden="true">*</span>
                      </span>
                    </label>
                    <input
                      id="ev-venue"
                      className="field"
                      value={event.venueName}
                      onChange={(e) => setEv({ venueName: e.target.value })}
                      maxLength={80}
                      required
                      {...a11y('venueName', 'ev-venue')}
                    />
                    {errFor('venueName', 'ev-venue')}
                  </div>
                  <div className="field-block">
                    <label className="field-label" htmlFor="ev-area">
                      <span>
                        Town / area<span className="req-mark" aria-hidden="true">*</span>
                      </span>
                    </label>
                    <select
                      id="ev-area"
                      className="field"
                      value={event.area}
                      onChange={(e) => setEv({ area: e.target.value })}
                      required
                      {...a11y('area', 'ev-area')}
                    >
                      <option value="">Choose an area</option>
                      {AREA_DEFS.map((d) => (
                        <option key={d.slug} value={d.area}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                    {errFor('area', 'ev-area')}
                  </div>
                </div>
              </fieldset>

              <fieldset className="form-section">
                <legend className="form-legend">Date and time</legend>
                <div className="seg-group" role="radiogroup" aria-label="Single or weekly">
                  <label className="seg-option">
                    <input
                      type="radio"
                      checked={schedule === 'single'}
                      onChange={() => {
                        setSchedule('single');
                        setEv({ weekly: false, weekdays: [], ongoing: false });
                      }}
                    />
                    <span className="seg-pill">Single date</span>
                  </label>
                  <label className="seg-option">
                    <input
                      type="radio"
                      checked={schedule === 'weekly'}
                      onChange={() => {
                        setSchedule('weekly');
                        const d = defaultWeekdayFromStart(event.startDate);
                        setEv({ weekly: true, weekdays: d != null && event.weekdays.length === 0 ? [d] : event.weekdays });
                      }}
                    />
                    <span className="seg-pill">Weekly recurring</span>
                  </label>
                </div>
                <div className="field-grid-2">
                  <div className="field-block">
                    <label className="field-label" htmlFor="ev-start-date">
                      <span>
                        Start date<span className="req-mark" aria-hidden="true">*</span>
                      </span>
                    </label>
                    <input
                      id="ev-start-date"
                      type="date"
                      className="field tabular"
                      value={event.startDate}
                      onChange={(e) => setEv({ startDate: e.target.value })}
                      required
                      {...a11y('startDate', 'ev-start-date')}
                    />
                    {errFor('startDate', 'ev-start-date')}
                  </div>
                  <div className="field-block">
                    <span className="field-label">Timezone</span>
                    <p className="field-hint" style={{ margin: 0 }}>
                      Pacific Time (America/Los_Angeles)
                    </p>
                  </div>
                </div>
                <label className="inline-check">
                  <input
                    type="checkbox"
                    checked={event.allDay}
                    onChange={(e) => setEv({ allDay: e.target.checked, endNextDay: false })}
                  />
                  <span>All-day event</span>
                </label>
                {!event.allDay && (
                  <div className="field-grid-2">
                    <div className="field-block">
                      <label className="field-label" htmlFor="ev-start-time">
                        <span>
                          Start time<span className="req-mark" aria-hidden="true">*</span>
                        </span>
                      </label>
                      <input
                        id="ev-start-time"
                        type="time"
                        className="field tabular"
                        value={event.startTime}
                        onChange={(e) => setEv({ startTime: e.target.value })}
                        required
                        {...a11y('startTime', 'ev-start-time')}
                      />
                      {errFor('startTime', 'ev-start-time')}
                    </div>
                    <div className="field-block">
                      <label className="field-label" htmlFor="ev-end-time">
                        <span>End time</span>
                        <span className="opt-tag">Optional</span>
                      </label>
                      <input
                        id="ev-end-time"
                        type="time"
                        className="field tabular"
                        value={event.endTime}
                        onChange={(e) => setEv({ endTime: e.target.value })}
                        {...a11y('endTime', 'ev-end-time')}
                      />
                      {errFor('endTime', 'ev-end-time')}
                    </div>
                  </div>
                )}
                {!event.allDay && event.endTime && timesNeedNextDay(event.startTime, event.endTime) && (
                  <label className="inline-check">
                    <input
                      type="checkbox"
                      checked={event.endNextDay}
                      onChange={(e) => setEv({ endNextDay: e.target.checked })}
                    />
                    <span>Ends the next day</span>
                  </label>
                )}
                {schedule === 'weekly' && (
                  <div className="recur-panel">
                    <div className="field-block">
                      <span id="ev-weekdays-label" className="field-label">
                        Repeats on<span className="req-mark" aria-hidden="true">*</span>
                      </span>
                      <div className="weekday-list" role="group" aria-labelledby="ev-weekdays-label ev-weekdays-need" aria-describedby="ev-weekdays-err">
                        <span id="ev-weekdays-need" className="sr-only">
                          required, choose at least one
                        </span>
                        {WEEKDAYS.map((d) => (
                          <label key={d.v} className="day-pill">
                            <input
                              id={d.v === 1 ? 'weekday-mon' : undefined}
                              type="checkbox"
                              checked={event.weekdays.includes(d.v)}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? [...event.weekdays, d.v]
                                  : event.weekdays.filter((x) => x !== d.v);
                                setEv({ weekdays: next });
                              }}
                            />
                            <span>{d.label}</span>
                          </label>
                        ))}
                      </div>
                      {errFor('weekdays', 'ev-weekdays')}
                    </div>
                    <label className="inline-check">
                      <input
                        type="checkbox"
                        checked={event.ongoing}
                        onChange={(e) => setEv({ ongoing: e.target.checked })}
                      />
                      <span>Ongoing series (no end date)</span>
                    </label>
                    {!event.ongoing && (
                      <div className="field-block">
                        <label className="field-label" htmlFor="ev-until-date">
                          <span>
                            Repeats through<span className="req-mark" aria-hidden="true">*</span>
                          </span>
                        </label>
                        <input
                          id="ev-until-date"
                          type="date"
                          className="field tabular"
                          value={event.until}
                          onChange={(e) => setEv({ until: e.target.value })}
                          required
                          {...a11y('until', 'ev-until-date')}
                        />
                        {errFor('until', 'ev-until-date')}
                      </div>
                    )}
                    <ExcludeDates
                      excluded={event.excludedDates}
                      problem={(iso) => exclusionProblem(event, iso)}
                      onChange={(excludedDates) => setEv({ excludedDates })}
                    />
                    {errFor('excludedDates', 'ev-exclude-date')}
                    {scheduleSummary && <p className="schedule-summary">{scheduleSummary}</p>}
                  </div>
                )}
              </fieldset>

              <fieldset className="form-section">
                <legend className="form-legend">More information</legend>
                <div className="field-block">
                  <label className="field-label" htmlFor="ev-description">
                    <span>
                      Description<span className="req-mark" aria-hidden="true">*</span>
                    </span>
                    <span className="opt-tag tabular">{event.description.length}/2000</span>
                  </label>
                  <textarea
                    id="ev-description"
                    className="field"
                    rows={4}
                    maxLength={2000}
                    value={event.description}
                    onChange={(e) => setEv({ description: e.target.value })}
                    required
                    {...a11y('description', 'ev-description')}
                  />
                  {errFor('description', 'ev-description')}
                </div>
                <div className="field-block">
                  <label className="field-label" htmlFor="ev-price">
                    <span>Price</span>
                    <span className="opt-tag">Optional</span>
                  </label>
                  <input
                    id="ev-price"
                    className="field"
                    value={event.price}
                    onChange={(e) => setEv({ price: e.target.value })}
                    maxLength={80}
                  />
                </div>
              </fieldset>

              <fieldset className="form-section">
                <legend className="form-legend">Organizer and source</legend>
                <div className="field-grid-2">
                  <div className="field-block">
                    <label className="field-label" htmlFor="ev-organizer">
                      <span>
                        Organizer<span className="req-mark" aria-hidden="true">*</span>
                      </span>
                    </label>
                    <input
                      id="ev-organizer"
                      className="field"
                      value={event.organizer}
                      onChange={(e) => setEv({ organizer: e.target.value })}
                      maxLength={100}
                      required
                      {...a11y('organizer', 'ev-organizer')}
                    />
                    {errFor('organizer', 'ev-organizer')}
                  </div>
                  <div className="field-block">
                    <label className="field-label" htmlFor="ev-contact">
                      <span>
                        Contact email<span className="req-mark" aria-hidden="true">*</span>
                      </span>
                    </label>
                    <input
                      id="ev-contact"
                      type="email"
                      className="field"
                      value={event.contactEmail}
                      onChange={(e) => setEv({ contactEmail: e.target.value })}
                      autoComplete="email"
                      required
                      {...a11y('contactEmail', 'ev-contact', 'ev-contact-hint')}
                    />
                    <p id="ev-contact-hint" className="field-hint">For verification only; not shown publicly.</p>
                    {errFor('contactEmail', 'ev-contact')}
                  </div>
                </div>
                <div className="field-block">
                  <label className="field-label" htmlFor="ev-event-url">
                    <span>Event or ticket URL</span>
                    <span className="opt-tag">Optional</span>
                  </label>
                  <input
                    id="ev-event-url"
                    type="url"
                    className="field"
                    value={event.eventUrl}
                    onChange={(e) => setEv({ eventUrl: e.target.value })}
                    placeholder="https://"
                    {...a11y('eventUrl', 'ev-event-url')}
                  />
                  {errFor('eventUrl', 'ev-event-url')}
                </div>
                <div className="field-block">
                  <label className="field-label" htmlFor="ev-monitor-cal-url">
                    <span>
                      Calendar URL to monitor{event.calendarPermission && <span className="req-mark" aria-hidden="true">*</span>}
                    </span>
                    {!event.calendarPermission && <span className="opt-tag">Optional</span>}
                  </label>
                  <input
                    id="ev-monitor-cal-url"
                    type="url"
                    className="field"
                    value={event.calendarUrl}
                    onChange={(e) => setEv({ calendarUrl: e.target.value })}
                    placeholder="https://"
                    required={event.calendarPermission}
                    {...a11y('calendarUrl', 'ev-monitor-cal-url', 'ev-monitor-cal-hint')}
                  />
                  <p id="ev-monitor-cal-hint" className="field-hint">Separate from the event link; staff may check it for future dates.</p>
                  {errFor('calendarUrl', 'ev-monitor-cal-url')}
                </div>
                <label className="check-row" htmlFor="ev-monitor-permission">
                  <input
                    id="ev-monitor-permission"
                    type="checkbox"
                    checked={event.calendarPermission}
                    onChange={(e) => setEv({ calendarPermission: e.target.checked })}
                    required={event.calendarUrl.trim() !== ''}
                    {...a11y('calendarPermission', 'ev-monitor-permission')}
                  />
                  <span className="check-row-text">
                    <strong>
                      Permission to monitor calendar{event.calendarUrl.trim() !== '' && <span className="req-mark" aria-hidden="true">*</span>}
                    </strong>
                    <span>Allow TruckeeVibes to check the calendar URL above for recurring or future events.</span>
                  </span>
                </label>
                {errFor('calendarPermission', 'ev-monitor-permission')}
              </fieldset>

              <fieldset className="form-section">
                <legend className="form-legend">Photos</legend>
                <PhotoUpload attached={attached} preparing={preparing} onFiles={onFiles} onRemove={removeImage} fieldErrors={fieldErrors} event={event} setEv={setEv} />
              </fieldset>
            </>
          )}

          {kind === 'calendar' && (
            <fieldset className="form-section">
              <legend className="form-legend">Public calendar</legend>
              <div className="field-block">
                <label className="field-label" htmlFor="cal-url">
                  <span>
                    Calendar URL<span className="req-mark" aria-hidden="true">*</span>
                  </span>
                </label>
                <input
                  id="cal-url"
                  type="url"
                  className="field"
                  value={cal.calendarUrl}
                  onChange={(e) => setCal({ ...cal, calendarUrl: e.target.value })}
                  placeholder="https://"
                  required
                  {...a11y('calendarUrl', 'cal-url')}
                />
                {errFor('calendarUrl', 'cal-url')}
              </div>
              <div className="field-grid-2">
                <div className="field-block">
                  <label className="field-label" htmlFor="cal-organizer">
                    <span>
                      Organizer or venue<span className="req-mark" aria-hidden="true">*</span>
                    </span>
                  </label>
                  <input
                    id="cal-organizer"
                    className="field"
                    value={cal.organizer}
                    onChange={(e) => setCal({ ...cal, organizer: e.target.value })}
                    maxLength={100}
                    required
                    {...a11y('organizer', 'cal-organizer')}
                  />
                  {errFor('organizer', 'cal-organizer')}
                </div>
                <div className="field-block">
                  <label className="field-label" htmlFor="cal-town">
                    <span>
                      Town / area (optional)
                    </span>
                  </label>
                  <select
                    id="cal-town"
                    className="field"
                    value={cal.area}
                    onChange={(e) => setCal({ ...cal, area: e.target.value })}
                    {...a11y('area', 'cal-town')}
                  >
                    <option value="">Choose an area</option>
                    {AREA_DEFS.map((d) => (
                      <option key={d.slug} value={d.area}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                  {errFor('area', 'cal-town')}
                </div>
              </div>
              <div className="field-block">
                <label className="field-label" htmlFor="cal-contact">
                  <span>
                    Contact<span className="req-mark" aria-hidden="true">*</span>
                  </span>
                </label>
                <input
                  id="cal-contact"
                  type="email"
                  className="field"
                  value={cal.contactEmail}
                  onChange={(e) => setCal({ ...cal, contactEmail: e.target.value })}
                  required
                  {...a11y('contactEmail', 'cal-contact', 'cal-contact-hint')}
                />
                <p id="cal-contact-hint" className="field-hint">For verification only; not shown publicly.</p>
                {errFor('contactEmail', 'cal-contact')}
              </div>
              <label className="check-row" htmlFor="cal-permission">
                <input
                  id="cal-permission"
                  type="checkbox"
                  checked={cal.calendarPermission}
                  onChange={(e) => setCal({ ...cal, calendarPermission: e.target.checked })}
                  required
                  {...a11y('calendarPermission', 'cal-permission')}
                />
                <span className="check-row-text">
                  <strong>
                    Permission to check recurring source<span className="req-mark" aria-hidden="true">*</span>
                  </strong>
                  <span>Allow TruckeeVibes to check this public calendar regularly for upcoming events.</span>
                </span>
              </label>
              {errFor('calendarPermission', 'cal-permission')}
              <div className="field-block">
                <label className="field-label" htmlFor="cal-notes">
                  <span>Notes</span>
                  <span className="opt-tag">Optional</span>
                </label>
                <textarea
                  id="cal-notes"
                  className="field"
                  rows={2}
                  maxLength={500}
                  value={cal.notes}
                  onChange={(e) => setCal({ ...cal, notes: e.target.value })}
                  {...a11y('notes', 'cal-notes')}
                />
                {errFor('notes', 'cal-notes')}
              </div>
            </fieldset>
          )}

          <div className="form-actions">
            <div className="form-actions-row">
              <button type="submit" className="btn" disabled={busy || preparing}>
                {busy ? 'Sending…' : preparing ? 'Preparing photos…' : kind === 'event' ? 'Submit event' : 'Submit calendar'}
              </button>
              <button type="button" className="btn ghost" disabled={busy} onClick={resetForm}>
                Reset form
              </button>
            </div>
            <p className="small" style={{ margin: 0 }}>
              Submissions are reviewed by staff before anything is published.
            </p>
            <Turnstile
              action="submit"
              appearance="interaction-only"
              theme="auto"
              resetKey={turnstileKey}
              onToken={setToken}
              onExpire={() => setToken('')}
            />
          </div>
        </form>
      </section>
    </div>
  );
}

function ExcludeDates({
  excluded,
  problem,
  onChange,
}: {
  excluded: string[];
  problem(iso: string): string | null;
  onChange(excluded: string[]): void;
}) {
  const [input, setInput] = useState('');
  const [err, setErr] = useState('');
  function add() {
    setErr('');
    const why = excluded.includes(input)
      ? 'That date is already excluded.'
      : excluded.length >= MAX_EXCLUDED
        ? `You can exclude ${MAX_EXCLUDED} dates at most.`
        : problem(input);
    if (why) {
      setErr(why);
      return;
    }
    onChange([...excluded, input].sort());
    setInput('');
  }
  return (
    <div className="field-block">
      <label className="field-label" htmlFor="ev-exclude-date">
        <span>Excluded dates</span>
        <span className="opt-tag">Optional</span>
      </label>
      <p id="ev-exclude-hint" className="field-hint">Skip holidays or off weeks within the series.</p>
      <div className="exclude-add-row">
        <input
          id="ev-exclude-date"
          type="date"
          className="field tabular"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-describedby="ev-exclude-hint ev-exclude-add-err ev-exclude-date-err"
        />
        <button type="button" className="btn ghost" onClick={add}>
          Exclude date
        </button>
      </div>
      <p id="ev-exclude-add-err" className="field-error" role="alert">
        {err}
      </p>
      <ul className="chip-list" aria-label="Excluded dates">
        {excluded.map((iso) => (
          <li key={iso}>
            <button
              type="button"
              className="date-chip-btn"
              onClick={() => onChange(excluded.filter((d) => d !== iso))}
              aria-label={`Remove excluded date ${formatDateCompact(iso)}`}
            >
              <span>{formatDateCompact(iso)}</span>
              <span aria-hidden="true">
                ×
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PhotoUpload({
  attached,
  preparing,
  onFiles,
  onRemove,
  fieldErrors,
  event,
  setEv,
}: {
  attached: Attached[];
  preparing: boolean;
  onFiles(files: File[]): Promise<void>;
  onRemove(id: string): void;
  fieldErrors: Record<string, string>;
  event: EventFormState;
  setEv(patch: Partial<EventFormState>): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="upload-box">
      <label className="btn ghost upload-add">
        Add photos
        <input
          ref={input}
          className="sr-only"
          type="file"
          accept="image/jpeg,image/png,.jpg,.jpeg,.png"
          multiple
          disabled={preparing || attached.length >= MAX_IMAGES}
          aria-describedby="ev-photos-hint ev-photos-count ev-photos-err"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = ''; // the same photo can be picked again after it was removed
            void onFiles(files);
          }}
        />
      </label>
      <p id="ev-photos-hint" className="field-hint">
        Optional. Up to {MAX_IMAGES} JPEG or PNG photos. We make large photos smaller on your device and remove hidden data such as location
        before anything is sent.
      </p>
      <p id="ev-photos-count" className="field-hint tabular" role="status">
        {preparing ? 'Preparing photos…' : `${attached.length} of ${MAX_IMAGES} photos`}
      </p>
      <p id="ev-photos-err" className="field-error" role="alert">
        {fieldErrors.media ?? ''}
      </p>
      {attached.length > 0 && (
        <ul className="upload-preview-list">
          {attached.map((a) => (
            <li key={a.id} className="upload-preview">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="upload-thumb" src={a.preview} alt="" />
              <div>
                <div className="field-label">{a.file.name}</div>
                <p className="field-hint">{(a.file.size / 1024).toFixed(1)} KB</p>
              </div>
              <button
                type="button"
                className="btn ghost sm"
                aria-label={`Remove ${a.file.name}`}
                onClick={() => {
                  onRemove(a.id);
                  requestAnimationFrame(() => input.current?.focus()); // after the input is enabled again
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {attached.length > 0 && (
        <>
          <label className="check-row" htmlFor="ev-listing-permission">
            <input
              id="ev-listing-permission"
              type="checkbox"
              checked={event.siteRights}
              onChange={(e) => setEv({ siteRights: e.target.checked })}
              required
              aria-invalid={!!fieldErrors.siteRights}
              aria-describedby="ev-listing-permission-err"
            />
            <span className="check-row-text">
              <strong>
                Listing permission<span className="req-mark" aria-hidden="true">*</span>
              </strong>
              <span>I hold the rights to these photos and grant permission to use them on the event listing if approved.</span>
            </span>
          </label>
          <p id="ev-listing-permission-err" className="field-error">
            {fieldErrors.siteRights ?? ''}
          </p>
          <label className="check-row" htmlFor="ev-social-reuse">
            <input
              id="ev-social-reuse"
              type="checkbox"
              checked={event.socialRights}
              onChange={(e) => setEv({ socialRights: e.target.checked })}
            />
            <span className="check-row-text">
              <strong>Social reuse</strong>
              <span>Also allow TruckeeVibes to use approved photos on social media. Off unless you opt in.</span>
            </span>
          </label>
        </>
      )}
    </div>
  );
}