import { describe, expect, it } from 'vitest';
import { toRec1ReadDeps } from './rec1Deps';
import type { ManualReadDeps } from './manual-read';

describe('toRec1ReadDeps', () => {
  it('maps curlHttp jar signature and exposes now/sleep', async () => {
    const calls: unknown[] = [];
    const manual: ManualReadDeps = {
      sql: async () => [],
      manualGrant: async () => ({ grant: 'g' }),
      pendingRequests: async () => [],
      curlHttp: (dir, jar, log, maxTime, ua) => {
        calls.push({ dir, jar, maxTime, ua });
        return async () => ({ status: 200, body: '', complete: true, exit: 0, truncated: false });
      },
      submit: async () => ({}),
      recordBlock: async () => {},
      drain: async () => {},
      log: () => {},
    };
    const rec1 = toRec1ReadDeps(manual);
    expect(typeof rec1.now).toBe('function');
    expect(typeof rec1.sleep).toBe('function');
    const http = rec1.curlHttp(true, () => {}, 60, 'ua-test');
    await http({ method: 'GET', url: 'https://secure.rec1.com/x', headers: {} });
    expect(calls[0]).toMatchObject({ jar: true, maxTime: 60, ua: 'ua-test' });
    expect(typeof (calls[0] as { dir: string }).dir).toBe('string');
  });
});