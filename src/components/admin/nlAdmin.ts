import type { NlAlert, NlHistoryIssue, NlPick, NlSubscriberRow } from '@/lib/data/adminNewsletter';
import { dayLabel, monthDay, wallClock, weekdayName } from '@/lib/time/pacific';

export const PT = 'America/Los_Angeles';

function clock(w: ReturnType<typeof wallClock>): string {
  const h = w.hour % 12 || 12;
  const m = `:${String(w.minute).padStart(2, '0')}`;
  return `${h}${m} ${w.hour < 12 ? 'am' : 'pm'}`;
}

export function nlWhen(iso: string | null): string {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '—';
  const w = wallClock(Date.parse(iso), PT);
  return `${dayLabel(iso, PT)}, ${clock(w)}`;
}

export function nlAt(iso: string): string {
  return `${dayLabel(iso, PT)} at ${nlWhen(iso).split(', ').slice(1).join(', ')}`;
}

export function nlClock(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  return clock(wallClock(t, PT));
}

export function nlDate(iso: string | null): string {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '—';
  const w = wallClock(Date.parse(iso), PT);
  return monthDay(`${w.year}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`);
}

export function nlYmd(ymd: string): string {
  const [, m, d] = ymd.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[m - 1]} ${d}`;
}

export function nlYmdDay(ymd: string): string {
  return `${weekdayName(ymd).slice(0, 3)} ${monthDay(ymd)}`;
}

function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

export function nlPeriod(kind: 'weekly' | 'monthly', start: string, endExclusive: string): string {
  if (kind === 'monthly') {
    const [y, m] = start.split('-').map(Number);
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    return `Monthly · ${months[m - 1]} ${y}`;
  }
  const last = addDaysYmd(endExclusive, -1);
  const s = nlYmd(start);
  const e = nlYmd(last);
  const endLabel = start.slice(0, 7) === last.slice(0, 7) ? e.replace(/^\w+ /, '') : e;
  return s === e || start === last ? `Weekly · ${s}` : `Weekly · ${s}–${endLabel}`;
}

export function pickWhen(p: NlPick): string {
  if (!p.startsAt && !p.startDay) return '—';
  if (p.allDay || !p.timeKnown) {
    const day = p.startDay ?? (p.startsAt ? localYmd(p.startsAt) : null);
    return day ? nlYmdDay(day) : '—';
  }
  return p.startsAt ? nlWhen(p.startsAt) : '—';
}

function localYmd(iso: string): string {
  const w = wallClock(Date.parse(iso), PT);
  return `${w.year}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`;
}

export const STATUS_LABEL: Record<NlSubscriberRow['status'], string> = {
  active: 'Active',
  paused: 'Paused',
  pending: 'Waiting to confirm',
  unsubscribed: 'Unsubscribed',
  suppressed: 'Blocked',
};

export function statusPill(r: NlSubscriberRow): { text: string; tone: 'ok' | 'warn' | 'dim' | 'bad' } {
  if (r.status === 'active') return { text: 'Active', tone: 'ok' };
  if (r.status === 'paused') return { text: `Paused until ${nlYmd(r.pausedUntil ?? '')}`, tone: 'warn' };
  if (r.status === 'pending') return { text: 'Waiting to confirm', tone: 'dim' };
  if (r.status === 'unsubscribed') return { text: 'Unsubscribed', tone: 'dim' };
  if (r.blockReason === 'bounce') return { text: 'Blocked · bounced', tone: 'bad' };
  if (r.blockReason === 'complaint') return { text: 'Blocked · complained', tone: 'bad' };
  return { text: 'Blocked', tone: 'bad' };
}

export function getsLabel(r: NlSubscriberRow): string {
  if (r.status === 'unsubscribed' || r.status === 'suppressed') return '—';
  if (r.weekly == null && r.monthly == null) return '—';
  const w = r.weekly ?? false;
  const m = r.monthly ?? false;
  if (w && m) return 'Weekly + monthly';
  if (w) return 'Weekly';
  if (m) return 'Monthly';
  return 'Nothing';
}

export function isBlocked(r: NlSubscriberRow): boolean {
  return r.status === 'suppressed' || r.blockReason != null;
}

export function weekBars(w: { weekStart: string; n: number }[]): { label: string; n: number; pct: number; current: boolean }[] {
  const max = Math.max(1, ...w.map((x) => x.n));
  return w.map((x, i) => ({
    label: nlYmd(x.weekStart) + (i === w.length - 1 ? ' *' : ''),
    n: x.n,
    pct: x.n ? Math.max(3, Math.round((x.n / max) * 100)) : 0,
    current: i === w.length - 1,
  }));
}

export function issueStatusPill(s: string): { text: string; tone: 'ok' | 'warn' | 'dim' } {
  switch (s) {
    case 'planned': return { text: 'Planned', tone: 'dim' };
    case 'proposed': return { text: 'Picks proposed', tone: 'dim' };
    case 'locked': return { text: 'Locked', tone: 'warn' };
    case 'sending': return { text: 'Sending', tone: 'warn' };
    case 'sent': return { text: 'Sent', tone: 'ok' };
    case 'skipped': return { text: 'Skipped', tone: 'warn' };
    default: return { text: s, tone: 'dim' };
  }
}

export function historyChips(h: NlHistoryIssue): { text: string; tone: '' | 'ok' | 'warn' | 'bad' }[] {
  if (!h.inHorizon) return [{ text: 'Not kept after 90 days', tone: '' }];
  if (!h.outcome) return [{ text: 'No sends', tone: '' }];
  const o = h.outcome;
  const chips: { text: string; tone: '' | 'ok' | 'warn' | 'bad' }[] = [
    { text: `${o.accepted} accepted`, tone: '' },
  ];
  if (o.unknown > 0) chips.push({ text: `${o.unknown} acceptance unknown`, tone: 'warn' });
  chips.push({ text: `${o.failed} failed`, tone: o.failed > 0 ? 'bad' : '' });
  chips.push({ text: `${o.skipped} skipped`, tone: '' });
  if (o.inFlight > 0) chips.push({ text: `${o.inFlight} still sending`, tone: 'warn' });
  const d = h.delivery;
  if (d) {
    if (d.reports === 'none_yet') chips.push({ text: 'No delivery reports yet', tone: '' });
    else {
      chips.push({ text: `${d.delivered} delivered`, tone: 'ok' });
      chips.push({ text: `${d.bounced} bounced`, tone: d.bounced > 0 ? 'bad' : '' });
      chips.push({ text: `${d.complained} ${d.complained === 1 ? 'complaint' : 'complaints'}`, tone: d.complained > 0 ? 'bad' : '' });
    }
  }
  if (h.unsubEstimate) {
    const tail = h.unsubEstimate.untilCode ? `until ${h.unsubEstimate.untilCode}` : 'so far';
    chips.push({ text: `${h.unsubEstimate.n} unsubscribed after (est., ${tail})`, tone: '' });
  }
  return chips;
}

export function skipSentence(reason: string | null): string {
  switch (reason) {
    case 'thin': return 'Skipped: fewer than 3 picks were ready.';
    case 'no_sweep': return 'Skipped because the event sweep was not fresh at the lock.';
    case 'owner_skip': return 'Skipped by the owner.';
    case 'send_off': return 'Skipped: sending was off at send time.';
    case 'late': return "Skipped: it wasn't sent before its cutoff.";
    case 'owner_not_ok': return "Skipped: the picks weren't approved in time.";
    case 'content_gate': return 'Skipped: the content check stopped the email.';
    case 'no_audience': return 'Skipped: no eligible recipients.';
    case 'none_delivered': return 'Skipped: Resend accepted none of the sends.';
    default: return 'Skipped.';
  }
}

export function alertLabel(kind: string): string {
  const map: Record<string, string> = {
    no_sweep: 'Issue skipped: no fresh sweep',
    issue_done: 'Issue finished',
    issue_error: 'Issue step failed',
    complaints_warn: 'Complaint rate warning',
    complaints_stop: 'Sending stopped: complaint rate',
    budget: 'Email budget warning',
    budget_month: 'Email budget warning',
    budget_error: 'Background step failed',
    plan_error: 'Background step failed',
    close_error: 'Background step failed',
    provider_backlog: 'Delivery reports backed up',
    retention_failed: 'Clean-up failed',
    send_config: 'Sender setup problem',
    gate_hash: 'Content check mismatch',
    limits_unreadable: 'Settings unreadable',
    supabase_pro: '250 active readers',
  };
  return map[kind] ?? 'Other alert';
}

export function alertDetail(a: NlAlert): string {
  const { kind, key, detail } = a;
  if ((kind === 'budget' || kind === 'budget_month') && typeof detail.demand === 'number' && typeof detail.limit === 'number') {
    const datePart = key.startsWith('budget_month:') ? key.slice('budget_month:'.length) : key.startsWith('budget:') ? key.slice('budget:'.length) : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return `Projected ${detail.demand} of ${detail.limit} emails for ${nlYmd(datePart)}`;
    if (/^\d{4}-\d{2}$/.test(datePart)) {
      const [y, m] = datePart.split('-').map(Number);
      const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      return `Projected ${detail.demand} of ${detail.limit} emails for ${months[m - 1]} ${y}`;
    }
  }
  const pairs = Object.entries(detail).map(([k, v]) => `${k} ${v}`);
  return pairs.length ? pairs.join(' · ') : key;
}

export function cleanupState(
  retentionDay: string | null, issuesRetentionDay: string | null, todayYmd: string,
): { tone: 'green' | 'amber' | 'red'; text: string } {
  if (!retentionDay && !issuesRetentionDay) return { tone: 'amber', text: "hasn't run yet" };
  if (!retentionDay) return { tone: 'amber', text: "Sender clean-up hasn't run yet" };
  if (!issuesRetentionDay) return { tone: 'amber', text: "Issue clean-up hasn't run yet" };
  const older = retentionDay < issuesRetentionDay ? retentionDay : issuesRetentionDay;
  const y = addDaysYmd(todayYmd, -1);
  if (older === todayYmd) return { tone: 'green', text: 'ran today' };
  if (older === y) return { tone: 'green', text: 'ran yesterday' };
  return { tone: 'red', text: `last ran ${nlYmd(older)}` };
}

export function senderState(leaseUntil: string | null, nowMs: number): { tone: 'green' | 'amber'; text: string; fine: string } {
  if (leaseUntil && Date.parse(leaseUntil) > nowMs) {
    return { tone: 'amber', text: 'working', fine: `Holding a send lease until ${nlClock(leaseUntil)}.` };
  }
  return { tone: 'green', text: 'idle', fine: 'Not holding a send lease' };
}

export function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}