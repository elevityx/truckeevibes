// Staff-only newsletter reads and Remove. POST only: rpc() is always called with two arguments and no GET or HEAD option, so search text never enters a URL. The database enforces the staff gate; nothing here is a security boundary.

import { getSupabase } from '@/lib/supabase/client';
import { toDataError } from './errors';
import { DataError } from './types';

export type NlStatus = 'active' | 'paused' | 'pending' | 'unsubscribed' | 'suppressed';

export interface NlCounts {
  active: number;
  paused: number;
  pending: number;
  unsubscribed: number;
  suppressed: number;
}

export interface NlOverview {
  asOf: string;
  counts: NlCounts;
  cadence: { both: number; weeklyOnly: number; monthlyOnly: number; neither: number };
  weeklySignups: { weekStart: string; n: number }[];
  switches: { enrollOpen: boolean; sendOn: boolean };
  next: { code: string; kind: 'weekly' | 'monthly'; sendAt: string } | null;
}

export interface NlSubscriberRow {
  publicId: string;
  email: string;
  status: NlStatus;
  pausedUntil: string | null;
  signedUpAt: string;
  confirmedAt: string | null;
  weekly: boolean | null;
  monthly: boolean | null;
  lastAcceptedAt: string | null;
  source: string;
  blockReason: 'bounce' | 'complaint' | 'manual' | null;
  test: boolean;
}

export interface NlSubscriberQuery {
  query: string;
  status: NlStatus | null;
  includeTests: boolean;
  cursor: string | null;
}

export interface NlSubscriberPage {
  asOf: string;
  rows: NlSubscriberRow[];
  nextCursor: string | null;
  counts: NlCounts & { all: number };
}

export type NlRemoveResult = { ok: true } | { ok: false; code: 'not_found' };

export interface NlUpcoming {
  code: string;
  kind: 'weekly' | 'monthly';
  status: 'planned' | 'proposed' | 'locked';
  stage: 'primary' | 'fallback';
  rehearsal: boolean;
  periodStart: string;
  periodEnd: string;
  draftAt: string;
  lockAt: string;
  sendAt: string;
  fbSendAt: string | null;
  picksCount: number;
}

export interface NlOutcome {
  accepted: number;
  unknown: number;
  failed: number;
  skipped: number;
  inFlight: number;
}

export interface NlDelivery {
  delivered: number;
  bounced: number;
  complained: number;
  reports: 'some' | 'none_yet';
}

export interface NlHistoryIssue {
  code: string;
  kind: 'weekly' | 'monthly';
  status: 'sending' | 'sent' | 'skipped';
  rehearsal: boolean;
  skipReason: string | null;
  periodStart: string;
  periodEnd: string;
  sendAt: string;
  sentAt: string | null;
  picksCount: number;
  inHorizon: boolean;
  outcome: NlOutcome | null;
  delivery: NlDelivery | null;
  unsubEstimate: { n: number; untilCode: string | null } | null;
}

export interface NlIssues {
  asOf: string;
  upcoming: NlUpcoming[];
  history: NlHistoryIssue[];
  nextCursor: string | null;
}

export interface NlPick {
  letter: string;
  title: string | null;
  startsAt: string | null;
  startDay: string | null;
  allDay: boolean;
  timeKnown: boolean;
  venueName: string | null;
  areaLabel: string | null;
  urlClass: 'organizer' | 'ticket' | 'site' | null;
  chosenBy: string | null;
  contentClass: string;
  headline: boolean;
  free: boolean;
}

export interface NlIssueDetail {
  code: string;
  status: string;
  picks: NlPick[];
  clicks: { state: 'off' };
}

export interface NlFailure {
  path: 'confirm' | 'issue';
  state: 'failed' | 'ambiguous';
  errorCode: string;
  n: number;
  lastAt: string;
}

export interface NlAlert {
  key: string;
  kind: string;
  createdAt: string;
  ownerEmailedAt: string | null;
  queuedAt: string | null;
  detail: Record<string, string | number>;
}

