import { assertEquals } from '@std/assert';
import { publishDerivatives, type DecideDeps } from './index.ts';

Deno.test('publishDerivatives publishes zero files when approve_slots is empty', async () => {
  const downloads: string[] = [];
  const storage = {
    from(bucket: string) {
      return {
        download(path: string) {
          downloads.push(`${bucket}:${path}`);
          return Promise.resolve({ data: new Blob([new Uint8Array([0xff, 0xd8, 0xff])]), error: null });
        },
        upload() {
          return Promise.resolve({ error: null });
        },
        remove() {
          return Promise.resolve({ error: null });
        },
      };
    },
  };
  const out = await publishDerivatives(storage as unknown as DecideDeps['storage'], [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', path: 'sub/x.jpg', name: 'x.jpg', slot: 1 },
  ], []);
  assertEquals(out, []);
  assertEquals(downloads.length, 0);
});

Deno.test('publishDerivatives only downloads chosen slots', async () => {
  const downloaded: string[] = [];
  const storage = {
    from(bucket: string) {
      return {
        download(path: string) {
          downloaded.push(`${bucket}:${path}`);
          return Promise.resolve({ data: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]), error: null });
        },
        upload() {
          return Promise.resolve({ error: null });
        },
        remove() {
          return Promise.resolve({ error: null });
        },
      };
    },
  };
  const media = [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', path: 'a.png', name: 'a.png', slot: 1 },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', path: 'b.png', name: 'b.png', slot: 2 },
  ];
  await publishDerivatives(storage as unknown as DecideDeps['storage'], media, [2]);
  assertEquals(downloaded, ['submission-uploads:b.png']);
});

Deno.test('approve handle sends empty media when no slots selected', async () => {
  const { handle } = await import('./index.ts');
  const approveBodies: Record<string, unknown>[] = [];
  const req = new Request('https://staging.truckeevibes.com/functions/v1/admin-submission-decide', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://staging.truckeevibes.com',
      Authorization: 'Bearer a.b.c',
    },
    body: JSON.stringify({
      id: '11111111-1111-4111-8111-111111111111',
      action: 'approve',
      summary: 'A published summary long enough for staff review.',
      approve_slots: [],
      categories: ['music', 'community'],
    }),
  });
  const r = await handle(req, {
    fetch: () => Promise.resolve(new Response('true', { status: 200 })),
    log: () => {},
    db: {
      approve(_id: string, body: Record<string, unknown>) {
        approveBodies.push(body);
        return Promise.resolve({ ok: true, status: 'approved' });
      },
      decline: () => Promise.resolve({ ok: true }),
      stopSeries: () => Promise.resolve({ ok: true }),
      mapCalendar: () => Promise.resolve({ ok: true }),
    } as unknown as DecideDeps['db'],
    storage: {
      from: () => ({
        download: () => Promise.resolve({ data: null, error: null }),
        upload: () => Promise.resolve({ error: null }),
        remove: () => Promise.resolve({ error: null }),
      }),
    } as unknown as DecideDeps['storage'],
    detail: async () => ({
      media: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', path: 'x.jpg', name: 'x.jpg', slot: 1 }],
    }),
  }, 'jwt', new Set(['https://staging.truckeevibes.com']));
  assertEquals(r.status, 200);
  assertEquals(approveBodies[0]?.media, []);
  assertEquals(approveBodies[0]?.categories, ['music', 'community']);
});

Deno.test('stop_series and stop_series_remove differ only in taking down the upcoming dates', async () => {
  const { handle } = await import('./index.ts');
  const calls: unknown[] = [];
  for (const action of ['stop_series', 'stop_series_remove']) {
    const r = await handle(new Request('https://staging.truckeevibes.com/functions/v1/admin-submission-decide', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://staging.truckeevibes.com' },
      body: JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', action }),
    }), {
      log: () => {}, db: { stopSeries: (_id: string, remove: boolean) => { calls.push(remove); return Promise.resolve({ ok: true, status: 'stopped' }); } },
    } as unknown as DecideDeps, 'jwt', new Set(['https://staging.truckeevibes.com']));
    assertEquals(r.status, 200);
  }
  assertEquals(calls, [false, true]);
});
