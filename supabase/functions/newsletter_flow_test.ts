// AC-N1-33 confirm-link round trip (subscribe -> outbox -> worker -> manage confirm) and
// AC-X-04 console capture through the production nlLog formatter on real request paths of all four functions.
import { assert, assertEquals } from '@std/assert';
import { handle as subscribe } from './newsletter-subscribe/index.ts';
import { handle as manage } from './newsletter-manage/index.ts';
import { handle as events } from './newsletter-events/index.ts';
import { handle as send } from './newsletter-send/index.ts';
import { log as nlLog } from './_shared/nlLog.ts';
import { verifyNl } from './_shared/nlToken.ts';

const LINE_RE = /^[a-z0-9_]{1,40}( \{("[a-z0-9_]+":[0-9]+,?)*\})?$/;
const SITE = 'https://truckeevibes.com';
const NOW = new Date('2026-12-02T10:00:00Z');
const NOW_S = Math.floor(NOW.getTime() / 1000);
const RING = { current: 'k2', keys: { k2: Uint8Array.from({ length: 32 }, (_, i) => 64 + i) } };
const PID = '00000000-0000-4000-8000-000000000001';
const OUTBOX = '00000000-0000-4000-8000-000000000099';
const CRON = 'cron_fixture_secret_value______';
const MAIL = { siteUrl: SITE, nlFrom: 'TruckeeVibes <picks@mail.truckeevibes.com>', nlReplyTo: 'hello@truckeevibes.com' };
const SUB_ENV = { ...MAIL, turnstileSecret: 'ts_fixture', ring: RING, ipKey: null };
const MAN_ENV = { ...MAIL, ring: RING, ipKey: null };

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (b: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));
const turnstileFetch = (u: string | URL | Request) =>
  Promise.resolve(String(u).includes('turnstile')
    ? new Response(JSON.stringify({ success: true, hostname: 'truckeevibes.com', action: 'subscribe' }))
    : new Response('', { status: 404 }));

/** One fake store shared by the three functions, keyed the way the SQL keys it. */
function store(log: (c: string, n?: Record<string, number>) => void) {
  const s = {
    challenges: new Map<string, { intent: { weekly: boolean; monthly: boolean }; consumed: boolean }>(),
    outbox: new Map<string, { payload: string | null; state: string }>(),
    confirmedIntent: null as null | { weekly: boolean; monthly: boolean },
    sends: [] as { key: string; body: string }[],
    subDeps: {
      now: () => NOW,
      fetch: turnstileFetch as typeof fetch,
      log,
      randomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
      sha256: sha,
      db: {
        subscribe: (_e: string, prefs: Record<string, boolean>, _src: string, _ip: unknown, hash: Uint8Array) => {
          const intent = { weekly: prefs.weekly !== false, monthly: prefs.monthly !== false };
          s.challenges.set(hex(hash), { intent, consumed: false });
          s.outbox.set(OUTBOX, { payload: null, state: 'awaiting_payload' });
          return Promise.resolve({ act: 'confirm', outbox: OUTBOX, masked: 'a•••@example.test', intent: { prefs: intent } });
        },
        outboxFill: (id: string, text: string) => {
          s.outbox.set(id, { payload: text, state: 'queued' });
          return Promise.resolve(true);
        },
      },
    },
    sendDeps: {
      now: () => NOW,
      workerId: '00000000-0000-4000-8000-000000000088',
      log,
      fetch: ((_u: string, init?: RequestInit) => {
        s.sends.push({ key: String(new Headers(init?.headers).get('Idempotency-Key')), body: String(init?.body) });
        return Promise.resolve(new Response('{"id":"re_1"}', { status: 200 }));
      }) as typeof fetch,
      sleep: () => Promise.resolve(),
      db: {
        workerBegin: () => Promise.resolve(true),
        outboxClaim: () => Promise.resolve([...s.outbox].filter(([, r]) => r.state === 'queued').map(([id, r]) => ({ id, payload_text: r.payload! }))),
        prepare: () => Promise.resolve({ go: true }),
        mark: (ref: string, _w: string, result: string) => { s.outbox.get(ref.slice(3))!.state = result; return Promise.resolve(); },
        release: () => Promise.resolve(0),
      },
    },
    manDeps: {
      now: () => NOW,
      log,
      db: {
        confirm: (hash: Uint8Array) => {
          const c = s.challenges.get(hex(hash));
          if (!c || c.consumed) return Promise.resolve({ ok: false, code: 'used' });
          c.consumed = true;
          s.confirmedIntent = c.intent;
          return Promise.resolve({ ok: true, public_id: PID, version: 1 });
        },
      } as Record<string, unknown>,
    },
  };
  return s;
}

