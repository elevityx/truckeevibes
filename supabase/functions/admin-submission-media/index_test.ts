import { assertEquals } from '@std/assert';

Deno.test('admin-submission-media returns signed urls', async () => {
  const { handle } = await import('./index.ts');
  const req = new Request('https://staging.truckeevibes.com/functions/v1/admin-submission-media', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://staging.truckeevibes.com',
      Authorization: 'Bearer a.b.c',
    },
    body: JSON.stringify({ id: '33333333-3333-4333-8333-333333333333' }),
  });
  const r = await handle(req, {
    fetch: () => Promise.resolve(new Response('true', { status: 200 })),
    log: () => {},
    detail: async () => ({
      media: [{ path: 's/1.png', name: '1.png', type: 'image/png', size: 10 }],
    }),
    sign: async () => 'https://signed.example.test/x',
  }, new Set(['https://staging.truckeevibes.com']));
  assertEquals(r.status, 200);
  const j = await r.json() as { urls: { url: string }[] };
  assertEquals(j.urls[0]?.url, 'https://signed.example.test/x');
});