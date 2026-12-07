// weekly-email: invoked by pg_cron through pg_net with a bearer secret from Vault (spec S1.7). Not a user endpoint.
// Authority: the bearer is compared in constant time to NOTIFY_CRON_SECRET; the service key never leaves function env.
// It calls only svc_weekly_report. The email carries numbers and source names only, every value escaped; the owner
// address lives only in this function's env. Logs carry the kind and status codes only.
// Env: NOTIFY_CRON_SECRET, RESEND_API_KEY, OWNER_EMAIL, NOTIFY_FROM, SITE_URL, SUPABASE_URL (+ the service key).
import { serviceClient, weeklyDb, type AutopilotState, type WeeklyDb, type WeeklyReport } from '../_shared/db.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { json, siteUrl, timingSafeEqual } from '../_shared/http.ts';
import { DAILY_ALLOW, renderMd } from '../_shared/markdown.ts';
import { pacificParts, REGION_TZ } from '../_shared/pacific.ts';
import { sendEmail } from '../_shared/resend.ts';

export interface WeeklyEnv { cronSecret: string; resendKey: string; ownerEmail: string; from: string; siteUrl: string }
export interface WeeklyDeps {
  db: WeeklyDb;
  fetch: typeof fetch;
  now(): Date;
  log(code: string, counts?: Record<string, number>): void;
}

function budgetKey(idem: string): string {
  return `rp:${idem.replace(/[^A-Za-z0-9:_-]/g, '_')}`;
}

async function sendWithBudget(
  deps: WeeklyDeps, env: WeeklyEnv, idem: string, mail: { from: string; to: string; subject: string; html: string; text: string },
  opts?: { preReserved?: boolean },
): Promise<{ ok: boolean; code?: string; ambiguous?: boolean }> {
  if (!opts?.preReserved) {
    const ok = await deps.db.budgetReserve('report', budgetKey(idem));
    if (!ok) return { ok: false, code: 'budget' };
  }
  const sent = await sendEmail(env.resendKey, idem, mail, { fetch: deps.fetch });
  if (!sent.ok) return { ok: false, code: sent.code, ambiguous: sent.ambiguous };
  return { ok: true };
}

export function readEnv(): WeeklyEnv | null {
  const cronSecret = Deno.env.get('NOTIFY_CRON_SECRET');
  const resendKey = Deno.env.get('RESEND_API_KEY');
  const ownerEmail = Deno.env.get('OWNER_EMAIL');
  if (!cronSecret || !resendKey || !ownerEmail) return null;
  return { cronSecret, resendKey, ownerEmail, from: Deno.env.get('NOTIFY_FROM') ?? 'TruckeeVibes <notify@mail.truckeevibes.com>', siteUrl: siteUrl() };
}

/** HTML-escape every dynamic value. Nothing in the email is markup except the fixed template. */
export function text(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : '0');

const DOWN_REASONS = new Set(['no_report', 'failed', 'stuck', 'takedown_stale']);
const DOWN_SUBJECT: Record<string, string> = {
  no_report: 'TruckeeVibes autopilot: no daily report',
  failed: 'TruckeeVibes autopilot: daily report failed',
  stuck: 'TruckeeVibes autopilot: daily report stuck',
  takedown_stale: 'TruckeeVibes: takedown@ mail not checked for 3 hours',
};
const DOWN_BODY: Record<string, string> = {
  no_report: 'The autopilot is enabled but no daily report was queued for today.',
  failed: "Today's daily report failed to send.",
  stuck: "Today's daily report is still queued or sending.",
  takedown_stale: 'The takedown@ mailbox has not been checked successfully for over 3 hours. Every message is in your Gmail, and waits in Cloudflare (kept 14 days) until the autopilot runs again.',
};
const STATUS_CHECK = 'Check: reply `vibes autopilot status` in any chat.';

export function formatAutopilotRow(st: AutopilotState): string {
  if (st.enabled) return st.mode === 'dry_run' ? 'on (dry run)' : 'on (live)';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: REGION_TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(st.changed_at));
  const reason = st.reason?.trim() ? `: ${st.reason.trim()}` : '';
  return `off since ${parts}${reason}`;
}

export function renderAutopilotDown(reason: string): { subject: string; text: string; html: string } {
  const line = DOWN_BODY[reason] ?? '';
  const textBody = `${line}\n\n${STATUS_CHECK}`;
  return {
    subject: DOWN_SUBJECT[reason] ?? 'TruckeeVibes autopilot',
    text: textBody,
    html: `<p>${text(line)}</p><p>${text(STATUS_CHECK)}</p>`,
  };
}