const subscribeReq = (body: unknown, origin = SITE) => new Request(`${SITE}/functions/v1/newsletter-subscribe`, {
  method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const sendReq = () => new Request('https://fn.test/send', { method: 'POST', headers: { Authorization: `Bearer ${CRON}` } });
const manageReq = (op: string, auth: string) => new Request(`${SITE}/functions/v1/newsletter-manage`, {
  method: 'POST', headers: { Origin: SITE, Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ op }),
});

Deno.test('AC-N1-33 confirm mail sent by the worker carries #c=<secret>; confirming with it keeps the original intent', async () => {
  const s = store(() => {});
  const intent = { weekly: true, monthly: false };
  const r1 = await subscribe(subscribeReq({ email: 'a@example.test', turnstile: 'tok', source: 'sheet', prefs: intent }), SUB_ENV, s.subDeps as never);
  assertEquals(r1.status, 202);
  await send(sendReq(), { cronSecret: CRON, resendKey: 'rk' }, s.sendDeps as never);
  assertEquals(s.sends.length, 1);
  assertEquals(s.sends[0]!.key, `ob:${OUTBOX}`);
  assertEquals(s.sends[0]!.body, s.outbox.get(OUTBOX)!.payload);
  const mail = JSON.parse(s.sends[0]!.body) as { to: string; text: string };
  assertEquals(mail.to, 'a@example.test');
  const secret = /#c=([A-Za-z0-9_-]+)/.exec(mail.text)?.[1];
  assert(secret, 'confirm link in delivered mail');
  const raw = Uint8Array.from(atob(secret.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (secret.length % 4)) % 4)), (c) => c.charCodeAt(0));
  assert(s.challenges.has(hex(await sha(raw))), 'sha256(secret) = stored secret_hash');

  const r2 = await manage(manageReq('confirm', `Nl c=${secret}`), MAN_ENV, s.manDeps as never);
  assertEquals(r2.status, 200);
  const j = await r2.json() as { ok: boolean; prefs_token: string };
  assertEquals(j.ok, true);
  const v = await verifyNl(RING, j.prefs_token, NOW_S);
  assert(v.ok && v.c.purpose === 'prefs' && v.c.publicId === PID);
  assertEquals(s.confirmedIntent, intent);
  assertEquals(s.outbox.get(OUTBOX)!.state, 'sent');
});

Deno.test('AC-X-04 console output of all four functions on real request paths (production nlLog)', async () => {
  const captured: string[] = [];
  const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const grab = (...a: unknown[]) => { captured.push(a.map(String).join(' ')); };
  console.log = grab; console.info = grab; console.warn = grab; console.error = grab; console.debug = grab;
  try {
    const log = (c: string, n?: Record<string, number>) => nlLog(c, n);
    const s = store(log);
    await subscribe(subscribeReq({ email: 'A@Example.test', turnstile: 'tok', source: 'sheet' }), SUB_ENV, s.subDeps as never);
    await subscribe(subscribeReq({ email: 'a@example.test', turnstile: 'tok', source: 'sheet' }, 'https://evil.test'), SUB_ENV, s.subDeps as never);
    await subscribe(subscribeReq({ email: 'x'.repeat(3000), turnstile: 'tok', source: 'sheet' }), SUB_ENV, s.subDeps as never);
    await send(sendReq(), { cronSecret: CRON, resendKey: 'rk' }, s.sendDeps as never);
    await send(new Request('https://fn.test/send', { method: 'POST', headers: { Authorization: 'Bearer wrong' } }), { cronSecret: CRON, resendKey: 'rk' }, s.sendDeps as never);
    const secret = /#c=([A-Za-z0-9_-]+)/.exec((JSON.parse(s.sends[0]!.body) as { text: string }).text)![1]!;
    await manage(manageReq('confirm', `Nl c=${secret}`), MAN_ENV, s.manDeps as never);
    await manage(manageReq('get_prefs', `Nl c=${secret}`), MAN_ENV, s.manDeps as never);
    await events(new Request('https://fn.test/events', {
      method: 'POST', body: '{"type":"email.sent","data":{"to":"a@example.test"}}',
      headers: { 'svix-id': 'msg_1', 'svix-timestamp': String(NOW_S), 'svix-signature': 'v1,AAAA' },
    }), { webhookSecret: `whsec_${btoa('fixture_webhook_secret_32bytes_xx')}` }, { now: () => NOW, log, db: { providerEvent: () => Promise.resolve('new') } } as never);
  } finally {
    Object.assign(console, orig);
  }
  assert(captured.length >= 6, `captured ${captured.length}`);
  for (const l of captured) {
    assert(LINE_RE.test(l), l);
    assert(!l.includes('@') && !l.includes('http') && !l.includes('v1.'), l);
  }
});
