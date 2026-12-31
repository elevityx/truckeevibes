// Service-role data access. The ONLY place the Edge Functions touch the database: the `svc_*` routines in `public`
// (migrations 20261020000200_ingest_rpcs.sql and 20261020000400_jobs.sql), granted to service_role alone.
// The client is built from function env, server-side only. Row shapes mirror those migrations; if a signature there
// changes, this is the one file to edit. Modeled on TL:supabase/functions/_shared/db.ts.
import type { IssueView } from './nlEmail.ts';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.117.3';
import { secretKey } from './http.ts';

/** One entry of `svc_issue_run_grants()`: a single-use grant for one due source. */
export interface GrantOut {
  grant: string;
  run_id: string;
  source: {
    slug: string; family: string; config: Record<string, unknown>; allowed_hosts: string[]; allowed_methods: string[];
    page_cap: number; etag: string | null; last_modified: string | null; content_hash: string | null;
    ingest_disposition: string; terms_recheck_at: string | null;
    last_month_sweep_at?: string | null; last_quarter_sweep_at?: string | null; last_calendar_sweep_failed?: boolean;
  };
}
/** The run metadata the runner sends with a batch (`p_run`); the database reads only the documented keys. */
export type RunMeta = Record<string, unknown>
export interface GeocodeRequest { venue_id: string; query: string; address?: string }
/** `svc_ingest_batch` result. `reasons` is present for an anomaly run. */
export interface BatchOut {
  run_id: string; status: string; new?: number; changed?: number; gone?: number; reasons?: string[]; geocode?: GeocodeRequest[];
  [key: string]: unknown;
}
export interface ClusterOut { processed: number; remaining: number; public_changed: boolean; busy?: boolean }

export interface IngestDb {
  /** `svc_ingest_nonce`: true when the nonce was fresh, false for a replay. A non-boolean reply is an error. */
  nonce(n: string): Promise<boolean>;
  grants(): Promise<GrantOut[]>;
  batch(grant: string, run: RunMeta, items: unknown[]): Promise<BatchOut>;
  setGeocode(venueId: string, lat: number | null, lng: number | null, geocoder: 'nominatim' | 'census'): Promise<void>;
  cluster(limit: number): Promise<ClusterOut>;
}

/** `svc_weekly_report()`: numbers and source names only. Every key is optional so a consumer never trusts the shape. */
export type WeeklyReport = Partial<WeeklyReportFull>;
export interface WeeklyReportFull {
  queue_open: number; oldest_card_age_hours: number;
  cards_created_by_source_7d: { source: string; n: number }[];
  review_minutes_7d: number; decisions_7d: number; published_7d: number; auto_published_share_7d: number;
  broken_sources: { source: string; status: string | null; consecutive_failures: number; last_success_at: string | null }[];
  held_runs_pending: number; link_only_by_budget_7d: number;
  uncarded_pending: { source: string; n: number }[];
  rejected_out_of_region_7d: number;
  published_by_rule_7d: { publish: number; strict_auto: number };
  terms_recheck_due: { source: string; terms_recheck_at: string }[];
  geocode_month: { units: number; cap: number };
  heartbeat_hours: number | null;
}
export interface AutopilotState {
  enabled: boolean;
  mode: 'live' | 'dry_run' | string;
  reason: string | null;
  changed_at: string;
}
export interface ClaimedReport { subject: string; body_md: string; day: string }
export interface WeeklyDb {
  weeklyReport(): Promise<WeeklyReport>;
  claimReport(id: number): Promise<ClaimedReport | null>;
  markReport(id: number, status: 'sent' | 'failed' | 'unconfirmed', code: string): Promise<boolean>;
  autopilotState(): Promise<AutopilotState | null>;
  budgetReserve(klass: string, logicalKey: string): Promise<boolean>;
  /** Takedown T3 (`svc_takedown_ack_claim`): the note to send, or null when the request is not (or no longer) eligible. */
  takedownAckClaim(n: number): Promise<{ to: string; ack_ref: string; message_id: string | null } | null>;
  /** `svc_takedown_ack_mark`: true when the row was `sending` and moved to `status`. */
  takedownAckMark(n: number, status: 'sent' | 'failed' | 'unconfirmed' | 'skip_budget', code: string): Promise<boolean>;
}

