import { getSupabase } from '@/lib/supabase/client';
import { toDataError } from './errors';
import { DataError, type SourceClass, type SourceTrust } from './types';

// Every function wraps its errors with toDataError. The database enforces the admin gate on every RPC;
// nothing here is a security boundary.

export type CardKind = 'event' | 'possible_duplicate' | 'held_run' | 'source_budget';
export type CardDecision = 'approve' | 'reject' | 'merge' | 'distinct' | 'accept' | 'discard' | 'ack';

export interface QueueEvent {
  id: string; slug: string; title: string; summary: string; status: string; startsAt: string; endsAt: string | null;
  allDay: boolean; timeKnown: boolean; confidence: number | null; venue: string | null; address: string | null;
  town: string | null; area: string | null; categories: string[]; priceKind: string; age: string;
  organizerUrl: string | null; ticketUrl: string | null; lockedFields: string[];
}
export interface QueueSource { name: string; class: SourceClass; trust: SourceTrust; sourceUrl: string | null }
export interface QueueDuplicate { id: string; title: string; startsAt: string; status: string }
export interface HeldRun { runId: string; status: string; summary: unknown; itemCount: number; sample: string[] }
export interface QueueCard {
  id: string; kind: CardKind; createdAt: string; openedAt: string | null; sourceId: string | null;
  // Spec §4 S3 types these as required; optional here only so the older queueState/requestGate test fixtures still type-check (the mapper always sets them).
  match?: string | null;
  event: QueueEvent | null; sources: QueueSource[]; duplicates: QueueDuplicate[]; otherEvent: QueueEvent | null; otherSources?: QueueSource[];
  heldRun: HeldRun | null;
}

export type DupHistoryRow =
  | {
      kind: 'auto_merged'; at: string; loserId: string; survivorId: string; title: string; startsAt: string; endsAt: string | null;
      allDay: boolean; venue: string | null; note: string | null; undoable: boolean;
    }
  | {
      kind: 'remembered'; eventLo: string; eventHi: string; titleA: string; titleB: string; venue: string | null;
      scope: 'pair' | 'titles_at_venue'; decidedAt: string;
    };

export interface SourceRun { status: string; finishedAt: string; found: number; new: number; changed: number; errorCode: string | null }
export interface SourceHealthRow {
  slug: string; name: string; enabled: boolean; trust: SourceTrust; strictAuto: boolean; maxCards7d: number | null;
  ingestDisposition: string; termsRecheckAt: string | null; cadence: string; consecutiveFailures: number;
  lastSuccessAt: string | null; lastRuns: SourceRun[]; openCards7d: number; openCards14d: number; heldRunsPending: number;
  // Sources V2: read on command, Run now and read-request stamps; requestGrant = the newest unused grant issued for the current request
  manualOnly: boolean; automationRestricted: boolean; nextDueAt: string | null; lastGrantAt: string | null; forceDueAt: string | null;
  forceDueServedAt: string | null; readRequestedAt: string | null; readRequestServedAt: string | null;
  requestGrant: { issuedAt: string; live: boolean } | null;
}

type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- PostgREST jsonb rows, mapped field by field below
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));

function mapDup(d: Raw): QueueDuplicate {
  return { id: d.id, title: d.title, startsAt: d.starts_at, status: d.status };
}

function mapEvent(ev: Raw | null | undefined): QueueEvent | null {
  return ev
    ? {
        id: ev.id, slug: ev.slug, title: ev.title, summary: ev.summary, status: ev.status, startsAt: ev.starts_at,
        endsAt: ev.ends_at ?? null, allDay: !!ev.all_day, timeKnown: !!ev.time_known, confidence: numOrNull(ev.confidence),
        venue: ev.venue ?? null, address: ev.address ?? null, town: ev.town ?? null, area: ev.area ?? null,
        categories: arr<string>(ev.categories), priceKind: ev.price_kind, age: ev.age,
        organizerUrl: ev.organizer_url ?? null, ticketUrl: ev.ticket_url ?? null, lockedFields: arr<string>(ev.locked_fields),
      }
    : null;
}

const mapSources = (v: unknown): QueueSource[] =>
  arr<Raw>(v).map((s) => ({ name: s.name, class: s.class, trust: s.trust, sourceUrl: s.source_url ?? null }));

function mapCard(r: Raw): QueueCard {
  const h = r.held_run as Raw | null | undefined;
  return {
    id: r.id, kind: r.kind, createdAt: r.created_at, openedAt: r.opened_at ?? null, sourceId: r.source_id ?? null,
    match: r.match ?? null,
    event: mapEvent(r.event as Raw | null | undefined),
    sources: mapSources(r.sources),
    duplicates: arr<Raw>(r.duplicates).map(mapDup),
    otherEvent: mapEvent(r.other_event as Raw | null | undefined),
    otherSources: mapSources(r.other_sources),
    heldRun: h ? { runId: h.run_id, status: h.status, summary: h.summary, itemCount: num(h.item_count), sample: arr<string>(h.sample) } : null,
  };
}

async function call(fn: string, args?: Record<string, unknown>): Promise<unknown> {
  try {
    const { data, error } = args === undefined ? await getSupabase().rpc(fn) : await getSupabase().rpc(fn, args);
    if (error) throw error;
    return data;
  } catch (e) {
    throw toDataError(e);
  }
}

