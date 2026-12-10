// Owner rehearsal 2026-12-10: Resend answered 422 to the confirm email. Resend allows only ASCII letters, digits, `_` and `-`
// in tag names and values (https://resend.com/docs/api-reference/emails/send-email, "tags"), and the newsletter tagged every
// email `nl_ref = ob:<uuid>` / `nl:<uuid>`. These tests hold every newsletter payload to Resend's rule, keep the webhook
// mapping back to the database ref, and keep Resend's error name (never its free text) in the stored code.
import { assert, assertEquals, assertFalse } from '@std/assert';
import { buildNlEmail, renderConfirm } from './nlEmail.ts';
import { fillConfirmOutbox } from './nlOutbox.ts';
import { sendOnce } from './nlSend.ts';
import { sendEmail } from './resend.ts';
import { providerErrorOf, redactProviderMessage } from './resendError.ts';
import { validNlRef } from './svixVerify.ts';

const RESEND_TAG = /^[A-Za-z0-9_-]{1,256}$/;
const OB = '0f6b2d3c-1a2b-4c3d-8e4f-5a6b7c8d9e0f';

function assertResendTags(payloadText: string) {
  const p = JSON.parse(payloadText) as { tags?: { name: string; value: string }[] };
  assert(Array.isArray(p.tags) && p.tags.length > 0, 'payload has tags');
  for (const t of p.tags!) {
    assert(RESEND_TAG.test(t.name), `tag name "${t.name}" breaks Resend's rule`);
    assert(RESEND_TAG.test(t.value), `tag value "${t.value}" breaks Resend's rule`);
  }
}

Deno.test('confirm email payload (the real outbox fill) has Resend-valid tags', async () => {
  let stored = '';
  const db = { outboxFill: (_o: string, text: string) => { stored = text; return Promise.resolve(true); } };
  const row = { outbox: OB, masked: 'a•••@example.test', intent: { kind: 'subscribe', prefs: { weekly: true, monthly: true } } };
  await fillConfirmOutbox(
    { siteUrl: 'https://truckeevibes.com', nlFrom: 'TruckeeVibes <picks@mail.truckeevibes.com>', nlReplyTo: 'hello@truckeevibes.com' },
    // deno-lint-ignore no-explicit-any
    {} as any, db, row, new Uint8Array(32), 'a@example.test',
  );
  assertResendTags(stored);
  assertEquals(JSON.parse(stored).tags, [{ name: 'nl_ref', value: `ob_${OB}` }]);
});

Deno.test('issue email payload (nl:<uuid> ref) has Resend-valid tags', () => {
  const r = renderConfirm({ masked: 'a•••@example.test', secretB64: 'x', intent: { weekly: true, monthly: true }, site: 'https://truckeevibes.com' });
  const mail = buildNlEmail(r, 'a@example.test', 'F <f@example.test>', 'r@example.test', `nl:${OB}`);
  assertResendTags(JSON.stringify(mail));
  assertEquals(mail.tags, [{ name: 'nl_ref', value: `nl_${OB}` }]);
});

Deno.test('webhook nl_ref maps the tag form back to the database ref; the old colon form still maps', () => {
  assertEquals(validNlRef(`ob_${OB}`), `ob:${OB}`);
  assertEquals(validNlRef(`nl_${OB}`), `nl:${OB}`);
  assertEquals(validNlRef(`ob:${OB}`), `ob:${OB}`);
  assertEquals(validNlRef(`xx_${OB}`), null);
  assertEquals(validNlRef(`ob_${OB}x`), null);
  assertEquals(validNlRef(`ob-${OB}`), null);
});

const R422 = JSON.stringify({
  statusCode: 422, name: 'validation_error',
  message: 'Tags should only contain ASCII letters, numbers, underscores, or dashes. Rejected for someone@example.test',
});

function capturingLog() {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  return { lines, restore: () => { console.log = orig; } };
}

Deno.test('sendOnce keeps Resend error name in the code and logs the message without any address', async () => {
  const cap = capturingLog();
  try {
    const res = await sendOnce('key', `ob:${OB}`, '{}', { fetch: () => Promise.resolve(new Response(R422, { status: 422 })) });
    assertEquals(res, { ok: false, kind: 'definite', code: 'http_422_validation_error' });
  } finally { cap.restore(); }
  const line = cap.lines.find((l) => l.startsWith('provider_error '));
  assert(line, 'one provider_error line');
  const j = JSON.parse(line!.slice('provider_error '.length));
  assertEquals(j.status, 422);
  assertEquals(j.name, 'validation_error');
  assert(String(j.message).startsWith('Tags should only contain'));
  assertFalse(line!.includes('someone@example.test'));
  assert(line!.includes('<addr>'));
});