export class RpcError extends Error {
  constructor(message: string, readonly code: string | null = null) { super(message); }
}

async function rpc<T>(sb: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await sb.rpc(fn, args);
  // Never include the provider message: it can carry row data. The SQLSTATE alone is safe.
  if (error) throw new RpcError(`rpc ${fn} failed`, typeof error.code === 'string' ? error.code : null);
  return data as T;
}

export function ingestDb(sb: SupabaseClient): IngestDb {
  return {
    async nonce(n) {
      const r = await rpc<unknown>(sb, 'svc_ingest_nonce', { p_nonce: n });
      if (typeof r !== 'boolean') throw new RpcError('svc_ingest_nonce unexpected');
      return r;
    },
    async grants() {
      const r = await rpc<{ grants?: GrantOut[] } | null>(sb, 'svc_issue_run_grants', {});
      return Array.isArray(r?.grants) ? r.grants : [];
    },
    async batch(grant, run, items) {
      const r = await rpc<BatchOut | null>(sb, 'svc_ingest_batch', { p_grant: grant, p_run: run, p_items: items });
      if (!r || typeof r !== 'object') throw new RpcError('svc_ingest_batch empty');
      return r;
    },
    async setGeocode(venueId, lat, lng, geocoder) {
      await rpc<null>(sb, 'svc_set_venue_geocode', { p_venue_id: venueId, p_lat: lat, p_lng: lng, p_geocoder: geocoder });
    },
    async cluster(limit) {
      const r = await rpc<ClusterOut | null>(sb, 'svc_cluster_and_publish', { p_limit: limit });
      if (!r || typeof r !== 'object') throw new RpcError('svc_cluster_and_publish empty');
      return r;
    },
  };
}

export type NlSubscribeOut =
  | { act: 'none' }
  | { act: 'confirm'; outbox: string; masked: string; intent: { prefs: { weekly: boolean; monthly: boolean } } }
  | { act: 'already'; outbox: string; public_id: string; version: number; masked: string }
  | { act: 'fresh_link'; outbox: string; public_id: string; version: number; masked: string; email: string };

export interface NewsletterDb {
  subscribe(email: string, prefs: Record<string, boolean>, source: string, ipKey: Uint8Array<ArrayBuffer> | null, secretHash: Uint8Array<ArrayBuffer>): Promise<NlSubscribeOut>;
  outboxFill(outbox: string, payloadText: string): Promise<boolean>;
  challengePeek(secretHash: Uint8Array<ArrayBuffer>): Promise<Record<string, unknown>>;
  confirm(secretHash: Uint8Array<ArrayBuffer>): Promise<Record<string, unknown>>;
  getPrefs(publicId: string, version: number, exp: string): Promise<Record<string, unknown>>;
  peekUnsub(publicId: string, version: number): Promise<Record<string, unknown>>;
  setPrefs(publicId: string, version: number, exp: string, prefs: Record<string, boolean>): Promise<Record<string, unknown>>;
  pause(publicId: string, version: number, exp: string, weeks: number): Promise<Record<string, unknown>>;
  unsubscribe(publicId: string, version: number, exp: string | null, issueUndo: boolean): Promise<Record<string, unknown>>;
  undo(publicId: string, version: number, nonce: string): Promise<Record<string, unknown>>;
  delete(publicId: string, version: number, exp: string): Promise<Record<string, unknown>>;
  freshLink(publicId: string, version: number, ipKey: Uint8Array<ArrayBuffer> | null): Promise<NlSubscribeOut | { act: 'none' } | { act: 'fresh_link'; outbox: string; public_id: string; version: number; masked: string; email: string }>;
  suppress(emailHash: Uint8Array<ArrayBuffer>, reason: string): Promise<void>;
  workerBegin(worker: string): Promise<boolean>;
  outboxClaim(worker: string, limit: number): Promise<{ id: string; payload_text: string }[]>;
  release(worker: string): Promise<number>;
  prepare(ref: string, worker: string): Promise<{ go: boolean; code?: string }>;
  mark(ref: string, worker: string, result: string, providerId: string | null, error: string | null, retryAfterS?: number): Promise<void>;
  providerEvent(args: Record<string, unknown>): Promise<'new' | 'dup'>;
  budgetReserve(klass: string, logicalKey: string): Promise<boolean>;
  sendRatePerS(): Promise<number>;
  // N3 issue sending (Spec §7.2)
  issueDue(): Promise<IssueDueRow[]>;
  materialize(issue: string, site: string): Promise<{ rows: number; view: IssueView | null }>;
  issueClaim(issue: string, worker: string, limit: number): Promise<IssueClaimRow[]>;
  storePayload(ref: string, worker: string, payloadText: string, gateHash: Uint8Array): Promise<boolean>;
  issueSkip(issue: string, reason: string): Promise<void>;
  issueFinalize(issue: string): Promise<unknown>;
}

