'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  adminRetrySubmissionNotify,
  adminSubmissionDecide,
  adminSubmissionDetail,
  adminSubmissionMediaUrls,
  adminSubmissionsList,
  FLAGGED_REASON,
  openSubmissionCount,
  SUBMISSION_APPROVE_CATEGORIES,
  type DecideAction,
  type SubmissionDetail,
  type SubmissionRow,
} from '@/lib/data/adminSubmissions';
import { toDataError, userMessage } from '@/lib/data';
import { AREA_LABELS } from '@/lib/filters/state';
import { REGION_TZ } from '@/lib/filters/predicates';
import { localDate } from '@/lib/time/pacific';
import { LISTS, LIST_CATEGORY } from '@/lib/lists';
import { createRequestGate, gated } from './requestGate';

const gate = createRequestGate();

function statusLabel(s: string): string {
  return s.replace(/_/g, ' ');
}

function formatWhen(iso: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return iso;
  }
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Friday, January 8, 2027" for a plain calendar date. */
function dayLabel(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { timeZone: 'UTC', dateStyle: 'full' });
}

/** The organizer's times in Pacific, exactly as they will be published. */
function timeLabel(startsAt: unknown, endsAt: unknown): string {
  if (typeof startsAt !== 'string') return '';
  const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: REGION_TZ, timeStyle: 'short' });
  if (typeof endsAt !== 'string') return `${clock(startsAt)} Pacific, no end time given`;
  const nextDay = localDate(Date.parse(startsAt), REGION_TZ) !== localDate(Date.parse(endsAt), REGION_TZ);
  return `${clock(startsAt)} to ${clock(endsAt)}${nextDay ? ' (ends next day)' : ''} Pacific`;
}

