// AC-N1-26 / §4.1 sendOnce contract tests.
import { assertEquals } from '@std/assert';

async function load() {
  return await import('./nlSend.ts');
}

const PAYLOAD = '{"to":"a@example.test","from":"TruckeeVibes <notify@example.test>","subject":"Hi","html":"<p>x</p>","text":"x","reply_to":"hello@example.test","tags":[{"name":"nl_ref","value":"ob:00000000-0000-4000-8000-000000000099"}]}';

Deno.test('serializePayload is JSON.stringify once with stable key order in builder', async () => {
  const { serializePayload } = await load();
  const s = serializePayload({
    from: 'TruckeeVibes <notify@example.test>',
    to: 'a@example.test',
    reply_to: 'hello@example.test',
    subject: 'Hi',
    html: '<p>x</p>',
    text: 'x',
    tags: [{ name: 'nl_ref', value: 'ob:00000000-0000-4000-8000-000000000099' }],
  });
  assertEquals(typeof s, 'string');
  assertEquals(JSON.parse(s).to, 'a@example.test');
});

Deno.test('sendOnce posts body = payloadText exactly', async () => {
  const { sendOnce } = await load();
  let body = '';
  const res = await sendOnce('key', 'ob:id', PAYLOAD, {
    fetch: (_u, init) => {
      body = String(init?.body ?? '');
      return Promise.resolve(new Response(JSON.stringify({ id: 're_1' }), { status: 200 }));
    },
  });
  assertEquals(res.ok, true);
  assertEquals(body, PAYLOAD);
});

Deno.test('sendOnce 429 rate_limited with Retry-After', async () => {
  const { sendOnce } = await load();
  const res = await sendOnce('key', 'ob:id', PAYLOAD, {
    fetch: () => Promise.resolve(new Response('', { status: 429, headers: { 'Retry-After': '3' } })),
  });
  assertEquals(res.ok, false);
  if (!res.ok) {
    assertEquals(res.kind, 'rate_limited');
    assertEquals(res.retryAfterS, 3);
  }
});

Deno.test('sendOnce network -> ambiguous', async () => {
  const { sendOnce } = await load();
  const res = await sendOnce('key', 'ob:id', PAYLOAD, { fetch: () => Promise.reject(new Error('net')) });
  assertEquals(res.ok, false);
  if (!res.ok) assertEquals(res.kind, 'ambiguous');
});