export type IssueDueRow = { issue_id: string; code: string; status: string; rehearsal: boolean; past_cutoff: boolean; view: IssueView | null };
export type IssueClaimRow = { id: string; public_id: string; version: number; masked: string; email: string; payload_text: string | null };

function bytesArg(b: Uint8Array): string {
  return '\\x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function newsletterDb(sb: SupabaseClient): NewsletterDb {
  return {
    async subscribe(email, prefs, source, ipKey, secretHash) {
      return await rpc<NlSubscribeOut>(sb, 'svc_nl_subscribe', {
        p_email: email,
        p_prefs: prefs,
        p_source: source,
        p_ip_key: ipKey ? bytesArg(ipKey) : null,
        p_secret_hash: bytesArg(secretHash),
      });
    },
    async outboxFill(outbox, payloadText) {
      const r = await rpc<unknown>(sb, 'svc_nl_outbox_fill', { p_outbox: outbox, p_payload_text: payloadText });
      return r === true;
    },
    async challengePeek(secretHash) {
      return await rpc(sb, 'svc_nl_challenge_peek', { p_secret_hash: bytesArg(secretHash) });
    },
    async confirm(secretHash) {
      return await rpc(sb, 'svc_nl_confirm', { p_secret_hash: bytesArg(secretHash) });
    },
    async getPrefs(publicId, version, exp) {
      return await rpc(sb, 'svc_nl_get_prefs', { p_public_id: publicId, p_version: version, p_exp: exp });
    },
    async peekUnsub(publicId, version) {
      return await rpc(sb, 'svc_nl_peek_unsub', { p_public_id: publicId, p_version: version });
    },
    async setPrefs(publicId, version, exp, prefs) {
      return await rpc(sb, 'svc_nl_set_prefs', { p_public_id: publicId, p_version: version, p_exp: exp, p_prefs: prefs });
    },
    async pause(publicId, version, exp, weeks) {
      return await rpc(sb, 'svc_nl_pause', { p_public_id: publicId, p_version: version, p_exp: exp, p_weeks: weeks });
    },
    async unsubscribe(publicId, version, exp, issueUndo) {
      return await rpc(sb, 'svc_nl_unsubscribe', {
        p_public_id: publicId, p_version: version, p_exp: exp, p_issue_undo: issueUndo,
      });
    },
    async undo(publicId, version, nonce) {
      return await rpc(sb, 'svc_nl_undo', { p_public_id: publicId, p_version: version, p_nonce: nonce });
    },
    async delete(publicId, version, exp) {
      return await rpc(sb, 'svc_nl_delete', { p_public_id: publicId, p_version: version, p_exp: exp });
    },
    async freshLink(publicId, version, ipKey) {
      return await rpc<NlSubscribeOut>(sb, 'svc_nl_fresh_link', {
        p_public_id: publicId, p_version: version, p_ip_key: ipKey ? bytesArg(ipKey) : null,
      });
    },
    async suppress(emailHash, reason) {
      await rpc(sb, 'svc_nl_suppress', { p_email_hash: bytesArg(emailHash), p_reason: reason });
    },
    async workerBegin(worker) {
      const r = await rpc<unknown>(sb, 'svc_nl_worker_begin', { p_worker: worker });
      return r === true;
    },
    async outboxClaim(worker, limit) {
      const r = await rpc<{ id: string; payload_text: string }[] | null>(sb, 'svc_nl_outbox_claim', { p_worker: worker, p_limit: limit });
      return Array.isArray(r) ? r : [];
    },
    async release(worker) {
      const r = await rpc<unknown>(sb, 'svc_nl_release', { p_worker: worker });
      return typeof r === 'number' ? r : 0;
    },
    async prepare(ref, worker) {
      const r = await rpc<{ go: boolean; code?: string } | null>(sb, 'svc_nl_prepare', { p_ref: ref, p_worker: worker });
      return r && typeof r === 'object' ? r : { go: false, code: 'lease' };
    },
    async mark(ref, worker, result, providerId, error, retryAfterS) {
      await rpc(sb, 'svc_nl_mark', {
        p_ref: ref, p_worker: worker, p_result: result, p_provider_id: providerId, p_error: error,
        p_retry_after_s: retryAfterS ?? null,
      });
    },
    async providerEvent(args) {
      const r = await rpc<string>(sb, 'svc_nl_provider_event', args);
      return r === 'dup' ? 'dup' : 'new';
    },
    async budgetReserve(klass, logicalKey) {
      const r = await rpc<unknown>(sb, 'svc_nl_budget_reserve', { p_class: klass, p_logical_key: logicalKey });
      return r === true;
    },
    async sendRatePerS() {
      return 2;
    },
    async issueDue() {
      const r = await rpc<unknown>(sb, 'svc_nl_issue_due', {});
      return Array.isArray(r) ? r as IssueDueRow[] : [];
    },
    async materialize(issue, site) {
      const r = await rpc<{ rows?: unknown; view?: IssueView | null } | null>(sb, 'svc_nl_materialize', { p_issue: issue, p_site: site });
      return r && typeof r === 'object' && typeof r.rows === 'number' ? { rows: r.rows, view: r.view ?? null } : { rows: 0, view: null };
    },
    async issueClaim(issue, worker, limit) {
      const r = await rpc<unknown>(sb, 'svc_nl_issue_claim', { p_issue: issue, p_worker: worker, p_limit: limit });
      return Array.isArray(r) ? r as IssueClaimRow[] : [];
    },
    async storePayload(ref, worker, payloadText, gateHash) {
      const r = await rpc<unknown>(sb, 'svc_nl_store_payload', {
        p_ref: ref, p_worker: worker, p_payload_text: payloadText, p_gate_hash: bytesArg(gateHash),
      });
      return r === true;
    },
    async issueSkip(issue, reason) {
      await rpc(sb, 'svc_nl_issue_skip', { p_issue: issue, p_reason: reason });
    },
    async issueFinalize(issue) {
      return await rpc<unknown>(sb, 'svc_nl_issue_finalize', { p_issue: issue });
    },
  };
}