function categoryLabel(slug: string): string {
  const list = LISTS.find((l) => LIST_CATEGORY[l.slug] === slug || (slug === 'community' && l.slug === 'all'));
  if (list && list.slug !== 'all') return list.label;
  return slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function hasCalendarLead(detail: SubmissionDetail): boolean {
  const p = detail.payload;
  return p.calendar_permission === true && typeof p.calendar_url === 'string' && p.calendar_url.length > 0;
}

function PayloadBlock({ detail }: { detail: SubmissionDetail }) {
  const p = detail.payload;
  const area = typeof p.area === 'string' ? AREA_LABELS[p.area] ?? p.area : '';
  const publicRows: [string, string][] = [];
  const staffRows: [string, string][] = [];
  if (typeof p.title === 'string' && p.title) publicRows.push(['Title', p.title]);
  if (typeof p.venue_name === 'string' && p.venue_name) publicRows.push(['Venue', p.venue_name]);
  if (area) publicRows.push(['Area', area]);
  if (typeof p.description === 'string' && p.description) publicRows.push(['Description', p.description]);
  if (typeof p.start_date === 'string') publicRows.push([p.weekly === true ? 'First day' : 'Date', dayLabel(p.start_date)]);
  if (p.all_day === true) publicRows.push(['Time', 'All day']);
  else if (timeLabel(p.starts_at, p.ends_at)) publicRows.push(['Time', timeLabel(p.starts_at, p.ends_at)]);
  if (p.weekly === true) {
    publicRows.push(['Recurrence', `Weekly${typeof p.until === 'string' ? ` through ${dayLabel(p.until)}` : ', ongoing'}`]);
    if (Array.isArray(p.weekdays)) publicRows.push(['Weekdays', (p.weekdays as number[]).map((d) => WEEKDAY_NAMES[d] ?? d).join(', ')]);
    if (Array.isArray(p.excluded_dates) && (p.excluded_dates as string[]).length) {
      publicRows.push(['Skipped dates', (p.excluded_dates as string[]).map(dayLabel).join('; ')]);
    }
  }
  if (typeof p.price === 'string' && p.price) publicRows.push(['Price', p.price]);
  if (typeof p.event_url === 'string' && p.event_url) publicRows.push(['Event URL', p.event_url]);
  if (typeof p.calendar_url === 'string' && p.calendar_url) publicRows.push(['Calendar URL', p.calendar_url]);
  if (p.calendar_permission === true) publicRows.push(['Calendar permission', 'Granted']);
  if (typeof p.organizer === 'string' && p.organizer) staffRows.push(['Organization', p.organizer]);
  if (typeof p.contact_email === 'string' && p.contact_email) staffRows.push(['Contact email', p.contact_email]);
  if (p.site_rights === true) staffRows.push(['Site image rights', 'Granted']);
  if (p.social_rights === true) staffRows.push(['Social image rights', 'Granted']);

  const renderRows = (rows: [string, string][]) => (
    <dl className="src-meta" style={{ display: 'grid', gap: 6 }}>
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt style={{ fontWeight: 700 }}>{k}</dt>
          <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{v}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <>
      {renderRows(publicRows)}
      {staffRows.length > 0 && (
        <section style={{ marginTop: 12 }} aria-label="Staff-only contact and rights">
          <p className="src-meta" style={{ fontWeight: 700, margin: '0 0 6px' }}>Staff only</p>
          {renderRows(staffRows)}
        </section>
      )}
    </>
  );
}

export default function SubmissionsTab({
  onForbidden,
  active,
  onOpenCount,
}: {
  onForbidden(): void;
  active: boolean;
  onOpenCount(n: number): void;
}) {
  const [rows, setRows] = useState<SubmissionRow[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const openIdRef = useRef<string | null>(null);
  const [detail, setDetail] = useState<SubmissionDetail | null>(null);
  const [previews, setPreviews] = useState<{ name: string; url: string; slot: number }[]>([]);
  const [selectedSlots, setSelectedSlots] = useState<Set<number>>(() => new Set());
  const [summary, setSummary] = useState('');
  const [note, setNote] = useState('');
  const [sourceSlug, setSourceSlug] = useState('');
  const [categories, setCategories] = useState<string[]>(['community']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadList = useCallback(async () => {
    try {
      await gated(gate, () => adminSubmissionsList(), (list) => {
        setRows(list);
        onOpenCount(openSubmissionCount(list));
      });
    } catch (e) {
      const err = toDataError(e);
      if (err.code === 'forbidden') onForbidden();
      else setError(userMessage(err));
    }
  }, [onForbidden, onOpenCount]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await adminSubmissionsList();
        if (cancelled) return;
        setRows(list);
        onOpenCount(openSubmissionCount(list));
      } catch (e) {
        if (cancelled) return;
        const err = toDataError(e);
        if (err.code === 'forbidden') onForbidden();
        else setError(userMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, onForbidden, onOpenCount]);

  function resetDetailPanel() {
    openIdRef.current = null;
    setOpenId(null);
    setDetail(null);
    setPreviews([]);
    setSelectedSlots(new Set());
    setSummary('');
    setNote('');
    setSourceSlug('');
    setCategories(['community']);
  }

  async function openRow(id: string) {
    if (openIdRef.current === id) {
      resetDetailPanel();
      return;
    }
    const t = gate.begin();
    openIdRef.current = id;
    setOpenId(id);
    setDetail(null);
    setPreviews([]);
    setSelectedSlots(new Set());
    setSummary('');
    setNote('');
    setSourceSlug('');
    setCategories(['community']);
    setError('');
    try {
      const d = await adminSubmissionDetail(id);
      if (!gate.isCurrent(t) || openIdRef.current !== id) return;
      if (!d) {
        setError('That submission could not be loaded.');
        return;
      }
      setDetail(d);
      if (d.media.length) {
        const urls = await adminSubmissionMediaUrls(id);
        if (!gate.isCurrent(t) || openIdRef.current !== id) return;
        const byPath = new Map(urls.map((u) => [u.path, u.url]));
        setPreviews(
          d.media.map((m, i) => ({
            name: m.name,
            url: byPath.get(m.path) ?? '',
            slot: m.slot ?? i + 1,
          })).filter((p) => p.url),
        );
      }
    } catch (e) {
      if (!gate.isCurrent(t) || openIdRef.current !== id) return;
      const err = toDataError(e);
      if (err.code === 'forbidden') onForbidden();
      else setError(userMessage(err));
    }
  }

  function toggleSlot(slot: number) {
    setSelectedSlots((prev) => {
      const next = new Set(prev);
      if (next.has(slot)) next.delete(slot);
      else next.add(slot);
      return next;
    });
  }

  async function decide(action: DecideAction) {
    if (!openId) return;
    setBusy(true);
    setError('');
    gate.invalidate();
    try {
      const opts =
        action === 'approve'
          ? {
              summary,
              categories,
              approveSlots: [...selectedSlots],
            }
          : action === 'decline'
            ? { note }
            : action === 'map_calendar_existing'
              ? { sourceSlug: sourceSlug.trim() }
              : undefined;
      await adminSubmissionDecide(openId, action, opts);
      resetDetailPanel();
      await loadList();
    } catch (e) {
      const err = toDataError(e);
      if (err.code === 'forbidden') onForbidden();
      else setError(userMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function retryNotify() {
    if (!openId) return;
    setBusy(true);
    try {
      const retryBox: { r?: 'ok' | 'not_failed' | 'not_found' } = {};
      await gated(gate, () => adminRetrySubmissionNotify(openId), (r) => {
        retryBox.r = r;
      });
      const retryResult = retryBox.r ?? 'not_found';
      if (retryResult !== 'ok') setError(retryResult === 'not_failed' ? 'Notification is not in a failed state.' : 'Not found.');
      else await openRow(openId);
      await loadList();
    } catch (e) {
      const err = toDataError(e);
      if (err.code === 'forbidden') onForbidden();
      else setError(userMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function toggleCategory(slug: string) {
    setCategories((prev) => {
      if (prev.includes(slug)) {
        const next = prev.filter((s) => s !== slug);
        return next.length ? next : prev;
      }
      return [...prev, slug];
    });
  }

  return (
    <div className="panel">
      <h1 className="adm-title">Submissions</h1>
      {error && <p className="adm-alert" role="alert">{error}</p>}
      <ul className="qlist" aria-label="Organizer submissions">
        {rows.map((row) => {
          const expanded = openId === row.id;
          const pending = row.status === 'pending';
          const uploading = row.status === 'uploading';
          const flagged = !!detail && (detail.warnings.optOutMatch || detail.warnings.suppressionMatch);
          const calendarOpen =
            detail &&
            detail.id === row.id &&
            hasCalendarLead(detail) &&
            detail.calendarDisposition === 'none' &&
            pending;
          return (
            <li key={row.id} className="qcard">
              <button type="button" className="qhead" aria-expanded={expanded} onClick={() => void openRow(row.id)}>
                <span className="pill">{row.kind === 'calendar' ? 'Calendar' : 'Event'}</span>
                <span className="qt">
                  <strong>{row.title || row.organizer}</strong>
                  <span className="src-meta">
                    {row.organizer} · {formatWhen(row.createdAt)} · {statusLabel(row.status)}
                    {row.notifyStatus ? ` · notify ${row.notifyStatus}` : ''}
                    {row.calendarDisposition !== 'none' ? ` · calendar ${row.calendarDisposition.replace(/_/g, ' ')}` : ''}
                  </span>
                </span>
              </button>
              {expanded && detail && detail.id === row.id && (
                <div className="qbody">
                  {(detail.warnings.optOutMatch || detail.warnings.suppressionMatch) && (
                    <p className="adm-alert" role="status">
                      {detail.warnings.optOutMatch ? 'Opt-out host flagged. ' : ''}
                      {detail.warnings.suppressionMatch ? 'Suppression list match flagged. ' : ''}
                      {detail.kind === 'event' && pending ? FLAGGED_REASON : ''}
                    </p>
                  )}
                  {detail.contactErased && <p className="src-meta">Contact details were deleted at this person’s request.</p>}
                  <PayloadBlock detail={detail} />
                  {previews.length > 0 && (
                    <fieldset className="sub-previews" style={{ marginTop: 12, border: 0, padding: 0 }}>
                      <legend className="field-label">Publish images (staff picks; none selected by default)</legend>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                        {previews.map((p) => (
                          <label key={p.slot} style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                            <span className="src-meta" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <input
                                type="checkbox"
                                checked={selectedSlots.has(p.slot)}
                                disabled={busy || !pending}
                                onChange={() => toggleSlot(p.slot)}
                              />
                              Slot {p.slot}
                            </span>
                            <a href={p.url} target="_blank" rel="noopener noreferrer">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={p.url} alt={p.name} style={{ maxWidth: 160, maxHeight: 120, objectFit: 'cover' }} />
                            </a>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )}
                  {uploading && <p className="src-meta" style={{ marginTop: 8 }}>Still uploading — actions unlock when status is pending.</p>}
                  {row.notifyStatus === 'failed' && (
                    <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void retryNotify()}>
                      Retry notification
                    </button>
                  )}
                  {detail.kind === 'event' && pending && (
                    <>
                      <div className="field-block" style={{ marginTop: 12 }}>
                        <span className="field-label">Categories</span>
                        <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                          {SUBMISSION_APPROVE_CATEGORIES.map((slug) => (
                            <label key={slug} className="src-meta" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                              <input
                                type="checkbox"
                                checked={categories.some((category) => category === slug)}
                                disabled={busy}
                                onChange={() => toggleCategory(slug)}
                              />
                              {categoryLabel(slug)}
                            </label>
                          ))}
                        </div>
                      </div>
                      <label className="field-block" style={{ marginTop: 12 }}>
                        <span className="field-label">Published summary (10–600 characters)</span>
                        <textarea
                          className="field"
                          rows={4}
                          value={summary}
                          onChange={(e) => setSummary(e.target.value)}
                          maxLength={600}
                        />
                      </label>
                      <div className="row" style={{ marginTop: 8, flexWrap: 'wrap', gap: 8 }}>
                        <button type="button" className="btn primary" disabled={busy || flagged} onClick={() => void decide('approve')}>
                          Approve & publish
                        </button>
                        <button type="button" className="btn ghost" disabled={busy} onClick={() => void decide('decline')}>
                          Decline submission
                        </button>
                      </div>
                    </>
                  )}
                  {calendarOpen && (
                    <div style={{ marginTop: 12 }} aria-label="Calendar lead actions">
                      <p className="field-label">Calendar lead</p>
                      <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                        <button type="button" className="btn ghost" disabled={busy} onClick={() => void decide('queue_calendar')}>
                          Queue for terms review
                        </button>
                        <button type="button" className="btn ghost" disabled={busy} onClick={() => void decide('decline_calendar')}>
                          Decline calendar only
                        </button>
                      </div>
                      <label className="field-block" style={{ marginTop: 8 }}>
                        <span className="field-label">Map to existing source (enabled slug)</span>
                        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                          <input
                            className="field"
                            value={sourceSlug}
                            onChange={(e) => setSourceSlug(e.target.value)}
                            placeholder="source-slug"
                            disabled={busy}
                          />
                          <button
                            type="button"
                            className="btn ghost"
                            disabled={busy || !sourceSlug.trim()}
                            onClick={() => void decide('map_calendar_existing')}
                          >
                            Map calendar
                          </button>
                        </div>
                      </label>
                      {detail.kind === 'event' && (
                        <p className="src-meta" style={{ marginTop: 6 }}>Calendar actions do not approve or decline the event.</p>
                      )}
                    </div>
                  )}
                  {detail.kind === 'calendar' && pending && (
                    <div className="row" style={{ marginTop: 8, flexWrap: 'wrap', gap: 8 }}>
                      {!calendarOpen && (
                        <button type="button" className="btn" disabled={busy} onClick={() => void decide('queue_calendar')}>
                          Queue for source review
                        </button>
                      )}
                      <button type="button" className="btn ghost" disabled={busy} onClick={() => void decide('decline')}>
                        Decline submission
                      </button>
                    </div>
                  )}
                  {detail.series && (
                    <div style={{ marginTop: 8 }}>
                      <p className="src-meta">
                        {detail.series.stopped ? 'Series stopped: no new dates are added. ' : ''}
                        {detail.series.upcoming} upcoming {detail.series.upcoming === 1 ? 'date is' : 'dates are'} published.
                      </p>
                      <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                        {!detail.series.stopped && (
                          <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void decide('stop_series')}>
                            Stop series, keep published dates
                          </button>
                        )}
                        {detail.series.upcoming > 0 && (
                          <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void decide('stop_series_remove')}>
                            Stop series and remove upcoming dates
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {(detail.kind === 'event' || detail.kind === 'calendar') && pending && (
                    <label className="field-block" style={{ marginTop: 8 }}>
                      <span className="field-label">Decline note (optional)</span>
                      <input className="field" value={note} onChange={(e) => setNote(e.target.value)} disabled={busy} />
                    </label>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length === 0 && active && <p className="src-meta">No submissions yet.</p>}
    </div>
  );
}