export function renderWeekly(r: WeeklyReport, site: string, autopilot?: string): { subject: string; text: string; html: string } {
  const pct = typeof r.auto_published_share_7d === 'number' ? `${Math.round(r.auto_published_share_7d * 100)}%` : 'n/a';
  const rows: [string, string][] = [
    ['Cards waiting for review', num(r.queue_open)],
    ['Oldest card (hours)', num(r.oldest_card_age_hours)],
    ['Review minutes, 7 days', num(r.review_minutes_7d)],
    ['Decisions, 7 days', num(r.decisions_7d)],
    ['Events published, 7 days', num(r.published_7d)],
    ['Published without a human', pct],
    ['Published by rule (auto / strict)', `${num(r.published_by_rule_7d?.publish)} / ${num(r.published_by_rule_7d?.strict_auto)}`],
    ['Held runs pending', num(r.held_runs_pending)],
    ['Source budget alerts, 7 days', num(r.link_only_by_budget_7d)],
    ['Rejected as out of region, 7 days', num(r.rejected_out_of_region_7d)],
    ['Geocode lookups this month', `${num(r.geocode_month?.units)} of ${num(r.geocode_month?.cap)}`],
  ];
  if (autopilot) rows.push(['Autopilot', autopilot]);
  const lists: [string, string[]][] = [
    ['Cards created by source, 7 days', (r.cards_created_by_source_7d ?? []).map((x) => `${x.source}: ${num(x.n)}`)],
    ['Sources needing attention', (r.broken_sources ?? []).map((x) =>
      `${x.source}: ${x.status ?? 'no run'}, ${num(x.consecutive_failures)} failures, last success ${x.last_success_at ?? 'never'}`)],
    ['Pending events without a card', (r.uncarded_pending ?? []).map((x) => `${x.source}: ${num(x.n)}`)],
    ['Terms due for re-review', (r.terms_recheck_due ?? []).map((x) => `${x.source}: ${x.terms_recheck_at}`)],
  ];
  const textBody = [
    'TruckeeVibes weekly report', '',
    ...rows.map(([k, v]) => `${k}: ${v}`), '',
    ...lists.flatMap(([title, items]) => [`${title}:`, ...(items.length ? items.map((i) => `  - ${i}`) : ['  none']), '']),
    `Admin: ${site}/admin/`,
  ].join('\n');
  const htmlBody = [
    '<h1 style="font-size:18px">TruckeeVibes weekly report</h1>',
    '<table cellpadding="4" style="border-collapse:collapse">',
    ...rows.map(([k, v]) => `<tr><td>${text(k)}</td><td><strong>${text(v)}</strong></td></tr>`),
    '</table>',
    ...lists.map(([title, items]) => `<h2 style="font-size:15px">${text(title)}</h2>` +
      (items.length ? `<ul>${items.map((i) => `<li>${text(i)}</li>`).join('')}</ul>` : '<p>none</p>')),
    `<p><a href="${text(site)}/admin/">Open the admin</a></p>`,
  ].join('\n');
  return { subject: `TruckeeVibes weekly: ${num(r.queue_open)} waiting for review`, text: textBody, html: htmlBody };
}

export function renderHeartbeat(hours: number | null): { subject: string; text: string; html: string } {
  const line = typeof hours === 'number' && Number.isFinite(hours)
    ? `No successful ingest run for ${hours} hours.` : 'No successful ingest run has been recorded.';
  return { subject: 'TruckeeVibes: ingest has stopped', text: line, html: `<p>${text(line)}</p>` };
}

function reportId(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) return null;
  return v;
}

const KINDS = new Set(['weekly', 'heartbeat', 'daily', 'autopilot_down', 'takedown_ack']);

// Takedown T3 (Spec §P-8): the one fixed, neutral note to the person who wrote to takedown@. No event names, no decision, no promise
// beyond the 24 h the site already states. The recipient comes from the claim (never from the request body).
export const ACK_FROM = 'TruckeeVibes <takedown@mail.truckeevibes.com>';
export const ACK_REPLY_TO = 'takedown@truckeevibes.com';
export const ACK_SUBJECT = 'TruckeeVibes: we got your message';
const ACK_LINE_1 = 'We got your message to takedown@truckeevibes.com. We act on requests within 24 hours.';
const ACK_LINE_2 = 'How we list events and handle requests: ';
const ACK_URL = 'https://truckeevibes.com/bot/';
export const ACK_TEXT = `${ACK_LINE_1}\n\n${ACK_LINE_2}${ACK_URL}`;
export const ACK_HTML = `<p>${text(ACK_LINE_1)}</p><p>${text(ACK_LINE_2)}<a href="${text(ACK_URL)}">${text(ACK_URL)}</a></p>`;