export function weeklyDb(sb: SupabaseClient): WeeklyDb {
  return {
    async weeklyReport() {
      const r = await rpc<WeeklyReport | null>(sb, 'svc_weekly_report', {});
      if (!r || typeof r !== 'object') throw new RpcError('svc_weekly_report empty');
      return r;
    },
    async claimReport(id) {
      const r = await rpc<{ subject?: string; body_md?: string; day?: string } | null>(sb, 'svc_autopilot_claim', { p_id: id });
      if (!r || typeof r !== 'object' || typeof r.subject !== 'string' || typeof r.body_md !== 'string') return null;
      return { subject: r.subject, body_md: r.body_md, day: typeof r.day === 'string' ? r.day : '' };
    },
    async markReport(id, status, code) {
      const r = await rpc<unknown>(sb, 'svc_autopilot_mark', { p_id: id, p_status: status, p_code: code });
      return r === true;
    },
    async autopilotState() {
      const r = await rpc<AutopilotState | null>(sb, 'svc_autopilot_state', {});
      if (!r || typeof r !== 'object' || typeof r.enabled !== 'boolean') return null;
      return r;
    },
    async budgetReserve(klass, logicalKey) {
      const r = await rpc<unknown>(sb, 'svc_nl_budget_reserve', { p_class: klass, p_logical_key: logicalKey });
      return r === true;
    },
    async takedownAckClaim(n) {
      const r = await rpc<{ to?: unknown; ack_ref?: unknown; message_id?: unknown } | null>(sb, 'svc_takedown_ack_claim', { p_id: n });
      if (!r || typeof r !== 'object' || typeof r.to !== 'string' || typeof r.ack_ref !== 'string') return null;
      if (r.message_id !== null && r.message_id !== undefined && typeof r.message_id !== 'string') return null;
      return { to: r.to, ack_ref: r.ack_ref, message_id: typeof r.message_id === 'string' ? r.message_id : null };
    },
    async takedownAckMark(n, status, code) {
      const r = await rpc<unknown>(sb, 'svc_takedown_ack_mark', { p_id: n, p_status: status, p_code: code });
      return r === true;
    },
  };
}

