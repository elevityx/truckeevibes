// AC-T3-06 (Takedown T3, step 3.3): sendEmail serializes `reply_to` and `tags` only when present; a payload without them is
// byte-identical to what it was before (the existing weekly/daily/heartbeat sends must not change).
import { assertEquals, assertFalse } from '@std/assert';
import { sendEmail, type OutgoingEmail } from './resend.ts';

const BASE: OutgoingEmail = { from: 'A <a@example.test>', to: 'b@example.test', subject: 'S', html: '<p>h</p>', text: 'h' };

function capture() {
  const calls: { url: string; headers: Headers; body: string }[] = [];
  const fetch = (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers), body: String(init?.body) });
    return Promise.resolve(new Response(JSON.stringify({ id: 'em_1' }), { status: 200 }));
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
}

Deno.test('AC-T3-06 without reply_to and tags the body is exactly the previous JSON (no new keys, same key order)', async () => {
  const c = capture();
  const r = await sendEmail('k', 'idem:1', BASE, { fetch: c.fetch });
  assertEquals(r, { ok: true, id: 'em_1' });
  assertEquals(c.calls[0]!.body, JSON.stringify({ from: BASE.from, to: BASE.to, subject: BASE.subject, html: BASE.html, text: BASE.text }));
  assertFalse(c.calls[0]!.body.includes('reply_to'));
  assertFalse(c.calls[0]!.body.includes('tags'));
});

Deno.test('AC-T3-06 the previous body with headers is unchanged too (key order from, to, subject, html, text, headers)', async () => {
  const c = capture();
  await sendEmail('k', 'idem:1b', { ...BASE, headers: { 'Auto-Submitted': 'auto-replied' } }, { fetch: c.fetch });
  assertEquals(c.calls[0]!.body, JSON.stringify({ from: BASE.from, to: BASE.to, subject: BASE.subject, html: BASE.html, text: BASE.text, headers: { 'Auto-Submitted': 'auto-replied' } }));
});

Deno.test('AC-T3-06 reply_to and tags are serialized when present', async () => {
  const c = capture();
  const mail: OutgoingEmail = {
    ...BASE, reply_to: 'takedown@example.test', headers: { 'Auto-Submitted': 'auto-replied' },
    tags: [{ name: 'td_ref', value: '0b9d6a52-2e47-4c1c-9d1f-3f7a5c1b2e10' }],
  };
  await sendEmail('k', 'idem:2', mail, { fetch: c.fetch });
  const body = JSON.parse(c.calls[0]!.body);
  assertEquals(body.reply_to, 'takedown@example.test');
  assertEquals(body.tags, [{ name: 'td_ref', value: '0b9d6a52-2e47-4c1c-9d1f-3f7a5c1b2e10' }]);
  assertEquals(body.headers, { 'Auto-Submitted': 'auto-replied' });
  assertEquals(body.from, BASE.from);
  assertEquals(c.calls[0]!.headers.get('idempotency-key'), 'idem:2');
});

Deno.test('AC-T3-06 only one of them present: only that key is added', async () => {
  const c = capture();
  await sendEmail('k', 'idem:3', { ...BASE, reply_to: 'r@example.test' }, { fetch: c.fetch });
  await sendEmail('k', 'idem:4', { ...BASE, tags: [{ name: 'td_ref', value: 'x' }] }, { fetch: c.fetch });
  const a = JSON.parse(c.calls[0]!.body);
  const b = JSON.parse(c.calls[1]!.body);
  assertEquals(Object.keys(a).sort(), ['from', 'html', 'reply_to', 'subject', 'text', 'to']);
  assertEquals(Object.keys(b).sort(), ['from', 'html', 'subject', 'tags', 'text', 'to']);
});

Deno.test('AC-T3-06 an undefined reply_to or tags is not serialized as null', async () => {
  const c = capture();
  await sendEmail('k', 'idem:5', { ...BASE, reply_to: undefined, tags: undefined }, { fetch: c.fetch });
  assertEquals(c.calls[0]!.body, JSON.stringify({ from: BASE.from, to: BASE.to, subject: BASE.subject, html: BASE.html, text: BASE.text }));
});
