import { assertEquals } from '@std/assert';

type Handle = (req: Request, env: unknown, deps: unknown) => Promise<Response>;

Deno.test('submission-storage-clean deletes claimed objects', async () => {
  const { handle } = await import('./index.ts');
  const removed: string[] = [];
  const r = await (handle as Handle)(new Request('http://x', {
    method: 'POST',
    headers: { Authorization: 'Bearer sek' },
  }), { cronSecret: 'sek' }, {
    workerId: 'w',
    log: () => {},
    db: {
      sweep: async () => ({ n: 1 }),
      storageClaim: async () => [{ id: 1, bucket: 'submission-uploads', object_path: 'a/b.jpg', reason: 'declined' }],
      storageMark: async () => true,
    },
    storage: {
      from: () => ({
        remove: (paths: string[]) => { removed.push(...paths); return Promise.resolve({ error: null }); },
      }),
    },
  });
  assertEquals(r.status, 200);
  assertEquals(removed, ['a/b.jpg']);
});