/** Takedown T3: the Resend webhook's second consumer (`svc_takedown_ack_event`). Kept apart from `newsletterDb` so the newsletter path cannot call it. */
export interface TakedownEventsDb {
  takedownAckEvent(args: { p_svix_id: string; p_type: string; p_ref: string; p_bounce_kind: string | null }): Promise<string>;
}
export function takedownEventsDb(sb: SupabaseClient): TakedownEventsDb {
  return {
    async takedownAckEvent(args) {
      const r = await rpc<unknown>(sb, 'svc_takedown_ack_event', args);
      return typeof r === 'string' ? r : 'unknown';
    },
  };
}

/** Organizer submissions — RPC shapes from `.intake-sql-contract.md`. */
export type SubmissionCreateOut =
  | { ok: false; code: string }
  | {
    ok: true;
    submission_id: string;
    status: 'pending' | 'uploading';
    replay?: boolean;
    finalize_token?: string;
    uploads?: { slot: number; path: string }[];
  };

export type SubmissionFinalizeOut = { ok: false; code: string } | { ok: true; status?: string };

export interface SubmissionNotifyClaimRow {
  submission_id: string;
  outbox_id: string;
  idempotency_key: string;
}

export interface SubmissionStorageJob {
  id: string;
  bucket: string;
  object_path: string;
  reason: string;
}

export interface SubmissionDb {
  uploadSlots(id: string, token: string): Promise<{slot: number; path: string}[] | null>;
  create(body: Record<string, unknown>): Promise<SubmissionCreateOut>;
  mediaVerify(submissionId: string, slot: number, verified: Record<string, unknown>): Promise<boolean>;
  finalize(submissionId: string, finalizeToken: string): Promise<SubmissionFinalizeOut>;
  notifyClaim(worker: string, limit: number): Promise<SubmissionNotifyClaimRow[]>;
  notifyPrepare(outboxId: string, worker: string): Promise<{ go: boolean; code?: string; submission_id?: string; idempotency_key?: string }>;
  notifyMark(outboxId: string, worker: string, result: string, error: string | null, retryAfterS?: number): Promise<void>;
  approve(submissionId: string, body: Record<string, unknown>): Promise<Record<string, unknown>>;
  decline(submissionId: string, note: string | null): Promise<Record<string, unknown>>;
  mapCalendar(submissionId: string, action: string, sourceSlug: string | null): Promise<Record<string, unknown>>;
  stopSeries(submissionId: string, removeFuture: boolean): Promise<Record<string, unknown>>;
  storageClaim(limit: number): Promise<SubmissionStorageJob[]>;
  storageMark(id: string, result: string): Promise<void>;
  sweep(): Promise<Record<string, unknown>>;
  notifyMailPayload(submissionId: string): Promise<import('./submissionMail.ts').NotifyRow | null>;
}

