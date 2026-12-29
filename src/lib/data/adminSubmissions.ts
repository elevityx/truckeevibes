import { publicEnv } from '@/config/public-env';
import { getSupabase } from '@/lib/supabase/client';
import { toDataError } from './errors';
import { DataError, UserFacingDataError } from './types';
import { CATEGORY_SLUGS } from '@/lib/categories';

export type SubmissionKind = 'event' | 'calendar';
export type SubmissionStatus = 'uploading' | 'pending' | 'approved' | 'declined' | 'mapped' | 'abandoned';
export type NotifyStatus = 'queued' | 'attempting' | 'sent' | 'failed' | 'ambiguous' | null;
export type CalendarDisposition = 'none' | 'mapped_existing' | 'queued_terms_review' | 'declined';

export interface SubmissionRow {
  id: string;
  kind: SubmissionKind;
  status: SubmissionStatus;
  title: string;
  organizer: string;
  createdAt: string;
  notifyStatus: NotifyStatus;
  calendarDisposition: CalendarDisposition;
}

export interface SubmissionMediaRow {
  id?: string;
  path: string;
  name: string;
  type: string;
  size: number;
  slot?: number;
  status?: string;
}

export interface SubmissionDetail {
  id: string;
  kind: SubmissionKind;
  status: SubmissionStatus;
  payload: Record<string, unknown>;
  media: SubmissionMediaRow[];
  notifyStatus: NotifyStatus;
  calendarDisposition: CalendarDisposition;
  warnings: { optOutMatch: boolean; suppressionMatch: boolean };
  /** The published weekly series, once approved. */
  series: { stopped: boolean; upcoming: number } | null;
  contactErased: boolean;
}

export type DecideAction =
  | 'approve'
  | 'decline'
  | 'queue_calendar'
  | 'map_calendar_existing'
  | 'decline_calendar'
  | 'stop_series'
  | 'stop_series_remove';

/** Category slugs accepted by `svc_submission_approve` (invalid slugs are dropped in SQL). */
export const SUBMISSION_APPROVE_CATEGORIES = CATEGORY_SLUGS;

/** Why a flagged entry can never be approved (svc_submission_approve answers `flags_pending`). */
export const FLAGGED_REASON =
  'This entry cannot be published. One of its links belongs to a site that asked to be left out of TruckeeVibes, or that is on our block list. Decline it, or ask the organizer to send it again without that link.';

function submissionDecideMessage(status: number, error: string): DataError {
  switch (error) {
    case 'bad_summary':
      return new UserFacingDataError('invalid_input', 'The published summary needs 10 to 600 characters, without < or > and without blocked words.');
    case 'bad_media':
      return new UserFacingDataError('invalid_input', 'A selected image could not be verified or uploaded. Try other files or approve without images.');
    case 'bad_source':
      return new UserFacingDataError('invalid_input', 'Pick an enabled source slug that is not on the opt-out list.');
    case 'no_calendar':
      return new UserFacingDataError('invalid_input', 'This submission has no calendar URL with permission granted.');
    case 'flags_pending':
      return new UserFacingDataError('invalid_input', FLAGGED_REASON);
    case 'not_found':
      return new DataError('not_found');
    case 'not_pending':
      return new DataError('not_pending');
    case 'forbidden':
      return new DataError('forbidden');
    default:
      return status === 409 && !error ? new DataError('not_pending') : new DataError('unknown');
  }
}

type Raw = Record<string, unknown>;

function fnUrl(name: string): string {
  return `${publicEnv.supabaseUrl.replace(/\/$/, '')}/functions/v1/${name}`;
}