export interface NlHealth {
  asOf: string;
  failures: NlFailure[];
  applyErrors: { code: string; n: number }[];
  alerts: NlAlert[];
  worker: { leaseUntil: string | null; retentionDay: string | null; issuesRetentionDay: string | null };
  otherMailSeen: { utcDay: number; month: number };
}

export interface NlBudgetUse {
  confirm: number;
  report: number;
  issue: number;
}

export interface NlStats {
  budget: {
    utcDay: string;
    limitDay: number;
    limitMonth: number;
    otherSendersDay: number;
    otherSendersMonth: number;
    dayUsed: NlBudgetUse;
    monthUsed: NlBudgetUse;
  };
  providerBacklog: number;
}

type Raw = Record<string, unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

async function call(fn: string, args: Record<string, unknown>): Promise<unknown> {
  try {
    const { data, error } = await getSupabase().rpc(fn, args);
    if (error) throw error;
    return data;
  } catch (e) {
    throw toDataError(e);
  }
}

function mapCounts(o: Raw): NlCounts {
  return {
    active: num(o.active),
    paused: num(o.paused),
    pending: num(o.pending),
    unsubscribed: num(o.unsubscribed),
    suppressed: num(o.suppressed),
  };
}

export async function adminNlOverview(): Promise<NlOverview> {
  const data = await call('admin_nl_overview', { p_include_tests: false });
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DataError('unknown');
  const d = data as Raw;
  const next = d.next && typeof d.next === 'object' && !Array.isArray(d.next) ? d.next as Raw : null;
  const cad = d.cadence && typeof d.cadence === 'object' ? d.cadence as Raw : {};
  const sw = d.switches && typeof d.switches === 'object' ? d.switches as Raw : {};
  return {
    asOf: String(d.as_of ?? ''),
    counts: mapCounts(d.counts as Raw ?? {}),
    cadence: {
      both: num(cad.both),
      weeklyOnly: num(cad.weekly_only),
      monthlyOnly: num(cad.monthly_only),
      neither: num(cad.neither),
    },
    weeklySignups: arr<Raw>(d.weekly_signups).map((w) => ({ weekStart: String(w.week_start ?? ''), n: num(w.n) })),
    switches: { enrollOpen: !!sw.enroll_open, sendOn: !!sw.send_on },
    next: next ? {
      code: String(next.code ?? ''),
      kind: next.kind === 'monthly' ? 'monthly' : 'weekly',
      sendAt: String(next.send_at ?? ''),
    } : null,
  };
}

function mapSubscriber(r: Raw): NlSubscriberRow {
  const br = r.block_reason;
  return {
    publicId: String(r.public_id ?? ''),
    email: String(r.email ?? ''),
    status: r.status as NlStatus,
    pausedUntil: r.paused_until == null ? null : String(r.paused_until),
    signedUpAt: String(r.signed_up_at ?? ''),
    confirmedAt: r.confirmed_at == null ? null : String(r.confirmed_at),
    weekly: r.weekly == null ? null : !!r.weekly,
    monthly: r.monthly == null ? null : !!r.monthly,
    lastAcceptedAt: r.last_accepted_at == null ? null : String(r.last_accepted_at),
    source: String(r.source ?? ''),
    blockReason: br === 'bounce' || br === 'complaint' || br === 'manual' ? br : null,
    test: !!r.test,
  };
}

export async function adminNlSubscribers(q: NlSubscriberQuery): Promise<NlSubscriberPage> {
  const data = await call('admin_nl_subscribers', {
    p_query: q.query,
    p_status: q.status,
    p_include_tests: q.includeTests,
    p_cursor: q.cursor,
    p_limit: 25,
  });
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DataError('unknown');
  const d = data as Raw;
  const counts = d.counts && typeof d.counts === 'object' ? d.counts as Raw : {};
  return {
    asOf: String(d.as_of ?? ''),
    rows: arr<Raw>(d.rows).map(mapSubscriber),
    nextCursor: d.next_cursor == null ? null : String(d.next_cursor),
    counts: { ...mapCounts(counts), all: num(counts.all) },
  };
}

