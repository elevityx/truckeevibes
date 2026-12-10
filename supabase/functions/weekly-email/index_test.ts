// AC-M1-40 and the S1.7 contract of the `weekly-email` Edge Function handler. Failing-first: ./index.ts does not exist yet.
// Shape (modeled on TL send-digest): handle(req, env, deps) with
//   env  = { cronSecret, resendKey, ownerEmail, from, siteUrl }       (NOTIFY_CRON_SECRET, RESEND_API_KEY, OWNER_EMAIL, NOTIFY_FROM, SITE_URL)
//   deps = { db: { weeklyReport(): Promise<WeeklyReport> }, fetch, now(): Date }
// and Resend is reached through the copied sendEmail(apiKey, idempotencyKey, email, { fetch }), so the test inspects the fetch.
import { assert, assertEquals, assertFalse, assertStringIncludes } from '@std/assert';

// deno-lint-ignore no-explicit-any
type Handle = (req: Request, env: any, deps: any) => Promise<Response>;
async function load(): Promise<Handle> {
  const m = await import('./index.ts');
  return m.handle as Handle;
}

// Secrets built from fragments so no key-shaped literal sits in the file.
const CRON = ['cron', 'bearer', 'fixture', '0123456789'].join('-');
const RESEND = ['re', 'fixture', 'key', 'abcdef'].join('_');
const OWNER = ['owner', 'fixture'].join('.') + '@' + 'example.test';
const ENV = { cronSecret: CRON, resendKey: RESEND, ownerEmail: OWNER, from: 'TruckeeVibes <notify@example.test>', siteUrl: 'https://example.test' };

const REPORT = {
  queue_open: 7341, oldest_card_age_hours: 12.5,
  cards_created_by_source_7d: [{ source: '<script>x</script>', n: 4 }, { source: 'Alibi Ale Works', n: 2 }],
  review_minutes_7d: 42.5, decisions_7d: 9, published_7d: 30, auto_published_share_7d: 0.8,
  broken_sources: [{ source: '<script>x</script>', status: 'http_error', consecutive_failures: 3, last_success_at: '2026-11-01T00:00:00Z' }],
  held_runs_pending: 1, link_only_by_budget_7d: 0, uncarded_pending: [], rejected_out_of_region_7d: 2,
  published_by_rule_7d: { publish: 20, strict_auto: 10 }, terms_recheck_due: [], geocode_month: { units: 12, cap: 300 }, heartbeat_hours: 40,
};