async function staffFetch(name: string, body: unknown): Promise<Response> {
  const { data } = await getSupabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new DataError('not_signed_in');
  return fetch(fnUrl(name), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      apikey: publicEnv.supabaseKey,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  try {
    const { data, error } = await getSupabase().rpc(fn, args);
    if (error) throw error;
    return data as T;
  } catch (e) {
    throw toDataError(e);
  }
}

function mapRow(o: Raw): SubmissionRow {
  return {
    id: String(o.id),
    kind: o.kind === 'calendar' ? 'calendar' : 'event',
    status: String(o.status) as SubmissionStatus,
    title: String(o.title ?? ''),
    organizer: String(o.organizer ?? ''),
    createdAt: String(o.created_at ?? ''),
    notifyStatus: (o.notify_status ?? null) as NotifyStatus,
    calendarDisposition: String(o.calendar_disposition ?? 'none') as CalendarDisposition,
  };
}

export async function adminSubmissionsList(): Promise<SubmissionRow[]> {
  const data = await rpc<unknown>('admin_submissions_list', {});
  if (!Array.isArray(data)) return [];
  return data.map((row) => mapRow(row as Raw));
}

export async function adminSubmissionDetail(id: string): Promise<SubmissionDetail | null> {
  const data = await rpc<Raw | null>('admin_submission_detail', { p_id: id });
  return !data || data.ok === false ? null : mapDetail(data);
}

export function mapDetail(data: Raw): SubmissionDetail {
  const warnings = (data.warnings ?? {}) as Raw;
  const series = data.series && typeof data.series === 'object' ? (data.series as Raw) : null;
  const media = Array.isArray(data.media) ? (data.media as Raw[]).map((m) => ({
    id: m.id != null ? String(m.id) : undefined,
    path: String(m.path ?? ''),
    name: String(m.name ?? ''),
    type: String(m.type ?? ''),
    size: Number(m.size ?? 0),
    slot: m.slot != null ? Number(m.slot) : undefined,
    status: m.status != null ? String(m.status) : undefined,
  })) : [];
  return {
    id: String(data.id),
    kind: data.kind === 'calendar' ? 'calendar' : 'event',
    status: String(data.status) as SubmissionStatus,
    payload: data.payload && typeof data.payload === 'object' && !Array.isArray(data.payload)
      ? (data.payload as Record<string, unknown>)
      : {},
    media,
    notifyStatus: (data.notify_status ?? null) as NotifyStatus,
    calendarDisposition: String(data.calendar_disposition ?? 'none') as CalendarDisposition,
    warnings: {
      optOutMatch: Boolean(warnings.opt_out_match),
      suppressionMatch: Boolean(warnings.suppression_match),
    },
    series: series ? { stopped: series.stopped === true, upcoming: Number(series.upcoming ?? 0) } : null,
    contactErased: data.contact_erased === true,
  };
}

export async function adminRetrySubmissionNotify(id: string): Promise<'ok' | 'not_failed' | 'not_found'> {
  const data = await rpc<Raw>('admin_retry_submission_notify', { p_id: id });
  if (data?.ok === true) return 'ok';
  const code = String(data?.code ?? '');
  if (code === 'not_failed') return 'not_failed';
  if (code === 'not_found') return 'not_found';
  return 'not_found';
}

export async function adminSubmissionMediaUrls(id: string): Promise<{ name: string; url: string; path: string }[]> {
  const res = await staffFetch('admin-submission-media', { id });
  if (res.status === 401 || res.status === 403) throw new DataError('forbidden');
  if (!res.ok) throw new DataError('unknown');
  const raw = (await res.json()) as { urls?: { name: string; url: string; path: string }[] };
  const base = new URL(publicEnv.supabaseUrl);
  return (Array.isArray(raw.urls) ? raw.urls : []).flatMap((entry) => {
    try {
      const signed = new URL(entry.url, base);
      // Local storage can sign using its internal container hostname.
      if (!signed.pathname.startsWith('/storage/v1/object/sign/submission-uploads/') || !signed.searchParams.has('token')) return [];
      return [{ ...entry, url: new URL(signed.pathname + signed.search, base).href }];
    } catch {
      return [];
    }
  });
}

export async function adminSubmissionDecide(
  id: string,
  action: DecideAction,
  opts?: {
    summary?: string;
    note?: string;
    approveSlots?: number[];
    categories?: string[];
    sourceSlug?: string;
  },
): Promise<SubmissionStatus | 'not_pending'> {
  const res = await staffFetch('admin-submission-decide', {
    id,
    action,
    summary: opts?.summary ?? null,
    note: opts?.note ?? null,
    source_slug: opts?.sourceSlug ?? null,
    categories: opts?.categories,
    approve_slots: opts?.approveSlots,
  });
  if (res.status === 401 || res.status === 403) throw new DataError('forbidden');
  let raw: { status?: string; error?: string } = {};
  try {
    raw = (await res.json()) as { status?: string; error?: string };
  } catch {
    if (!res.ok) throw new DataError('unknown');
  }
  if (!res.ok) throw submissionDecideMessage(res.status, String(raw.error ?? ''));
  return String(raw.status ?? action) as SubmissionStatus;
}

export function openSubmissionCount(rows: SubmissionRow[]): number {
  return rows.filter((r) => r.status === 'pending' || r.status === 'uploading').length;
}