export async function adminNlRemove(publicId: string): Promise<NlRemoveResult> {
  const data = await call('admin_nl_remove', { p_public_id: publicId });
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DataError('unknown');
  const d = data as Raw;
  if (d.ok === true) return { ok: true };
  if (d.ok === false && d.code === 'not_found') return { ok: false, code: 'not_found' };
  throw new DataError('unknown');
}

function mapUpcoming(u: Raw): NlUpcoming {
  return {
    code: String(u.code ?? ''),
    kind: u.kind === 'monthly' ? 'monthly' : 'weekly',
    status: u.status as NlUpcoming['status'],
    stage: u.stage === 'fallback' ? 'fallback' : 'primary',
    rehearsal: !!u.rehearsal,
    periodStart: String(u.period_start ?? ''),
    periodEnd: String(u.period_end ?? ''),
    draftAt: String(u.draft_at ?? ''),
    lockAt: String(u.lock_at ?? ''),
    sendAt: String(u.send_at ?? ''),
    fbSendAt: u.fb_send_at == null ? null : String(u.fb_send_at),
    picksCount: num(u.picks_count),
  };
}

function mapHistory(h: Raw): NlHistoryIssue {
  const outcome = h.outcome && typeof h.outcome === 'object' ? h.outcome as Raw : null;
  const delivery = h.delivery && typeof h.delivery === 'object' ? h.delivery as Raw : null;
  const unsub = h.unsub_estimate && typeof h.unsub_estimate === 'object' ? h.unsub_estimate as Raw : null;
  return {
    code: String(h.code ?? ''),
    kind: h.kind === 'monthly' ? 'monthly' : 'weekly',
    status: h.status as NlHistoryIssue['status'],
    rehearsal: !!h.rehearsal,
    skipReason: h.skip_reason == null ? null : String(h.skip_reason),
    periodStart: String(h.period_start ?? ''),
    periodEnd: String(h.period_end ?? ''),
    sendAt: String(h.send_at ?? ''),
    sentAt: h.sent_at == null ? null : String(h.sent_at),
    picksCount: num(h.picks_count),
    inHorizon: !!h.in_horizon,
    outcome: outcome ? {
      accepted: num(outcome.accepted),
      unknown: num(outcome.unknown),
      failed: num(outcome.failed),
      skipped: num(outcome.skipped),
      inFlight: num(outcome.in_flight),
    } : null,
    delivery: delivery ? {
      delivered: num(delivery.delivered),
      bounced: num(delivery.bounced),
      complained: num(delivery.complained),
      reports: delivery.reports === 'some' ? 'some' : 'none_yet',
    } : null,
    unsubEstimate: unsub ? { n: num(unsub.n), untilCode: unsub.until_code == null ? null : String(unsub.until_code) } : null,
  };
}

export async function adminNlIssues(includeTests: boolean, cursor: string | null): Promise<NlIssues> {
  const data = await call('admin_nl_issues', { p_include_tests: includeTests, p_cursor: cursor, p_limit: 10 });
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DataError('unknown');
  const d = data as Raw;
  return {
    asOf: String(d.as_of ?? ''),
    upcoming: arr<Raw>(d.upcoming).map(mapUpcoming),
    history: arr<Raw>(d.history).map(mapHistory),
    nextCursor: d.next_cursor == null ? null : String(d.next_cursor),
  };
}

function mapPick(p: Raw): NlPick {
  return {
    letter: String(p.letter ?? ''),
    title: p.title == null ? null : String(p.title),
    startsAt: p.starts_at == null ? null : String(p.starts_at),
    startDay: p.start_day == null ? null : String(p.start_day),
    allDay: !!p.all_day,
    timeKnown: !!p.time_known,
    venueName: p.venue_name == null ? null : String(p.venue_name),
    areaLabel: p.area_label == null ? null : String(p.area_label),
    urlClass: p.url_class === 'organizer' || p.url_class === 'ticket' || p.url_class === 'site' ? p.url_class : null,
    chosenBy: p.chosen_by == null ? null : String(p.chosen_by),
    contentClass: String(p.content_class ?? ''),
    headline: !!p.headline,
    free: !!p.free,
  };
}