export function submissionDb(sb: SupabaseClient): SubmissionDb {
  return {
    async uploadSlots(id, token) {
      return await rpc<{slot:number;path:string}[] | null>(sb, 'svc_submission_upload_slots', {p_submission_id:id,p_token:token});
    },
    async create(body) {
      const r = await rpc<SubmissionCreateOut | null>(sb, 'svc_submission_create', { p: body });
      if (!r || typeof r !== 'object') throw new RpcError('svc_submission_create empty');
      return r;
    },
    async mediaVerify(submissionId, slot, verified) {
      const r = await rpc<unknown>(sb, 'svc_submission_media_verify', {
        p_submission_id: submissionId,
        p_slot: slot,
        p_verified: verified,
      });
      return r === true;
    },
    async finalize(submissionId, finalizeToken) {
      const r = await rpc<SubmissionFinalizeOut | null>(sb, 'svc_submission_finalize', {
        p_submission_id: submissionId,
        p_finalize_token: finalizeToken,
      });
      if (!r || typeof r !== 'object') throw new RpcError('svc_submission_finalize empty');
      return r;
    },
    async notifyClaim(worker, limit) {
      const r = await rpc<unknown>(sb, 'svc_submission_notify_claim', { p_worker: worker, p_limit: limit });
      return Array.isArray(r) ? r as SubmissionNotifyClaimRow[] : [];
    },
    async notifyPrepare(outboxId, worker) {
      const r = await rpc<{ go: boolean; code?: string; submission_id?: string; idempotency_key?: string } | null>(
        sb, 'svc_submission_notify_prepare', { p_outbox_id: outboxId, p_worker: worker },
      );
      return r && typeof r === 'object' ? r : { go: false, code: 'lease' };
    },
    async notifyMark(outboxId, worker, result, error, retryAfterS) {
      await rpc(sb, 'svc_submission_notify_mark', {
        p_outbox_id: outboxId,
        p_worker: worker,
        p_result: result,
        p_error: error,
        p_retry_after_s: retryAfterS ?? null,
      });
    },
    async approve(submissionId, body) {
      const r = await rpc<Record<string, unknown> | null>(sb, 'svc_submission_approve', {
        p_submission_id: submissionId,
        p_body: body,
      });
      if (!r || typeof r !== 'object') throw new RpcError('svc_submission_approve empty');
      return r;
    },
    async decline(submissionId, note) {
      const r = await rpc<Record<string, unknown> | null>(sb, 'svc_submission_decline', {
        p_submission_id: submissionId,
        p_note: note,
      });
      if (!r || typeof r !== 'object') throw new RpcError('svc_submission_decline empty');
      return r;
    },
    async mapCalendar(submissionId, action, sourceSlug) {
      const r = await rpc<Record<string, unknown> | null>(sb, 'svc_submission_map_calendar', {
        p_submission_id: submissionId,
        p_action: action,
        p_source_slug: sourceSlug,
      });
      if (!r || typeof r !== 'object') throw new RpcError('svc_submission_map_calendar empty');
      return r;
    },
    async stopSeries(submissionId, removeFuture) {
      const r = await rpc<Record<string, unknown> | null>(sb, 'svc_submission_stop_series', {
        p_submission_id: submissionId,
        p_remove_future: removeFuture,
      });
      if (!r || typeof r !== 'object') throw new RpcError('svc_submission_stop_series empty');
      return r;
    },
    async storageClaim(limit) {
      const r = await rpc<unknown>(sb, 'svc_submission_storage_claim', { p_limit: limit });
      return Array.isArray(r) ? r as SubmissionStorageJob[] : [];
    },
    async storageMark(id, result) {
      await rpc(sb, 'svc_submission_storage_mark', { p_id: id, p_result: result });
    },
    async sweep() {
      const r = await rpc<Record<string, unknown> | null>(sb, 'svc_submission_sweep', {});
      return r && typeof r === 'object' ? r : {};
    },
    async notifyMailPayload(submissionId) {
      const r = await rpc<import('./submissionMail.ts').NotifyRow | null>(sb, 'svc_submission_notify_payload', {
        p_submission_id: submissionId,
      });
      return r && typeof r === 'object' && typeof r.submission_id === 'string' ? r : null;
    },
  };
}

/** Staff reads through authenticated JWT (admin_submissions_* RPCs). */
export function adminSubmissionClient(url: string, publishableKey: string, jwt: string): SupabaseClient {
  return createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
}

export function serviceClient(url: string): SupabaseClient | null {
  const key = secretKey();
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