interface Sent { url: string; headers: Headers; body: { from: string; to: string | string[]; subject: string; html: string; text: string } }
function fake(opts: { now: string; resendStatus?: number }) {
  const sent: Sent[] = [];
  const logs: string[] = [];
  const calls: string[] = [];
  const deps = {
    db: {
      weeklyReport: () => { calls.push('report'); return Promise.resolve(REPORT); },
      budgetReserve: () => Promise.resolve(true),
    },
    fetch: (url: string | URL | Request, init?: RequestInit) => {
      const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      sent.push({ url: u, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
      return Promise.resolve(new Response(JSON.stringify({ id: 'em_1' }), { status: opts.resendStatus ?? 200 }));
    },
    now: () => new Date(opts.now),
    log: (c: string, n?: Record<string, number>) => logs.push(n ? `${c} ${JSON.stringify(n)}` : c),
  };
  return { sent, logs, calls, deps };
}
const post = (body: unknown, bearer: string | null = CRON) =>
  new Request('https://fn.test/weekly-email', {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: bearer === null ? {} : { Authorization: `Bearer ${bearer}` },
  });

// 2026-11-05 is a Thursday. 15:07Z = 07:07 PST; 14:07Z = 06:07 PST. 2026-10-15 is a Thursday: 14:07Z = 07:07 PDT.
const THU_0707_PST = '2026-11-05T15:07:00Z';

Deno.test('AC-M1-40 a wrong or missing bearer -> 401 and nothing is read or sent', async () => {
  const handle = await load();
  for (const b of ['wrong-bearer', '', null]) {
    const f = fake({ now: THU_0707_PST });
    const res = await handle(post({ kind: 'weekly' }, b), ENV, f.deps);
    assertEquals(res.status, 401);
    assertEquals(f.calls, []);
    assertEquals(f.sent.length, 0);
  }
});

Deno.test('S1.7 GET -> 405; missing env -> 500 unavailable', async () => {
  const handle = await load();
  const f = fake({ now: THU_0707_PST });
  assertEquals((await handle(new Request('https://fn.test/weekly-email'), ENV, f.deps)).status, 405);
  const res = await handle(post({ kind: 'weekly' }), null, f.deps);
  assertEquals(res.status, 500);
  assertEquals((await res.json()).error, 'unavailable');
});

Deno.test('AC-M1-40 Wednesday 07:07 Pacific -> 200 not_due, no report read, no send', async () => {
  const handle = await load();
  const f = fake({ now: '2026-11-04T15:07:00Z' });
  const res = await handle(post({ kind: 'weekly' }), ENV, f.deps);
  assertEquals(res.status, 200);
  assertStringIncludes(JSON.stringify(await res.json()), 'not_due');
  assertEquals(f.calls, []);
  assertEquals(f.sent.length, 0);
});

Deno.test('AC-M1-40 the slot guard keeps exactly one of the two cron fires (14:xx and 15:xx UTC) in both PST and PDT', async () => {
  const handle = await load();
  const cases: [string, boolean][] = [
    ['2026-11-05T14:07:00Z', false], // 06:07 PST
    ['2026-11-05T15:07:00Z', true],  // 07:07 PST
    ['2026-10-15T14:07:00Z', true],  // 07:07 PDT
    ['2026-10-15T15:07:00Z', false], // 08:07 PDT
  ];
  for (const [now, due] of cases) {
    const f = fake({ now });
    const res = await handle(post({ kind: 'weekly' }), ENV, f.deps);
    assertEquals(res.status, 200, now);
    assertEquals(f.sent.length, due ? 1 : 0, now);
  }
});

Deno.test('AC-M1-40 Thursday 07:07 Pacific -> exactly one send with Idempotency-Key weekly:<Pacific date>', async () => {
  const handle = await load();
  const f = fake({ now: THU_0707_PST });
  const res = await handle(post({ kind: 'weekly' }), ENV, f.deps);
  assertEquals(res.status, 200);
  assertEquals(f.calls, ['report']);
  assertEquals(f.sent.length, 1);
  const s = f.sent[0];
  assertEquals(s.url, 'https://api.resend.com/emails');
  assertEquals(s.headers.get('Idempotency-Key'), 'weekly:2026-11-05');
  assertEquals(s.headers.get('Authorization'), `Bearer ${RESEND}`);
  assertEquals(s.body.from, ENV.from);
  assert([s.body.to].flat().includes(OWNER));
});

Deno.test('AC-M1-40 the email shows the queue size and review minutes (text and HTML)', async () => {
  const handle = await load();
  const f = fake({ now: THU_0707_PST });
  await handle(post({ kind: 'weekly' }), ENV, f.deps);
  const { text, html } = f.sent[0].body;
  for (const part of [text, html]) {
    assertStringIncludes(part, '7341');
    assertStringIncludes(part, '42.5');
  }
});

Deno.test('AC-M1-40 a source named <script>x</script> appears escaped in the HTML (never raw)', async () => {
  const handle = await load();
  const f = fake({ now: THU_0707_PST });
  await handle(post({ kind: 'weekly' }), ENV, f.deps);
  const { html } = f.sent[0].body;
  assertStringIncludes(html, '&lt;script&gt;x&lt;/script&gt;');
  assertFalse(html.includes('<script'));
  assertFalse(f.sent[0].body.subject.includes('<'));
});

Deno.test('S1.7 a Resend failure -> 502 unavailable; neither the owner address nor the API key reaches the logs or the response', async () => {
  const handle = await load();
  const f = fake({ now: THU_0707_PST, resendStatus: 500 });
  const res = await handle(post({ kind: 'weekly' }), ENV, f.deps);
  assertEquals(res.status, 502);
  const text = await res.text();
  const logged = f.logs.join('\n');
  for (const secret of [OWNER, RESEND, CRON]) {
    assertFalse(text.includes(secret));
    assertFalse(logged.includes(secret));
  }
});

Deno.test('S1.7 heartbeat bypasses the slot guard: one short email naming the hours, key heartbeat:<UTC date>', async () => {
  const handle = await load();
  const f = fake({ now: '2026-11-04T03:30:00Z' }); // a Tuesday night in Pacific, 2026-11-04 UTC
  const res = await handle(post({ kind: 'heartbeat' }), ENV, f.deps);
  assertEquals(res.status, 200);
  assertEquals(f.sent.length, 1);
  assertEquals(f.sent[0].headers.get('Idempotency-Key'), 'heartbeat:2026-11-04');
  assertStringIncludes(f.sent[0].body.text, 'No successful ingest run for 40 hours');
  assert([f.sent[0].body.to].flat().includes(OWNER));
});

Deno.test('S1.7 heartbeat needs the bearer too', async () => {
  const handle = await load();
  const f = fake({ now: THU_0707_PST });
  assertEquals((await handle(post({ kind: 'heartbeat' }, 'nope'), ENV, f.deps)).status, 401);
  assertEquals(f.sent.length, 0);
});

Deno.test('S1.7 an unknown kind, a missing kind or a non-JSON body -> 400', async () => {
  const handle = await load();
  for (const b of [{ kind: 'nope' }, {}, 'not json']) {
    const f = fake({ now: THU_0707_PST });
    const res = await handle(post(b), ENV, f.deps);
    assertEquals(res.status, 400, JSON.stringify(b));
    assertEquals(f.sent.length, 0);
  }
});

type DailyFakeOpts = {
  now?: string;
  report?: number;
  claim?: { subject: string; body_md: string; day: string } | null;
  resendStatus?: number;
  resendThrows?: boolean;
  mark?: (id: number, status: string, code: string) => void | boolean;
  markFalse?: boolean;
  markThrows?: boolean;
  state?: { enabled: boolean; mode: string; reason: string | null; changed_at: string } | null;
  stateThrows?: boolean;
};
function dailyFake(opts?: DailyFakeOpts) {
  const o = opts ?? {};
  const f = fake({ now: o.now ?? THU_0707_PST, resendStatus: o.resendStatus });
  if (o.resendThrows) {
    f.deps.fetch = () => Promise.reject(new Error('timeout'));
  }
  const marks: { id: number; status: string; code: string }[] = [];
  const db = {
    weeklyReport: f.deps.db.weeklyReport,
    budgetReserve: (_cls: string, _key: string) => Promise.resolve(true),
    claimReport: (id: number) => {
      f.calls.push(`claim:${id}`);
      return Promise.resolve(o.claim === undefined ? { subject: 'Subj', body_md: '# hi', day: '2026-11-30' } : o.claim);
    },
    markReport: (id: number, status: string, code: string) => {
      marks.push({ id, status, code });
      if (o.markThrows) return Promise.reject(Object.assign(new Error('db'), { code: '57014' }));
      const extra = o.mark?.(id, status, code);
      if (o.markFalse || extra === false) return Promise.resolve(false);
      return Promise.resolve(true);
    },
    autopilotState: () => {
      f.calls.push('state');
      if (o.stateThrows) return Promise.reject(Object.assign(new Error('db'), { code: '57014' }));
      return Promise.resolve(o.state ?? { enabled: true, mode: 'live', reason: null, changed_at: '2026-11-30T00:00:00Z' });
    },
  };
  return { ...f, db, marks };
}

Deno.test('AC-M2a-01 daily: one claim, one send with Idempotency-Key daily:7, mark sent/ok, 200', async () => {
  const handle = await load();
  const f = dailyFake({ claim: { subject: 'Daily', body_md: '# Report', day: '2026-11-30' } });
  const res = await handle(post({ kind: 'daily', report: 7 }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 200);
  assertEquals(f.calls.filter((c) => c.startsWith('claim:')), ['claim:7']);
  assertEquals(f.sent.length, 1);
  assertEquals(f.sent[0].headers.get('Idempotency-Key'), 'daily:7');
  assertEquals(f.marks, [{ id: 7, status: 'sent', code: 'ok' }]);
});

Deno.test('AC-M2a-02 claim null -> 409; bad report -> 400; Resend outcomes', async () => {
  const handle = await load();
  let f = dailyFake({ claim: null });
  assertEquals((await handle(post({ kind: 'daily', report: 3 }), ENV, { ...f.deps, db: f.db })).status, 409);
  assertEquals(f.sent.length, 0);
  for (const report of [{ report: 0 }, { report: 1.5 }, {}]) {
    f = dailyFake();
    const res = await handle(post({ kind: 'daily', ...report }), ENV, { ...f.deps, db: f.db });
    assertEquals(res.status, 400);
    assertEquals(f.sent.length, 0);
  }
  f = dailyFake({ resendStatus: 500 });
  let res = await handle(post({ kind: 'daily', report: 2 }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 502);
  assertEquals(f.marks[0], { id: 2, status: 'unconfirmed', code: 'http_500' });
  f = dailyFake({ resendStatus: 422 });
  res = await handle(post({ kind: 'daily', report: 2 }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 502);
  assertEquals(f.marks[0], { id: 2, status: 'failed', code: 'http_422' });
});

Deno.test('AC-M2a-03 daily send keeps secrets out of logs and response', async () => {
  const handle = await load();
  const body_md = '# x\n<script>x</script>\nhttps://truckeevibes.com/kids/\nsecret body line';
  const f = dailyFake({ claim: { subject: 'Subj', body_md, day: '2026-11-30' }, resendStatus: 500 });
  const res = await handle(post({ kind: 'daily', report: 9 }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 502);
  const text = await res.text();
  const logged = f.logs.join('\n');
  for (const secret of [OWNER, RESEND, CRON, 'secret body line', body_md]) {
    assertFalse(text.includes(secret));
    assertFalse(logged.includes(secret));
  }
});

Deno.test('AC-M2a-04 autopilot_down fixed subject per reason and Pacific idempotency key', async () => {
  const handle = await load();
  const now = '2026-11-05T15:07:00Z';
  for (const [reason, subject] of [
    ['no_report', 'TruckeeVibes autopilot: no daily report'],
    ['failed', 'TruckeeVibes autopilot: daily report failed'],
    ['stuck', 'TruckeeVibes autopilot: daily report stuck'],
  ] as const) {
    const f = dailyFake({ now });
    const res = await handle(post({ kind: 'autopilot_down', reason }), ENV, { ...f.deps, db: f.db });
    assertEquals(res.status, 200);
    assertEquals(f.sent[0].body.subject, subject);
    assertEquals(f.sent[0].headers.get('Idempotency-Key'), 'autopilot_down:2026-11-05');
    assertStringIncludes(f.sent[0].body.text, 'vibes autopilot status');
  }
  const bad = dailyFake({ now });
  assertEquals((await handle(post({ kind: 'autopilot_down', reason: 'broken' }), ENV, { ...bad.deps, db: bad.db })).status, 400);
  assertEquals(bad.sent.length, 0);
});

Deno.test('AC-M2a-09 Resend timeout -> unconfirmed and 502', async () => {
  const handle = await load();
  const f = dailyFake({ resendThrows: true });
  const res = await handle(post({ kind: 'daily', report: 4 }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 502);
  assertEquals(f.marks[0], { id: 4, status: 'unconfirmed', code: 'network' });
});

Deno.test('AC-M2a-09 daily success with mark false -> 200 sent marked false', async () => {
  const handle = await load();
  const f = dailyFake({ markFalse: true });
  const res = await handle(post({ kind: 'daily', report: 8 }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { sent: true, marked: false, kind: 'daily' });
  assertStringIncludes(f.logs.join('\n'), 'mark_failed');
});

Deno.test('AC-M2a-09 mark throws after Resend ok -> 200 marked false', async () => {
  const handle = await load();
  const f = dailyFake({ markThrows: true });
  const res = await handle(post({ kind: 'daily', report: 8 }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { sent: true, marked: false, kind: 'daily' });
});

Deno.test('AC-M2a-03 autopilot_down success keeps secrets out of logs and response', async () => {
  const handle = await load();
  const f = dailyFake({ now: THU_0707_PST });
  const res = await handle(post({ kind: 'autopilot_down', reason: 'stuck' }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 200);
  const text = await res.text();
  const logged = f.logs.join('\n');
  for (const secret of [OWNER, RESEND, CRON, f.sent[0].body.text, f.sent[0].body.html]) {
    assertFalse(text.includes(secret));
    assertFalse(logged.includes(secret));
  }
});

Deno.test('AC-M2a-03 daily success keeps secrets out of logs and response', async () => {
  const handle = await load();
  const body_md = 'secret success body';
  const f = dailyFake({ claim: { subject: 'Subj', body_md, day: '2026-11-30' } });
  const res = await handle(post({ kind: 'daily', report: 11 }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 200);
  const text = await res.text();
  const logged = f.logs.join('\n');
  for (const secret of [OWNER, RESEND, CRON, body_md]) {
    assertFalse(text.includes(secret));
    assertFalse(logged.includes(secret));
  }
});

Deno.test('AC-M2a-04 weekly adds Autopilot row; still sends when autopilotState fails', async () => {
  const handle = await load();
  const f = dailyFake({ state: { enabled: false, mode: 'dry_run', reason: 'owner', changed_at: '2026-11-01T00:00:00Z' } });
  let res = await handle(post({ kind: 'weekly' }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 200);
  assertStringIncludes(f.sent[0].body.text, 'Autopilot');
  assertStringIncludes(f.sent[0].body.text, 'off since');
  const fail = dailyFake({ stateThrows: true });
  res = await handle(post({ kind: 'weekly' }), ENV, { ...fail.deps, db: fail.db });
  assertEquals(res.status, 200);
  assertEquals(fail.sent.length, 1);
  assertFalse(fail.sent[0].body.text.includes('Autopilot'));
});

Deno.test('AC-N1-39 budget exhausted -> no Resend, code budget in logs', async () => {
  const handle = await load();
  const f = fake({ now: THU_0707_PST });
  f.deps.db = {
    ...f.deps.db,
    budgetReserve: (_cls: string, _key: string) => Promise.resolve(false),
  } as typeof f.deps.db;
  const res = await handle(post({ kind: 'weekly' }), ENV, f.deps);
  assertEquals(res.status, 200);
  assertEquals(f.sent.length, 0);
  assertStringIncludes(f.logs.join('\n'), 'budget');
});

Deno.test('AC-N1-39 daily budget before claim', async () => {
  const handle = await load();
  const order: string[] = [];
  const f = dailyFake({ claim: { subject: 'Daily', body_md: '# x', day: '2026-11-30' } });
  f.db.budgetReserve = () => { order.push('budget'); return Promise.resolve(false); };
  const orig = f.db.claimReport;
  f.db.claimReport = (id: number) => { order.push('claim'); return orig(id); };
  const res = await handle(post({ kind: 'daily', report: 5 }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 200);
  assertStringIncludes(JSON.stringify(await res.json()), 'budget');
  assertEquals(order, ['budget']);
  assertEquals(f.sent.length, 0);
});

Deno.test('AC-N1-39 one reservation per idempotency key when sending', async () => {
  const handle = await load();
  const reserves: string[] = [];
  const f = fake({ now: THU_0707_PST });
  f.deps.db = {
    ...f.deps.db,
    budgetReserve: (_cls: string, key: string) => { reserves.push(key); return Promise.resolve(true); },
  } as typeof f.deps.db;
  await handle(post({ kind: 'weekly' }), ENV, f.deps);
  assertEquals(reserves, ['rp:weekly:2026-11-05']);
  assertEquals(f.sent.length, 1);
});

Deno.test('Coverage Gaps #71 the weekly email names budget alerts, not link-only moves (text and HTML)', async () => {
  const handle = await load();
  const f = fake({ now: THU_0707_PST });
  await handle(post({ kind: 'weekly' }), ENV, f.deps);
  const { text, html } = f.sent[0].body;
  assertStringIncludes(text, 'Source budget alerts, 7 days: 0');
  for (const part of [text, html]) assertFalse(part.includes('link-only by budget'));
});

// ---- Takedown T1 (#193, Spec_Takedown_Autopilot §T1 1.8, AC-T1-09) ----
const TD_SUBJECT = 'TruckeeVibes: takedown@ mail not checked for 3 hours';
const TD_BODY = 'The takedown@ mailbox has not been checked successfully for over 3 hours. Every message is in your Gmail, and waits in Cloudflare (kept 14 days) until the autopilot runs again.';
const TD_STATUS_CHECK = 'Check: reply `vibes autopilot status` in any chat.';
const SUN_1320_PST = '2026-12-06T21:20:00Z'; // 13:20 PST, 2026-12-06

Deno.test('AC-T1-09 takedown_stale at 2026-12-06 13:20 PT: exact subject and text, key autopilot_down:takedown_stale:2026-12-06T13, 200 {sent:true}', async () => {
  const handle = await load();
  const f = dailyFake({ now: SUN_1320_PST });
  const res = await handle(post({ kind: 'autopilot_down', reason: 'takedown_stale' }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { sent: true, kind: 'autopilot_down' });
  assertEquals(f.sent.length, 1);
  const s = f.sent[0];
  assertEquals(s.body.subject, TD_SUBJECT);
  assertEquals(s.body.text, `${TD_BODY}\n\n${TD_STATUS_CHECK}`);
  assertStringIncludes(s.body.html, 'takedown@ mailbox has not been checked successfully for over 3 hours.');
  assertEquals(s.headers.get('Idempotency-Key'), 'autopilot_down:takedown_stale:2026-12-06T13');
  assertEquals(s.body.to, OWNER);
});

Deno.test('AC-T1-09 takedown_stale key pads a single-digit Pacific hour (09:05 PST -> T09) and a new hour is a new key', async () => {
  const handle = await load();
  const keys: string[] = [];
  for (const now of ['2026-12-06T17:05:00Z', '2026-12-06T18:05:00Z']) { // 09:05 and 10:05 PST
    const f = dailyFake({ now });
    const res = await handle(post({ kind: 'autopilot_down', reason: 'takedown_stale' }), ENV, { ...f.deps, db: f.db });
    assertEquals(res.status, 200);
    keys.push(f.sent[0].headers.get('Idempotency-Key') ?? '');
  }
  assertEquals(keys, ['autopilot_down:takedown_stale:2026-12-06T09', 'autopilot_down:takedown_stale:2026-12-06T10']);
});

Deno.test('AC-T1-09 the three old reasons keep the date-only key autopilot_down:<Pacific date> at any hour (no_report sends the same day)', async () => {
  const handle = await load();
  for (const reason of ['no_report', 'failed', 'stuck']) {
    const f = dailyFake({ now: SUN_1320_PST });
    const res = await handle(post({ kind: 'autopilot_down', reason }), ENV, { ...f.deps, db: f.db });
    assertEquals(res.status, 200, reason);
    assertEquals(f.sent.length, 1, reason);
    assertEquals(f.sent[0].headers.get('Idempotency-Key'), 'autopilot_down:2026-12-06', reason);
  }
  // Same day, takedown_stale first: the takedown key never collides with the date-only key.
  const a = dailyFake({ now: SUN_1320_PST });
  await handle(post({ kind: 'autopilot_down', reason: 'takedown_stale' }), ENV, { ...a.deps, db: a.db });
  const b = dailyFake({ now: SUN_1320_PST });
  await handle(post({ kind: 'autopilot_down', reason: 'no_report' }), ENV, { ...b.deps, db: b.db });
  assertEquals(a.sent[0].headers.get('Idempotency-Key') === b.sent[0].headers.get('Idempotency-Key'), false);
});

Deno.test('AC-T1-09 takedown_stale with the budget refused -> 200 {skipped:budget}, no send, no sent flag', async () => {
  const handle = await load();
  const f = dailyFake({ now: SUN_1320_PST });
  const reserves: string[] = [];
  f.db.budgetReserve = (_cls: string, key: string) => { reserves.push(key); return Promise.resolve(false); };
  const res = await handle(post({ kind: 'autopilot_down', reason: 'takedown_stale' }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body, { skipped: 'budget', kind: 'autopilot_down' });
  assertFalse('sent' in body);
  assertEquals(f.sent.length, 0);
  assertEquals(reserves.length, 1);
  assertStringIncludes(f.logs.join('\n'), 'budget');
});

Deno.test('AC-T1-09 reason bogus -> 400, nothing sent; takedown_stale without the bearer -> 401', async () => {
  const handle = await load();
  const f = dailyFake({ now: SUN_1320_PST });
  const res = await handle(post({ kind: 'autopilot_down', reason: 'bogus' }), ENV, { ...f.deps, db: f.db });
  assertEquals(res.status, 400);
  assertEquals((await res.json()).error, 'bad_reason');
  assertEquals(f.sent.length, 0);
  const g = dailyFake({ now: SUN_1320_PST });
  assertEquals((await handle(post({ kind: 'autopilot_down', reason: 'takedown_stale' }, 'nope'), ENV, { ...g.deps, db: g.db })).status, 401);
  assertEquals(g.sent.length, 0);
});

Deno.test('AC-T1-09 takedown_stale keeps the owner address, API key and bearer out of logs and the response', async () => {
  const handle = await load();
  const f = dailyFake({ now: SUN_1320_PST });
  const res = await handle(post({ kind: 'autopilot_down', reason: 'takedown_stale' }), ENV, { ...f.deps, db: f.db });
  const text = await res.text();
  const logged = f.logs.join('\n');
  for (const secret of [OWNER, RESEND, CRON]) {
    assertFalse(text.includes(secret));
    assertFalse(logged.includes(secret));
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// AC-T3-05 (Takedown T3, step 3.5, §P-8): kind takedown_ack. Failing-first: the kind does not exist yet.
// ---------------------------------------------------------------------------------------------------------------------
const TD_TO = ['sender', 'example.org'].join('@');
const TD_REF = '0b9d6a52-2e47-4c1c-9d1f-3f7a5c1b2e10';
const TD_MSGID = '<abc123@example.org>';
const ACK_FROM_X = 'TruckeeVibes <takedown@mail.truckeevibes.com>';
const ACK_SUBJECT_X = 'TruckeeVibes: we got your message';
const ACK_TEXT_X = 'We got your message to takedown@truckeevibes.com. We act on requests within 24 hours.\n\nHow we list events and handle requests: https://truckeevibes.com/bot/';

interface AckSent { url: string; headers: Headers; body: Record<string, unknown> }
function ackFake(opts: { claim?: { to: string; ack_ref: string; message_id: string | null } | null; reserve?: boolean; reserveThrows?: boolean;
  fetchImpl?: () => Promise<Response>; claimThrows?: boolean; now?: string } = {}) {
  const sent: AckSent[] = [];
  const logs: string[] = [];
  const claims: number[] = [];
  const marks: [number, string, string][] = [];
  const reserves: [string, string][] = [];
  const claim = opts.claim === undefined ? { to: TD_TO, ack_ref: TD_REF, message_id: TD_MSGID } : opts.claim;
  const deps = {
    db: {
      weeklyReport: () => Promise.reject(new Error('never')),
      takedownAckClaim: (n: number) => { claims.push(n); return opts.claimThrows ? Promise.reject(new Error('rpc')) : Promise.resolve(claim); },
      takedownAckMark: (n: number, s: string, c: string) => { marks.push([n, s, c]); return Promise.resolve(true); },
      budgetReserve: (k: string, key: string) => {
        reserves.push([k, key]);
        if (opts.reserveThrows) return Promise.reject(new Error('rpc'));
        return Promise.resolve(opts.reserve ?? true);
      },
    },
    fetch: (url: string | URL | Request, init?: RequestInit) => {
      if (opts.fetchImpl) return opts.fetchImpl();
      const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      sent.push({ url: u, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
      return Promise.resolve(new Response(JSON.stringify({ id: 'em_1' }), { status: 200 }));
    },
    now: () => new Date(opts.now ?? '2026-12-07T18:00:00Z'),
    log: (c: string, n?: Record<string, number>) => logs.push(n ? `${c} ${JSON.stringify(n)}` : c),
  };
  return { sent, logs, claims, marks, reserves, deps };
}

Deno.test('AC-T3-05 takedown_ack 7: the Resend body is exactly {from, to, reply_to, subject, html, text, headers, tags}, key takedown_ack:7, mark sent/ok', async () => {
  const handle = await load();
  const f = ackFake();
  const res = await handle(post({ kind: 'takedown_ack', report: 7 }), ENV, f.deps);
  assertEquals(res.status, 200);
  assertEquals((await res.json()).sent, true);
  assertEquals(f.claims, [7]);
  assertEquals(f.sent.length, 1);
  const s = f.sent[0]!;
  assertEquals(s.headers.get('Idempotency-Key'), 'takedown_ack:7');
  assertEquals(Object.keys(s.body).sort(), ['from', 'headers', 'html', 'reply_to', 'subject', 'tags', 'text', 'to']);
  assertEquals(s.body.from, ACK_FROM_X);
  assertEquals(s.body.to, TD_TO);
  assertEquals(s.body.reply_to, 'takedown@truckeevibes.com');
  assertEquals(s.body.subject, ACK_SUBJECT_X);
  assertEquals(s.body.text, ACK_TEXT_X);
  assertEquals(s.body.headers, { 'Auto-Submitted': 'auto-replied', 'In-Reply-To': TD_MSGID, 'References': TD_MSGID });
  assertEquals(s.body.tags, [{ name: 'td_ref', value: TD_REF }]);
  assertEquals(f.marks, [[7, 'sent', 'ok']]);
});

Deno.test('AC-T3-05 / AC-E1-10 the html carries the same two lines escaped, one bot link, branded shell', async () => {
  const handle = await load();
  const f = ackFake();
  await handle(post({ kind: 'takedown_ack', report: 7 }), ENV, f.deps);
  const html = String(f.sent[0]!.body.html);
  assertStringIncludes(html, 'We got your message to takedown@truckeevibes.com. We act on requests within 24 hours.');
  assertStringIncludes(html, 'How we list events and handle requests: ');
  assertEquals(html.split('<a ').length - 1, 1);
  assertStringIncludes(html, 'href="https://truckeevibes.com/bot/"');
  assertStringIncludes(html, 'badge-96.png');
  assertStringIncludes(html, '<span class="wm-v"');
  assertStringIncludes(html, '>Vibes</span>');
  assertStringIncludes(html, '<!doctype html>');
  assertFalse(html.includes('<script'));
  const golden = Deno.readTextFileSync(new URL('../_shared/fixtures/td_ack.html', import.meta.url));
  assertEquals(html, golden);
});

Deno.test('AC-T3-05 a null message_id omits In-Reply-To and References, keeps Auto-Submitted', async () => {
  const handle = await load();
  const f = ackFake({ claim: { to: TD_TO, ack_ref: TD_REF, message_id: null } });
  const res = await handle(post({ kind: 'takedown_ack', report: 7 }), ENV, f.deps);
  assertEquals(res.status, 200);
  assertEquals(f.sent[0]!.body.headers, { 'Auto-Submitted': 'auto-replied' });
});

Deno.test('AC-T3-05 claim null -> 409 not_eligible, nothing reserved, sent or marked', async () => {
  const handle = await load();
  const f = ackFake({ claim: null });
  const res = await handle(post({ kind: 'takedown_ack', report: 7 }), ENV, f.deps);
  assertEquals(res.status, 409);
  assertEquals((await res.json()).error, 'not_eligible');
  assertEquals(f.sent.length, 0);
  assertEquals(f.marks, []);
  assertEquals(f.reserves, []);
});

Deno.test('AC-T3-05 budget RPC fails after claim -> mark failed/budget_rpc, 500 unavailable, no send', async () => {
  const handle = await load();
  const f = ackFake({ reserveThrows: true });
  const res = await handle(post({ kind: 'takedown_ack', report: 7 }), ENV, f.deps);
  assertEquals(res.status, 500);
  assertEquals((await res.json()).error, 'unavailable');
  assertEquals(f.sent.length, 0);
  assertEquals(f.marks, [[7, 'failed', 'budget_rpc']]);
  assertEquals(f.claims, [7]);
});

Deno.test('AC-T3-05 budget refused -> takedownAckMark(7, skip_budget, budget), 200 {skipped:budget}, no send', async () => {
  const handle = await load();
  const f = ackFake({ reserve: false });
  const res = await handle(post({ kind: 'takedown_ack', report: 7 }), ENV, f.deps);
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.skipped, 'budget');
  assertFalse('sent' in body);
  assertEquals(f.sent.length, 0);
  assertEquals(f.marks, [[7, 'skip_budget', 'budget']]);
  assertEquals(f.reserves, [['report', 'rp:takedown_ack:7']]);
});

Deno.test('AC-T3-05 a timeout or network error -> unconfirmed, 502', async () => {
  const handle = await load();
  const f = ackFake({ fetchImpl: () => Promise.reject(new DOMException('timed out', 'TimeoutError')) });
  const res = await handle(post({ kind: 'takedown_ack', report: 7 }), ENV, f.deps);
  assertEquals(res.status, 502);
  assertEquals(f.marks, [[7, 'unconfirmed', 'network']]);
});

Deno.test('AC-T3-05 a Resend 5xx is ambiguous -> unconfirmed, 502', async () => {
  const handle = await load();
  const f = ackFake({ fetchImpl: () => Promise.resolve(new Response('{}', { status: 500 })) });
  const res = await handle(post({ kind: 'takedown_ack', report: 7 }), ENV, f.deps);
  assertEquals(res.status, 502);
  assertEquals(f.marks, [[7, 'unconfirmed', 'http_500']]);
});

Deno.test('AC-T3-05 a Resend 4xx -> failed, 502', async () => {
  const handle = await load();
  const f = ackFake({ fetchImpl: () => Promise.resolve(new Response('{}', { status: 422 })) });
  const res = await handle(post({ kind: 'takedown_ack', report: 7 }), ENV, f.deps);
  assertEquals(res.status, 502);
  assertEquals(f.marks, [[7, 'failed', 'http_422']]);
});

Deno.test('AC-T3-05 a bad report (missing, 0, negative, fractional, string) -> 400 bad_report, nothing claimed', async () => {
  const handle = await load();
  for (const report of [undefined, 0, -3, 1.5, '7', null]) {
    const f = ackFake();
    const res = await handle(post({ kind: 'takedown_ack', report }), ENV, f.deps);
    assertEquals(res.status, 400, String(report));
    assertEquals((await res.json()).error, 'bad_report');
    assertEquals(f.claims, []);
    assertEquals(f.sent.length, 0);
  }
});

Deno.test('AC-T3-05 without the bearer -> 401, nothing claimed; a failing claim RPC -> 500 unavailable', async () => {
  const handle = await load();
  const f = ackFake();
  assertEquals((await handle(post({ kind: 'takedown_ack', report: 7 }, 'nope'), ENV, f.deps)).status, 401);
  assertEquals(f.claims, []);
  const g = ackFake({ claimThrows: true });
  const res = await handle(post({ kind: 'takedown_ack', report: 7 }), ENV, g.deps);
  assertEquals(res.status, 500);
  assertEquals((await res.json()).error, 'unavailable');
  assertEquals(g.sent.length, 0);
});

Deno.test('AC-T3-05 no log line or response holds the address, the ref or the message id (success, budget, failure)', async () => {
  const handle = await load();
  const variants = [ackFake(), ackFake({ reserve: false }), ackFake({ fetchImpl: () => Promise.resolve(new Response('{}', { status: 422 })) }),
    ackFake({ fetchImpl: () => Promise.reject(new Error('boom ' + TD_TO)) }), ackFake({ claim: null })];
  for (const f of variants) {
    const res = await handle(post({ kind: 'takedown_ack', report: 7 }), ENV, f.deps);
    const text = await res.text();
    const logged = f.logs.join('\n');
    for (const secret of [TD_TO, TD_REF, TD_MSGID, 'abc123', OWNER, RESEND, CRON]) {
      assertFalse(text.includes(secret), `response has ${secret}`);
      assertFalse(logged.includes(secret), `log has ${secret}`);
    }
    for (const line of f.logs) assert(/^[a-z0-9_ =:{}",.-]+$/i.test(line), line);
    assert(f.logs.some((l) => l.startsWith('weekly-email kind=takedown_ack status=')), f.logs.join('|'));
  }
});

Deno.test('AC-T3-05 the other kinds keep rejecting takedown_ack payload shapes and the owner address is never the recipient', async () => {
  const handle = await load();
  const f = ackFake();
  await handle(post({ kind: 'takedown_ack', report: 7 }), ENV, f.deps);
  assertEquals(f.sent[0]!.body.to !== OWNER, true);
  const g = ackFake();
  const res = await handle(post({ kind: 'takedown_nope', report: 7 }), ENV, g.deps);
  assertEquals(res.status, 400);
});