Deno.test('sendOnce 5xx stays ambiguous with the name; 429 keeps http_429; a non-JSON body keeps http_<status>', async () => {
  const cap = capturingLog();
  try {
    const a = await sendOnce('k', `ob:${OB}`, '{}', { fetch: () => Promise.resolve(new Response('{"name":"internal_server_error","message":"x"}', { status: 500 })) });
    assertEquals(a, { ok: false, kind: 'ambiguous', code: 'http_500_internal_server_error' });
    const b = await sendOnce('k', `ob:${OB}`, '{}', { fetch: () => Promise.resolve(new Response('{"name":"rate_limit_exceeded"}', { status: 429, headers: { 'Retry-After': '3' } })) });
    assertEquals(b, { ok: false, kind: 'rate_limited', code: 'http_429', retryAfterS: 3 });
    const c = await sendOnce('k', `ob:${OB}`, '{}', { fetch: () => Promise.resolve(new Response('<html>', { status: 403 })) });
    assertEquals(c, { ok: false, kind: 'definite', code: 'http_403' });
  } finally { cap.restore(); }
});

Deno.test('sendEmail (daily email, takedown note) keeps the Resend error name too', async () => {
  const cap = capturingLog();
  try {
    const body = JSON.stringify({ statusCode: 403, name: 'validation_error', message: 'The mail.truckeevibes.com domain is not verified.' });
    const r = await sendEmail('k', 'td:1', { from: 'A <a@example.test>', to: 'b@example.test', subject: 'S', html: 'h', text: 'h' },
      { fetch: () => Promise.resolve(new Response(body, { status: 403 })) });
    assertEquals(r, { ok: false, code: 'http_403_validation_error' });
  } finally { cap.restore(); }
  assert(cap.lines.some((l) => l.startsWith('provider_error ') && l.includes('not verified')));
});

Deno.test('providerErrorOf: codes fit the 40-char [a-z0-9_] column; messages are capped and redacted', async () => {
  const long = await providerErrorOf(new Response(JSON.stringify({ name: 'Some-Very.Long Name that keeps going and going', message: 'm' }), { status: 422 }));
  assert(/^[a-z0-9_]{1,40}$/.test(long.code), long.code);
  assert(long.code.startsWith('http_422_'));
  const m = redactProviderMessage(`${'x'.repeat(500)} a.b+c@sub.example.test`);
  assert(m.length <= 200);
  assertFalse(redactProviderMessage('to a.b+c@sub.example.test now').includes('@'));
});

Deno.test('review P1: the logged message never carries a URL, link secret, bearer token, API key or long token', () => {
  const m = redactProviderMessage(
    'Bad link https://truckeevibes.com/newsletter/confirm/#c=AbCdEf0123456789xyzXYZ_-abc and /newsletter/manage/#t=tok.part ' +
    'key re_ABCdef1234567890 Authorization: Bearer abc.def.ghi id 0f6b2d3c-1a2b-4c3d-8e4f-5a6b7c8d9e0f blob QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=',
  );
  for (const bad of ['https://', '#c=', '#t=', 'AbCdEf0123456789', 're_ABC', 'abc.def.ghi', '0f6b2d3c', 'QUJDREVG', 'tok.part']) {
    assertFalse(m.includes(bad), `"${bad}" survived: ${m}`);
  }
  assert(m.startsWith('Bad link'));
});

Deno.test('review P1: an unexpected error name is not echoed (only snake_case identifiers)', async () => {
  const r = await providerErrorOf(new Response(JSON.stringify({ name: 'evil@example.test <script>', message: 'm' }), { status: 422 }));
  assertEquals(r.code, 'http_422_unknown');
  assertEquals(r.name, 'unknown');
});

Deno.test('review P2: an error body over 4 KiB is not buffered; status-only code', async () => {
  let pulled = 0;
  const big = new ReadableStream<Uint8Array>({
    pull(c) { pulled++; if (pulled > 1000) { c.close(); return; } c.enqueue(new Uint8Array(1024).fill(97)); },
  });
  const r = await providerErrorOf(new Response(big, { status: 422 }));
  assertEquals(r.code, 'http_422');
  assert(pulled < 20, `read ${pulled} chunks`);
});

Deno.test('a sender domain in the message survives redaction (it is the #218 diagnosis)', () => {
  assertEquals(
    redactProviderMessage('The mail.truckeevibes.com domain is not verified. Please, add and verify your domain.'),
    'The mail.truckeevibes.com domain is not verified. Please, add and verify your domain.',
  );
  assertEquals(
    redactProviderMessage('Tags should only contain ASCII letters, numbers, underscores, or dashes.'),
    'Tags should only contain ASCII letters, numbers, underscores, or dashes.',
  );
});