function mapHistory(r: Raw): DupHistoryRow {
  if (r.kind === 'auto_merged') {
    const l = (r.loser ?? {}) as Raw;
    return {
      kind: 'auto_merged', at: r.at, loserId: l.id, survivorId: r.survivor_id, title: l.title, startsAt: l.starts_at,
      endsAt: l.ends_at ?? null, allDay: !!l.all_day, venue: l.venue ?? null, note: r.note ?? null, undoable: !!r.undoable,
    };
  }
  return {
    kind: 'remembered', eventLo: r.event_lo, eventHi: r.event_hi, titleA: r.title_a, titleB: r.title_b, venue: r.venue ?? null,
    scope: r.scope === 'titles_at_venue' ? 'titles_at_venue' : 'pair', decidedAt: r.decided_at,
  };
}

export async function adminQueue(kind: CardKind | null = null, limit = 50): Promise<QueueCard[]> {
  const p_limit = Math.min(100, Math.max(1, Math.trunc(limit)));
  return arr<Raw>(await call('admin_queue', { p_kind: kind, p_limit })).map(mapCard);
}

/** Duplicate Guard history: automatic merges of the last 14 days and remembered "not the same" decisions. */
export async function adminDupHistory(): Promise<DupHistoryRow[]> {
  return arr<Raw>(await call('admin_queue', { p_kind: 'dup_history', p_limit: 100 })).map(mapHistory);
}

/** Undo an automatic merge; returns the survivor's id. */
export async function adminUnmergeEvent(loser: string): Promise<string> {
  return (await call('admin_unmerge_event', { p_loser: loser })) as string;
}

/** Forget a "not the same" decision so the pair is asked about again; true when something was forgotten. */
export async function adminForgetNotDuplicate(a: string, b: string): Promise<boolean> {
  return (await call('admin_forget_not_duplicate', { p_a: a, p_b: b })) === true;
}

/** Owner minutes over the rolling last 7 days (the weekly report's figure). A non-numeric reply throws; it never shows a fake 0. */
export async function adminOwnerMinutes7d(): Promise<number> {
  const data = await call('admin_owner_minutes_7d');
  const n = data === null || data === undefined || data === '' ? NaN : Number(data);
  if (!Number.isFinite(n)) throw new DataError('unknown');
  return n;
}

export async function adminCardOpen(card: string): Promise<void> {
  await call('admin_card_open', { p_card: card });
}

/** reviewSeconds is sent as an integer clamped to 0..600 (the column is smallint with that check). */
export async function adminDecideCard(card: string, decision: CardDecision, reason: string | null | undefined, reviewSeconds: number): Promise<void> {
  const secs = Number.isFinite(reviewSeconds) ? Math.min(600, Math.max(0, Math.round(reviewSeconds))) : 0;
  await call('admin_decide_card', { p_card: card, p_decision: decision, p_reason: reason ?? null, p_review_seconds: secs });
}

export interface EventPatch {
  title?: string; summary?: string; starts_at?: string; ends_at?: string | null; all_day?: boolean; start_date?: string | null;
  end_date?: string | null; time_known?: boolean; venue_id?: string | null; categories?: string[]; price_kind?: string;
  price_min?: number | null; price_max?: number | null; age?: string; organizer_url?: string | null; ticket_url?: string | null;
}

export async function adminUpdateEvent(event: string, patch: EventPatch): Promise<void> {
  await call('admin_update_event', { p_event: event, p_patch: patch });
}

export async function adminSetEventStatus(event: string, status: 'hidden' | 'published' | 'rejected', reason: string | null): Promise<void> {
  await call('admin_set_event_status', { p_event: event, p_status: status, p_reason: reason });
}

export async function adminUnlockField(event: string, field: string): Promise<void> {
  await call('admin_unlock_field', { p_event: event, p_field: field });
}

export async function adminAddSuppression(kind: 'host' | 'url_prefix' | 'event', value: string, reason: string | null): Promise<void> {
  await call('admin_add_suppression', { p_kind: kind, p_value: value, p_reason: reason });
}

/** Owner time that is not tied to a card (a takedown, a source decision). */
export async function adminLogActivity(kind: 'featured' | 'takedown' | 'source_decision' | 'other', seconds: number): Promise<void> {
  await call('admin_log_activity', { p_kind: kind, p_seconds: seconds });
}

export async function adminSourceHealth(): Promise<SourceHealthRow[]> {
  return arr<Raw>(await call('admin_source_health')).map((r) => ({
    slug: r.slug, name: r.name, enabled: !!r.enabled, trust: r.trust, strictAuto: !!r.strict_auto, maxCards7d: numOrNull(r.max_cards_7d),
    ingestDisposition: r.ingest_disposition, termsRecheckAt: r.terms_recheck_at ?? null, cadence: String(r.cadence),
    consecutiveFailures: num(r.consecutive_failures), lastSuccessAt: r.last_success_at ?? null,
    lastRuns: arr<Raw>(r.last_runs).map((x) => ({
      status: x.status, finishedAt: x.finished_at, found: num(x.found), new: num(x.new), changed: num(x.changed), errorCode: x.error_code ?? null,
    })),
    openCards7d: num(r.open_cards_7d), openCards14d: num(r.open_cards_14d), heldRunsPending: num(r.held_runs_pending),
    manualOnly: !!r.manual_only, automationRestricted: !!r.automation_restricted, nextDueAt: r.next_due_at ?? null,
    lastGrantAt: r.last_grant_at ?? null, forceDueAt: r.force_due_at ?? null, forceDueServedAt: r.force_due_served_at ?? null,
    readRequestedAt: r.read_requested_at ?? null, readRequestServedAt: r.read_request_served_at ?? null,
    requestGrant: r.request_grant && typeof r.request_grant === 'object'
      ? { issuedAt: (r.request_grant as Raw).issued_at, live: !!(r.request_grant as Raw).live } : null,
  }));
}
