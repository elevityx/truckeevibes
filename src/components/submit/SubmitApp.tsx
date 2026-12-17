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
import {
  computeWeeklySeries,
  defaultWeekdayFromStart,
  formatDateCompact,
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
import { useCallback, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import './submit.css';

const MAX_IMAGES = 3;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png']);
const ALLOWED_EXT = /\.(jpe?g|png)$/i;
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
  const [cal, setCal] = useState<CalendarFormState>({
    calendarUrl: '',
    organizer: '',
    area: '',
    contactEmail: '',
    calendarPermission: false,
    notes: '',
  });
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
    for (const e of errs) map[e.field] = e.message;
    setFieldErrors(map);
    setSummaryErrors(errs);
  }

  function clearErrors() {
    setFieldErrors({});
    setSummaryErrors([]);
    setFormError('');
  }

  async function verifyFile(file: File): Promise<string | null> {
    if (!ALLOWED_MIMES.has(file.type) || !ALLOWED_EXT.test(file.name)) return 'Only JPEG (.jpg, .jpeg) and PNG (.png) images are allowed.';
    if (file.size < 1 || file.size > MAX_IMAGE_BYTES) return 'Each image must be 5 MB or smaller.';
    const buf = await file.slice(0, 8).arrayBuffer();
    const b = new Uint8Array(buf);
    const jpeg = b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    const png =
      b.length >= 8 &&
      b[0] === 0x89 &&
      b[1] === 0x50 &&
      b[2] === 0x4e &&
      b[3] === 0x47 &&
      b[4] === 0x0d &&
      b[5] === 0x0a &&
      b[6] === 0x1a &&
      b[7] === 0x0a;
    if (!jpeg && !png) return 'File contents do not match a valid JPEG or PNG image.';
    return null;
  }

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    clearErrors();
    const next = [...attached];
    for (const file of files) {
      if (next.length >= MAX_IMAGES) break;
      const err = await verifyFile(file);
      if (err) {
        setFieldErrors({ media: err });
        return;
      }
      if (next.some((a) => a.file.name === file.name && a.file.size === file.size)) continue;
      next.push({ id: `img-${nextImgId.current++}`, file, preview: URL.createObjectURL(file) });
    }
    setAttached(next);
    setEv({ siteRights: false, socialRights: false });
  }

  function removeImage(id: string) {
    setAttached((list) => {
      const rem = list.find((x) => x.id === id);
      if (rem) URL.revokeObjectURL(rem.preview);
      return list.filter((x) => x.id !== id);
    });
  }

  function resetForm() {
    attached.forEach((a) => URL.revokeObjectURL(a.preview));
    setAttached([]);
    setEvent(emptyEvent());
    setCal({ calendarUrl: '', organizer: '', area: '', contactEmail: '', calendarPermission: false, notes: '' });
    setSchedule('single');
    clearErrors();
    setSuccess(false);
    setTurnstileKey((k) => k + 1);
    setToken('');
    clientRequestId.current = crypto.randomUUID();
    intakeRetry.current = emptyRetryState();
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    clearErrors();
    if (!supabaseConfigured()) {
      setFormError(submitUserMessage('config'));
      return;
    }
    if (!token) {
      setFormError('Complete the bot check, then try again.');
      return;
    }

    const evState = { ...event, weekly: schedule === 'weekly', attachedCount: attached.length };
    const errs = kind === 'event' ? validateEventForm(evState) : validateCalendarForm(cal);
    if (errs.length) {
      applyErrors(errs);
      return;
    }

    setBusy(true);
    const media: IntakeMediaMeta[] = attached.map((a) => ({
      name: a.file.name,
      type: a.file.type,
      size: a.file.size,
    }));
    const body =
      kind === 'event'
        ? buildEventBody(evState, clientRequestId.current, token, media, honeypot)
        : buildCalendarBody(cal, clientRequestId.current, token, honeypot);

    const outcome = await runOrganizerIntakeFlow(
      { body, files: attached.map((a) => a.file), retry: intakeRetry.current },
      {
        submit: organizerSubmit,
        upload: uploadSubmissionMedia,
        finalize: organizerFinalize,
      },
    );
    intakeRetry.current = outcome.retry;

    if (!outcome.ok) {
      if (outcome.code === 'upload') {
        setFormError('A photo could not be uploaded. Try again.');
      } else if (outcome.code === 'finalize') {
        setFormError('Could not finish the upload. Try again.');
      } else {
        setFormError(submitUserMessage(outcome.code));
      }
      setTurnstileKey((k) => k + 1);
      setToken('');
      setBusy(false);
      return;
    }

    setSuccess(true);
    setBusy(false);
    setTurnstileKey((k) => k + 1);
    setToken('');
    clientRequestId.current = crypto.randomUUID();
    intakeRetry.current = emptyRetryState();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const errFor = (field: string, id: string) => (
    <p id={`${id}-err`} className="field-error" role="alert">
      {fieldErrors[field] ?? ''}
    </p>
  );

  return (
    <div className="submit-page">
      <div className="page-head">
        <p className="eyebrow">Submit</p>
        <div className="rule" aria-hidden="true" />
        <h1 className="hero">Add an event or calendar</h1>
        <p className="proof">Share a local event or a public calendar page for staff review.</p>
      </div>

      {summaryErrors.length > 0 && (
        <div className="error-summary" role="alert" tabIndex={-1}>
          <h2 className="h2">Check these fields before continuing</h2>
          <ul>
            {summaryErrors.map((er) => (
              <li key={er.field}>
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
        <div className="submit-notice" role="status" aria-live="polite">
          <strong>Thanks — we received your submission.</strong>
          <p className="small" style={{ margin: '8px 0 0' }}>
            It is pending staff review. We will follow up by email if we need anything else.
          </p>
        </div>
      )}

      {formError && (
        <div className="error-summary" role="alert">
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
                      Event title<span className="req-mark">*</span>
                    </span>
                  </label>
                  <input
                    id="ev-title"
                    className="field"
                    value={event.title}
                    onChange={(e) => setEv({ title: e.target.value })}
                    maxLength={80}
                    aria-invalid={!!fieldErrors.title}
                    aria-describedby="ev-title-err"
                  />
                  {errFor('title', 'ev-title')}
                </div>
                <div className="field-grid-2">
                  <div className="field-block">
                    <label className="field-label" htmlFor="ev-venue">
                      <span>
                        Venue<span className="req-mark">*</span>
                      </span>
                    </label>
                    <input
                      id="ev-venue"
                      className="field"
                      value={event.venueName}
                      onChange={(e) => setEv({ venueName: e.target.value })}
                      maxLength={80}
                      aria-invalid={!!fieldErrors.venueName}
                    />
                    {errFor('venueName', 'ev-venue')}
                  </div>
                  <div className="field-block">
                    <label className="field-label" htmlFor="ev-area">
                      <span>
                        Town / area<span className="req-mark">*</span>
                      </span>
                    </label>
                    <select
                      id="ev-area"
                      className="field"
                      value={event.area}
                      onChange={(e) => setEv({ area: e.target.value })}
                      aria-invalid={!!fieldErrors.area}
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
                        Start date<span className="req-mark">*</span>
                      </span>
                    </label>
                    <input
                      id="ev-start-date"
                      type="date"
                      className="field tabular"
                      value={event.startDate}
                      onChange={(e) => setEv({ startDate: e.target.value })}
                      aria-invalid={!!fieldErrors.startDate}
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
                          Start time<span className="req-mark">*</span>
                        </span>
                      </label>
                      <input
                        id="ev-start-time"
                        type="time"
                        className="field tabular"
                        value={event.startTime}
                        onChange={(e) => setEv({ startTime: e.target.value })}
                        aria-invalid={!!fieldErrors.startTime}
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
                        aria-invalid={!!fieldErrors.endTime}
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
                      <span className="field-label">
                        Repeats on<span className="req-mark">*</span>
                      </span>
                      <div className="weekday-list" role="group">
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
                            Repeats through<span className="req-mark">*</span>
                          </span>
                        </label>
                        <input
                          id="ev-until-date"
                          type="date"
                          className="field tabular"
                          value={event.until}
                          onChange={(e) => setEv({ until: e.target.value })}
                          aria-invalid={!!fieldErrors.until}
                        />
                        {errFor('until', 'ev-until-date')}
                      </div>
                    )}
                    <ExcludeDates excluded={event.excludedDates} onChange={(excludedDates) => setEv({ excludedDates })} />
                    {scheduleSummary && <p className="schedule-summary">{scheduleSummary}</p>}
                  </div>
                )}
              </fieldset>

              <fieldset className="form-section">
                <legend className="form-legend">More information</legend>
                <div className="field-block">
                  <label className="field-label" htmlFor="ev-description">
                    <span>
                      Description<span className="req-mark">*</span>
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
                    aria-invalid={!!fieldErrors.description}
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
                        Organizer<span className="req-mark">*</span>
                      </span>
                    </label>
                    <input
                      id="ev-organizer"
                      className="field"
                      value={event.organizer}
                      onChange={(e) => setEv({ organizer: e.target.value })}
                      maxLength={100}
                      aria-invalid={!!fieldErrors.organizer}
                    />
                    {errFor('organizer', 'ev-organizer')}
                  </div>
                  <div className="field-block">
                    <label className="field-label" htmlFor="ev-contact">
                      <span>
                        Contact email<span className="req-mark">*</span>
                      </span>
                    </label>
                    <input
                      id="ev-contact"
                      type="email"
                      className="field"
                      value={event.contactEmail}
                      onChange={(e) => setEv({ contactEmail: e.target.value })}
                      autoComplete="email"
                      aria-invalid={!!fieldErrors.contactEmail}
                    />
                    <p className="field-hint">For verification only; not shown publicly.</p>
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
                  />
                  {errFor('eventUrl', 'ev-event-url')}
                </div>
                <div className="field-block">
                  <label className="field-label" htmlFor="ev-monitor-cal-url">
                    <span>Calendar URL to monitor</span>
                    <span className="opt-tag">Optional</span>
                  </label>
                  <input
                    id="ev-monitor-cal-url"
                    type="url"
                    className="field"
                    value={event.calendarUrl}
                    onChange={(e) => setEv({ calendarUrl: e.target.value })}
                    placeholder="https://"
                  />
                  <p className="field-hint">Separate from the event link; staff may check it for future dates.</p>
                  {errFor('calendarUrl', 'ev-monitor-cal-url')}
                </div>
                <label className="check-row" htmlFor="ev-monitor-permission">
                  <input
                    id="ev-monitor-permission"
                    type="checkbox"
                    checked={event.calendarPermission}
                    onChange={(e) => setEv({ calendarPermission: e.target.checked })}
                  />
                  <span className="check-row-text">
                    <strong>Permission to monitor calendar</strong>
                    <span>Allow TruckeeVibes to check the calendar URL above for recurring or future events.</span>
                  </span>
                </label>
              </fieldset>

              <fieldset className="form-section">
                <legend className="form-legend">Photos</legend>
                <PhotoUpload attached={attached} onFiles={onFiles} onRemove={removeImage} fieldErrors={fieldErrors} event={event} setEv={setEv} />
              </fieldset>
            </>
          )}

          {kind === 'calendar' && (
            <fieldset className="form-section">
              <legend className="form-legend">Public calendar</legend>
              <div className="field-block">
                <label className="field-label" htmlFor="cal-url">
                  <span>
                    Calendar URL<span className="req-mark">*</span>
                  </span>
                </label>
                <input
                  id="cal-url"
                  type="url"
                  className="field"
                  value={cal.calendarUrl}
                  onChange={(e) => setCal({ ...cal, calendarUrl: e.target.value })}
                  placeholder="https://"
                  aria-invalid={!!fieldErrors.calendarUrl}
                />
                {errFor('calendarUrl', 'cal-url')}
              </div>
              <div className="field-grid-2">
                <div className="field-block">
                  <label className="field-label" htmlFor="cal-organizer">
                    <span>
                      Organizer or venue<span className="req-mark">*</span>
                    </span>
                  </label>
                  <input
                    id="cal-organizer"
                    className="field"
                    value={cal.organizer}
                    onChange={(e) => setCal({ ...cal, organizer: e.target.value })}
                    aria-invalid={!!fieldErrors.organizer}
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
                    aria-invalid={!!fieldErrors.area}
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
                    Contact<span className="req-mark">*</span>
                  </span>
                </label>
                <input
                  id="cal-contact"
                  type="email"
                  className="field"
                  value={cal.contactEmail}
                  onChange={(e) => setCal({ ...cal, contactEmail: e.target.value })}
                  aria-invalid={!!fieldErrors.contactEmail}
                />
                <p className="field-hint">For verification only; not shown publicly.</p>
                {errFor('contactEmail', 'cal-contact')}
              </div>
              <label className="check-row" htmlFor="cal-permission">
                <input
                  id="cal-permission"
                  type="checkbox"
                  checked={cal.calendarPermission}
                  onChange={(e) => setCal({ ...cal, calendarPermission: e.target.checked })}
                  aria-invalid={!!fieldErrors.calendarPermission}
                />
                <span className="check-row-text">
                  <strong>
                    Permission to check recurring source<span className="req-mark">*</span>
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
                />
              </div>
            </fieldset>
          )}

          <div className="form-actions">
            <div className="form-actions-row">
              <button type="submit" className="btn" disabled={busy}>
                {busy ? 'Sending…' : kind === 'event' ? 'Submit event' : 'Submit calendar'}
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
  onChange,
}: {
  excluded: string[];
  onChange(excluded: string[]): void;
}) {
  const [input, setInput] = useState('');
  const [err, setErr] = useState('');
  function add() {
    setErr('');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) {
      setErr('Pick a valid date to exclude.');
      return;
    }
    if (excluded.includes(input)) {
      setErr('That date is already excluded.');
      return;
    }
    onChange([...excluded, input].sort());
    setInput('');
  }
  return (
    <div className="field-block">
      <span className="field-label">Excluded dates</span>
      <p className="field-hint">Skip holidays or off weeks within the series.</p>
      <div className="exclude-add-row">
        <input type="date" className="field tabular" value={input} onChange={(e) => setInput(e.target.value)} />
        <button type="button" className="btn ghost" onClick={add}>
          Exclude date
        </button>
      </div>
      <p className="field-error" role="alert">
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
  onFiles,
  onRemove,
  fieldErrors,
  event,
  setEv,
}: {
  attached: Attached[];
  onFiles(files: FileList | null): void;
  onRemove(id: string): void;
  fieldErrors: Record<string, string>;
  event: EventFormState;
  setEv(patch: Partial<EventFormState>): void;
}) {
  return (
    <div className="upload-box">
      <label className="btn ghost" style={{ width: 'fit-content' }}>
        Add photos
        <input
          className="sr-only"
          type="file"
          accept="image/jpeg,image/png,.jpg,.jpeg,.png"
          multiple
          disabled={attached.length >= MAX_IMAGES}
          onChange={(e) => void onFiles(e.target.files)}
        />
      </label>
      <p className="field-hint">
        Optional. Up to {MAX_IMAGES} images. JPEG or PNG, each up to 5&nbsp;MB.
      </p>
      <p className="field-hint tabular">{attached.length} of {MAX_IMAGES} photos</p>
      <p className="field-error" role="alert">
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
              <button type="button" className="btn ghost sm" onClick={() => onRemove(a.id)}>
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
              aria-invalid={!!fieldErrors.siteRights}
            />
            <span className="check-row-text">
              <strong>
                Listing permission<span className="req-mark">*</span>
              </strong>
              <span>I hold the rights to these photos and grant permission to use them on the event listing if approved.</span>
            </span>
          </label>
          <p className="field-error" role="alert">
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