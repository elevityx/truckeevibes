// Parse and lightly validate intake JSON before svc_submission_create (no outbound URL fetches).
import { UUID } from './http.ts';

export const MAX_MEDIA = 3;
const MIME = new Set(['image/jpeg', 'image/png']);

export interface IntakeMedia {
  name: string;
  type: string;
  size: number;
}

export interface IntakeBody {
  client_request_id: string;
  turnstile_token: string;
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
  media?: IntakeMedia[] | null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}
function bool(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null;
}

export function parseIntake(raw: string | null): IntakeBody | null {
  if (!raw) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const client_request_id = str(o.client_request_id);
  const refresh_uploads = o.refresh_uploads === true;
  const turnstile_token = str(o.turnstile_token) ?? '';
  const kind = o.kind;
  if (!client_request_id || !UUID.test(client_request_id) || (kind !== 'event' && kind !== 'calendar')) return null;
  if (!turnstile_token) return null;

  let media: IntakeMedia[] | null | undefined;
  if (o.media !== undefined && o.media !== null) {
    if (!Array.isArray(o.media) || o.media.length > MAX_MEDIA) return null;
    media = [];
    for (const item of o.media) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const m = item as Record<string, unknown>;
      const name = str(m.name);
      const type = str(m.type);
      const size = m.size;
      if (!name || !type || typeof size !== 'number' || !Number.isFinite(size) || size < 1 || size > 5_242_880) return null;
      if (!MIME.has(type)) return null;
      media.push({ name, type, size: Math.floor(size) });
    }
  }

  let weekdays: number[] | null | undefined;
  if (o.weekdays !== undefined && o.weekdays !== null) {
    if (!Array.isArray(o.weekdays)) return null;
    weekdays = [];
    for (const d of o.weekdays) {
      if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6) return null;
      weekdays.push(d);
    }
  }

  let excluded_dates: string[] | null | undefined;
  if (o.excluded_dates !== undefined && o.excluded_dates !== null) {
    if (!Array.isArray(o.excluded_dates) || o.excluded_dates.length > 30) return null;
    excluded_dates = [];
    for (const d of o.excluded_dates) {
      if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
      excluded_dates.push(d);
    }
  }

  return {
    client_request_id,
    turnstile_token,
    refresh_uploads: refresh_uploads ? true : undefined,
    website: o.website === undefined ? undefined : str(o.website),
    kind,
    title: o.title === undefined ? undefined : str(o.title),
    description: o.description === undefined ? undefined : str(o.description),
    venue_name: o.venue_name === undefined ? undefined : str(o.venue_name),
    area: o.area === undefined ? undefined : str(o.area),
    organizer: o.organizer === undefined ? undefined : str(o.organizer),
    contact_email: o.contact_email === undefined ? undefined : str(o.contact_email),
    start_date: o.start_date === undefined ? undefined : str(o.start_date),
    start_time: o.start_time === undefined ? undefined : str(o.start_time),
    end_time: o.end_time === undefined ? undefined : str(o.end_time),
    end_next_day: o.end_next_day === undefined ? undefined : bool(o.end_next_day),
    all_day: o.all_day === undefined ? undefined : bool(o.all_day),
    weekly: o.weekly === undefined ? undefined : bool(o.weekly),
    weekdays,
    until: o.until === undefined ? undefined : str(o.until),
    excluded_dates,
    price: o.price === undefined ? undefined : str(o.price),
    event_url: o.event_url === undefined ? undefined : str(o.event_url),
    calendar_url: o.calendar_url === undefined ? undefined : str(o.calendar_url),
    calendar_permission: o.calendar_permission === undefined ? undefined : bool(o.calendar_permission),
    site_rights: o.site_rights === undefined ? undefined : bool(o.site_rights),
    social_rights: o.social_rights === undefined ? undefined : bool(o.social_rights),
    media,
  };
}

export function honeypotTripped(body: IntakeBody): boolean {
  const w = body.website?.trim() ?? '';
  return w.length > 0;
}

export function intakeHasMedia(body: IntakeBody): boolean {
  return Array.isArray(body.media) && body.media.length > 0;
}