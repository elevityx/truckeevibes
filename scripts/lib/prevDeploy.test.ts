import { describe, expect, it } from 'vitest';
import { prevDeploy } from './prevDeploy';

function mockFetch(handlers: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  return ((url: string, init?: RequestInit) => handlers(url, init)) as typeof fetch;
}

describe('AC-SEO-S2-02 prevDeploy', () => {
  it('http:// origin → not_https', async () => {
    expect(await prevDeploy('http://truckeevibes.com', mockFetch(() => new Response('{}')))).toEqual({
      ok: false,
      reason: 'not_https',
    });
  });

  it('301 → redirect', async () => {
    const r = await prevDeploy(
      'https://truckeevibes.com',
      mockFetch(() => new Response('', { status: 301 })),
    );
    expect(r).toEqual({ ok: false, reason: 'redirect' });
  });

  it('404 → http_404', async () => {
    const r = await prevDeploy(
      'https://truckeevibes.com',
      mockFetch(() => new Response('', { status: 404 })),
    );
    expect(r).toEqual({ ok: false, reason: 'http_404' });
  });

  it('1,025-byte body → too_large', async () => {
    const r = await prevDeploy(
      'https://truckeevibes.com',
      mockFetch(() => new Response('x'.repeat(1025))),
    );
    expect(r).toEqual({ ok: false, reason: 'too_large' });
  });

  it('non-JSON → not_json', async () => {
    const r = await prevDeploy(
      'https://truckeevibes.com',
      mockFetch(() => new Response('not json')),
    );
    expect(r).toEqual({ ok: false, reason: 'not_json' });
  });

  it('extra key → bad_schema', async () => {
    const r = await prevDeploy(
      'https://truckeevibes.com',
      mockFetch(() => new Response(JSON.stringify({ builtAt: '2026-01-01T00:00:00.000Z', eventPages: 1, redirects: 0, x: 1 }))),
    );
    expect(r).toEqual({ ok: false, reason: 'bad_schema' });
  });

  it('non-integer → bad_schema', async () => {
    const r = await prevDeploy(
      'https://truckeevibes.com',
      mockFetch(() => new Response(JSON.stringify({ builtAt: '2026-01-01T00:00:00.000Z', eventPages: 1.5, redirects: 0 }))),
    );
    expect(r).toEqual({ ok: false, reason: 'bad_schema' });
  });

  it('100,001 → bad_schema', async () => {
    const r = await prevDeploy(
      'https://truckeevibes.com',
      mockFetch(() => new Response(JSON.stringify({ builtAt: '2026-01-01T00:00:00.000Z', eventPages: 100001, redirects: 0 }))),
    );
    expect(r).toEqual({ ok: false, reason: 'bad_schema' });
  });

  it('abort → timeout', async () => {
    const r = await prevDeploy('https://truckeevibes.com', async () => {
      throw new DOMException('Aborted', 'AbortError');
    });
    expect(r).toEqual({ ok: false, reason: 'timeout' });
  });

  it('valid → ok with counts', async () => {
    const body = { builtAt: '2026-12-04T18:00:00.000Z', eventPages: 24, redirects: 1 };
    const r = await prevDeploy(
      'https://truckeevibes.com',
      mockFetch(() => new Response(JSON.stringify(body))),
    );
    expect(r).toEqual({ ok: true, info: body });
  });
});