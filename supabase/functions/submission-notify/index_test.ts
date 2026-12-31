import { assertEquals } from '@std/assert';

type Handle = (req: Request, env: unknown, deps: unknown) => Promise<Response>;

Deno.test('submission-notify uses prepare idempotency key on send', async () => {
  const { handle } = await import('./index.ts');
  const marks: string[] = [];
  let idem = '';
  const outbox = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const sub = '00000000-0000-4000-8000-000000000002';
  const r = await (handle as Handle)(new Request('http://x', {
    method: 'POST',
    headers: { Authorization: 'Bearer cron' },
  }), { cronSecret: 'cron', resendKey: 'rk', from: 'f', to: 'events@truckeevibes.com' }, {
    workerId: sub,
    fetch: (_u: string, init?: RequestInit) => {
      idem = ((init?.headers as Record<string, string>) ?? {})['Idempotency-Key'] ?? '';
      return Promise.resolve(new Response(JSON.stringify({ id: 'mid' }), { status: 200 }));
    },
    log: () => {},
    db: {
      notifyClaim: async () => [{ submission_id: sub, outbox_id: outbox, idempotency_key: `sub:${sub}` }],
      notifyPrepare: async () => ({ go: true, submission_id: sub, idempotency_key: `sub:${sub}:v1` }),
      notifyMailPayload: async () => ({
        submission_id: sub, kind: 'event', title: 'T', organizer: 'O', contact_email: 'c@example.test', summary_lines: [],
      }),
      notifyMark: async (_o: string, _w: string, result: string) => { marks.push(result); },
    },
  });
  assertEquals(r.status, 200);
  assertEquals(idem, `sub:${sub}:v1`);
  assertEquals(marks[0], 'sent');
});