export async function handle(req: Request, env: WeeklyEnv | null, deps: WeeklyDeps): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!env) { deps.log('weekly_config'); return json(500, { error: 'unavailable' }); }
  const auth = req.headers.get('authorization') ?? '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!bearer || !timingSafeEqual(bearer, env.cronSecret)) return json(401, { error: 'unauthorized' });

  let payload: { kind?: unknown; report?: unknown; reason?: unknown };
  try { payload = ((await req.json()) as { kind?: unknown; report?: unknown; reason?: unknown } | null) ?? {}; } catch {
    deps.log('weekly_bad_kind');
    return json(400, { error: 'bad_kind' });
  }
  const kind = payload.kind;
  if (typeof kind !== 'string' || !KINDS.has(kind)) { deps.log('weekly-email status=400 bad_kind'); return json(400, { error: 'bad_kind' }); }

  const now = deps.now();

  if (kind === 'daily') {
    const id = reportId(payload.report);
    if (id === null) { deps.log('weekly_bad_report'); return json(400, { error: 'bad_report' }); }
    const idem = `daily:${id}`;
    const reserved = await deps.db.budgetReserve('report', budgetKey(idem));
    if (!reserved) {
      deps.log('weekly_budget', { n: 0 });
      return json(200, { skipped: 'budget', kind });
    }
    let claimed;
    try { claimed = await deps.db.claimReport(id); } catch (e) {
      deps.log('weekly_rpc_fail');
      return json(500, { error: 'unavailable' });
    }
    if (!claimed) { deps.log('weekly_not_queued'); return json(409, { error: 'not_queued' }); }
    const rendered = renderMd(claimed.body_md, DAILY_ALLOW);
    const sent = await sendWithBudget(deps, env, idem, {
      from: env.from, to: env.ownerEmail, subject: claimed.subject, html: rendered.html, text: rendered.text,
    }, { preReserved: true });
    if (!sent.ok && sent.code === 'budget') {
      deps.log('weekly_budget', { n: 0 });
      return json(200, { skipped: 'budget', kind });
    }
    const mark = sent.ok ? { status: 'sent' as const, code: 'ok' } :
      sent.ambiguous ? { status: 'unconfirmed' as const, code: sent.code! } :
        { status: 'failed' as const, code: sent.code ?? 'send_failed' };
    if (!sent.ok) {
      try { await deps.db.markReport(id, mark.status, mark.code); } catch (e) {
        deps.log(`weekly-email kind=daily status=500 code=${(e as { code?: string }).code ?? 'none'}`);
        return json(500, { error: 'unavailable' });
      }
      deps.log(`weekly-email kind=daily status=502 code=${mark.code}`);
      return json(502, { error: 'unavailable' });
    }
    let marked = true;
    try {
      marked = await deps.db.markReport(id, mark.status, mark.code);
    } catch (e) {
      deps.log(`weekly-email kind=daily status=200 sent mark_failed code=${(e as { code?: string }).code ?? 'none'}`);
      return json(200, { sent: true, marked: false, kind });
    }
    if (!marked) {
      deps.log('weekly-email kind=daily status=200 sent mark_failed code=mark_refused');
      return json(200, { sent: true, marked: false, kind });
    }
    deps.log('weekly-email kind=daily status=200 sent');
    return json(200, { sent: true, kind });
  }

  if (kind === 'takedown_ack') {
    const n = reportId(payload.report);
    if (n === null) { deps.log('weekly_bad_report'); return json(400, { error: 'bad_report' }); }
    let c;
    try { c = await deps.db.takedownAckClaim(n); } catch {
      deps.log('weekly-email kind=takedown_ack status=500 code=claim_rpc');
      return json(500, { error: 'unavailable' });
    }
    if (!c) { deps.log('weekly-email kind=takedown_ack status=409 code=not_eligible'); return json(409, { error: 'not_eligible' }); }
    const key = `takedown_ack:${n}`;
    // After the claim the row is `sending`: every outcome below is marked, and a mark that fails is logged by code only.
    const mark = async (status: 'sent' | 'failed' | 'unconfirmed' | 'skip_budget', code: string): Promise<boolean | null> => {
      try { return await deps.db.takedownAckMark(n, status, code); } catch { return null; }
    };
    let reserved: boolean;
    try { reserved = await deps.db.budgetReserve('report', budgetKey(key)); } catch {
      await mark('failed', 'budget_rpc');
      deps.log('weekly-email kind=takedown_ack status=500 code=budget_rpc');
      return json(500, { error: 'unavailable' });
    }
    if (!reserved) {
      await mark('skip_budget', 'budget');
      deps.log('weekly-email kind=takedown_ack status=200 skipped code=budget');
      return json(200, { skipped: 'budget', kind });
    }
    const sent = await sendEmail(env.resendKey, key, {
      from: ACK_FROM, to: c.to, reply_to: ACK_REPLY_TO, subject: ACK_SUBJECT, html: ACK_HTML, text: ACK_TEXT,
      headers: { 'Auto-Submitted': 'auto-replied', ...(c.message_id ? { 'In-Reply-To': c.message_id, 'References': c.message_id } : {}) },
      tags: [{ name: 'td_ref', value: c.ack_ref }],
    }, { fetch: deps.fetch });
    if (!sent.ok) {
      const code = sent.code;
      const marked = await mark(sent.ambiguous ? 'unconfirmed' : 'failed', code);
      deps.log(`weekly-email kind=takedown_ack status=${marked === null ? 500 : 502} code=${code}`);
      return marked === null ? json(500, { error: 'unavailable' }) : json(502, { error: 'unavailable' });
    }
    const marked = await mark('sent', 'ok');
    if (marked !== true) {
      deps.log(`weekly-email kind=takedown_ack status=200 sent mark_failed code=${marked === null ? 'mark_rpc' : 'mark_refused'}`);
      return json(200, { sent: true, marked: false, kind });
    }
    deps.log('weekly-email kind=takedown_ack status=200 sent');
    return json(200, { sent: true, kind });
  }

  if (kind === 'autopilot_down') {
    const reason = typeof payload.reason === 'string' ? payload.reason : '';
    if (!DOWN_REASONS.has(reason)) { deps.log('weekly-email kind=autopilot_down status=400 bad_reason'); return json(400, { error: 'bad_reason' }); }
    const p = pacificParts(now);
    const mail = renderAutopilotDown(reason);
    const downKey = reason === 'takedown_stale'
      ? `autopilot_down:takedown_stale:${p.date}T${String(p.hour).padStart(2, '0')}`
      : `autopilot_down:${p.date}`;
    const sent = await sendWithBudget(deps, env, downKey, {
      from: env.from, to: env.ownerEmail, ...mail,
    });
    if (!sent.ok && sent.code === 'budget') {
      deps.log(`weekly-email kind=autopilot_down status=200 skipped code=budget`);
      return json(200, { skipped: 'budget', kind });
    }
    if (!sent.ok) {
      deps.log(`weekly-email kind=autopilot_down status=502 code=${sent.code}`);
      return json(502, { error: 'unavailable' });
    }
    deps.log('weekly-email kind=autopilot_down status=200 sent');
    return json(200, { sent: true, kind });
  }

  let key: string;
  if (kind === 'weekly') {
    const p = pacificParts(now);
    if (p.weekday !== 'Thu' || p.hour !== 7) { deps.log('weekly-email kind=weekly status=200 not_due'); return json(200, { skipped: 'not_due' }); }
    key = `weekly:${p.date}`;
  } else {
    key = `heartbeat:${now.toISOString().slice(0, 10)}`;
  }

  let report: WeeklyReport;
  try { report = await deps.db.weeklyReport(); } catch (e) {
    deps.log(`weekly-email kind=${kind} status=500 code=${(e as { code?: string }).code ?? 'none'}`);
    return json(500, { error: 'unavailable' });
  }

  let autopilot: string | undefined;
  if (kind === 'weekly') {
    try {
      const st = await deps.db.autopilotState();
      if (st) autopilot = formatAutopilotRow(st);
    } catch { /* omit row */ }
  }

  const mail = kind === 'weekly' ? renderWeekly(report, env.siteUrl, autopilot) : renderHeartbeat(report.heartbeat_hours ?? null);
  const sent = await sendWithBudget(deps, env, key, { from: env.from, to: env.ownerEmail, ...mail });
  if (!sent.ok && sent.code === 'budget') {
    deps.log(`weekly-email kind=${kind} status=200 skipped code=budget`);
    return json(200, { skipped: 'budget', kind });
  }
  if (!sent.ok) {
    deps.log(`weekly-email kind=${kind} status=502 send_failed code=${sent.code}`);
    return json(502, { error: 'unavailable' });
  }
  deps.log(`weekly-email kind=${kind} status=200 sent`);
  return json(200, { sent: true, kind });
}

if (import.meta.main) {
  const env = readEnv();
  const sb = serviceClient(Deno.env.get('SUPABASE_URL') ?? '');
  Deno.serve((req) => {
    if (!sb) { console.error('500 not configured'); return Promise.resolve(json(500, { error: 'unavailable' })); }
    return handle(req, env, { db: weeklyDb(sb), fetch, now: () => new Date(), log: (c, n) => nlLog(c, n) });
  });
}