export async function adminNlIssue(code: string): Promise<NlIssueDetail> {
  const data = await call('admin_nl_issue', { p_code: code });
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DataError('unknown');
  const d = data as Raw;
  const issue = d.issue && typeof d.issue === 'object' && !Array.isArray(d.issue) ? d.issue as Raw : {};
  const clicks = d.clicks && typeof d.clicks === 'object' ? d.clicks as Raw : { state: 'off' };
  return {
    code: String(issue.code ?? code),
    status: String(issue.status ?? ''),
    picks: arr<Raw>(d.picks).map(mapPick),
    clicks: { state: clicks.state === 'off' ? 'off' : 'off' },
  };
}

export async function adminNlHealth(): Promise<NlHealth> {
  const data = await call('admin_nl_health', {});
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DataError('unknown');
  const d = data as Raw;
  const w = d.worker && typeof d.worker === 'object' ? d.worker as Raw : {};
  const om = d.other_mail_seen && typeof d.other_mail_seen === 'object' ? d.other_mail_seen as Raw : {};
  return {
    asOf: String(d.as_of ?? ''),
    failures: arr<Raw>(d.failures_30d).map((f) => ({
      path: f.path === 'issue' ? 'issue' : 'confirm',
      state: f.state === 'ambiguous' ? 'ambiguous' : 'failed',
      errorCode: String(f.error_code ?? ''),
      n: num(f.n),
      lastAt: String(f.last_at ?? ''),
    })),
    applyErrors: arr<Raw>(d.apply_errors_30d).map((e) => ({ code: String(e.code ?? ''), n: num(e.n) })),
    alerts: arr<Raw>(d.alerts).map((a) => ({
      key: String(a.key ?? ''),
      kind: String(a.kind ?? ''),
      createdAt: String(a.created_at ?? ''),
      ownerEmailedAt: a.owner_emailed_at == null ? null : String(a.owner_emailed_at),
      queuedAt: a.queued_at == null ? null : String(a.queued_at),
      detail: a.detail && typeof a.detail === 'object' && !Array.isArray(a.detail)
        ? Object.fromEntries(Object.entries(a.detail as Raw).map(([k, v]) => [k, typeof v === 'number' ? v : String(v)]))
        : {},
    })),
    worker: {
      leaseUntil: w.lease_until == null ? null : String(w.lease_until),
      retentionDay: w.retention_day == null ? null : String(w.retention_day),
      issuesRetentionDay: w.issues_retention_day == null ? null : String(w.issues_retention_day),
    },
    otherMailSeen: { utcDay: num(om.utc_day), month: num(om.month) },
  };
}

function mapBudgetUse(o: Raw): NlBudgetUse {
  return { confirm: num(o.confirm), report: num(o.report), issue: num(o.issue) };
}

export async function adminNlStats(): Promise<NlStats> {
  const data = await call('admin_nl_stats', {});
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DataError('unknown');
  const d = data as Raw;
  if (d.ok === false && d.code === 'forbidden') throw new DataError('forbidden');
  const b = d.budget && typeof d.budget === 'object' ? d.budget as Raw : {};
  const day = b.day_used && typeof b.day_used === 'object' ? b.day_used as Raw : {};
  const month = b.month_used && typeof b.month_used === 'object' ? b.month_used as Raw : {};
  return {
    budget: {
      utcDay: String(b.utc_day ?? ''),
      limitDay: num(b.limit_day),
      limitMonth: num(b.limit_month),
      otherSendersDay: num(b.other_senders_day),
      otherSendersMonth: num(b.other_senders_month),
      dayUsed: mapBudgetUse(day),
      monthUsed: mapBudgetUse(month),
    },
    providerBacklog: num(d.provider_backlog),
  };
}