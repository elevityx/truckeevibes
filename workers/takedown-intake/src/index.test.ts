// AC-T1-01 (Spec_Takedown_Autopilot §I1, §P-1). Failing-first: ./index.ts does not exist yet.
// The worker is driven with fake message / KV objects that write into one shared call log.
import { afterEach, describe, expect, it, vi } from 'vitest';

type Log = string[];
interface PutCall { key: string; value: Uint8Array; opts: { expirationTtl?: number; metadata?: Record<string, unknown> } }

const OWNER = 'owner@example.test';
const SENDER = 'sender-secret@example.org';

function streamOf(total: number, log: Log, chunk = 65536): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (sent === 0) log.push('raw:read');
      if (sent >= total) { ctrl.close(); return; }
      const n = Math.min(chunk, total - sent);
      ctrl.enqueue(new Uint8Array(n).fill(0x61 + (sent % 7)));
      sent += n;
    },
  }, { highWaterMark: 0 });
}

function setup(opts: { size?: number; forwardThrows?: Error; putThrows?: Error; from?: string } = {}) {
  const log: Log = [];
  const puts: PutCall[] = [];
  const size = opts.size ?? 1000;
  const message = {
    from: opts.from ?? SENDER,
    to: 'takedown@truckeevibes.com',
    raw: streamOf(size, log),
    rawSize: size,
    headers: new Headers({ subject: 'secret subject line' }),
    forward: async (to: string) => {
      log.push(`forward:${to}`);
      if (opts.forwardThrows) throw opts.forwardThrows;
    },
    setReject: (r: string) => { log.push(`setReject:${r}`); },
    reply: async () => { log.push('reply'); },
  };
  const env = {
    FORWARD_TO: OWNER,
    MAX_BYTES: '262144',
    TTL_DAYS: '14',
    INBOX: {
      put: async (key: string, value: Uint8Array, o: PutCall['opts']) => {
        log.push(`kv:put:${key}`);
        if (opts.putThrows) throw opts.putThrows;
        puts.push({ key, value, opts: o });
      },
      get: async (key: string) => { log.push(`kv:get:${key}`); return null; },
      delete: async (key: string) => { log.push(`kv:delete:${key}`); },
      list: async () => { log.push('kv:list'); return { keys: [] }; },
    },
  };
  return { log, puts, message, env };
}

async function load() {
  return await import('./index');
}

afterEach(() => { vi.restoreAllMocks(); });

describe('AC-T1-01 worker email()', () => {
  it('forwards to FORWARD_TO before any KV call, then stores once', async () => {
    const m = await load();
    const s = setup();
    await m.default.email(s.message, s.env);
    const fwd = s.log.indexOf(`forward:${OWNER}`);
    const firstKv = s.log.findIndex((l) => l.startsWith('kv:'));
    expect(fwd).toBe(0);
    expect(firstKv).toBeGreaterThan(fwd);
    expect(s.log.filter((l) => l.startsWith('kv:'))).toEqual([`kv:put:${s.puts[0].key}`]);
    expect(s.log.filter((l) => l === 'reply' || l.startsWith('setReject'))).toEqual([]);
  });

  it('rethrows a forward failure, makes no KV call at all, and does not read the raw stream', async () => {
    const m = await load();
    const boom = new Error('forward refused');
    const s = setup({ forwardThrows: boom });
    await expect(m.default.email(s.message, s.env)).rejects.toBe(boom);
    expect(s.log).toEqual([`forward:${OWNER}`]);
    expect(s.puts).toEqual([]);
  });

  it('a KV put failure resolves and logs exactly one {evt,key,code} line with no address or header text', async () => {
    const m = await load();
    const err = Object.assign(new Error(`KV down for ${SENDER} subject secret subject line`), { name: 'KvBoom' });
    const s = setup({ putThrows: err });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(m.default.email(s.message, s.env)).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0][0]);
    const parsed = JSON.parse(line);
    const attempted = s.log.find((l) => l.startsWith('kv:put:'))!.slice('kv:put:'.length);
    expect(parsed).toEqual({ evt: 'kv_put_failed', key: attempted, code: 'KvBoom' });
    for (const secret of [SENDER, 'secret subject line', OWNER, 'example.org']) expect(line).not.toContain(secret);
    expect(spy.mock.calls[0]).toHaveLength(1);
  });

  it('truncates the error name to 40 characters in the log code', async () => {
    const m = await load();
    const err = Object.assign(new Error('x'), { name: 'N'.repeat(80) });
    const s = setup({ putThrows: err });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await m.default.email(s.message, s.env);
    expect(JSON.parse(String(spy.mock.calls[0][0])).code).toBe('N'.repeat(40));
  });

  it('a 300 KB message stores exactly 262144 bytes with trunc true, size = rawSize, ttl 14 days', async () => {
    const m = await load();
    const size = 300 * 1024;
    const s = setup({ size });
    await m.default.email(s.message, s.env);
    expect(s.puts).toHaveLength(1);
    const p = s.puts[0];
    expect(p.value.byteLength).toBe(262144);
    expect(p.opts.expirationTtl).toBe(14 * 86400);
    expect(p.opts.metadata).toEqual({ v: 1, from: SENDER, size, trunc: true });
  });

  it('a small message stores all its bytes with trunc false', async () => {
    const m = await load();
    const s = setup({ size: 1000 });
    await m.default.email(s.message, s.env);
    expect(s.puts[0].value.byteLength).toBe(1000);
    expect(s.puts[0].opts.metadata).toEqual({ v: 1, from: SENDER, size: 1000, trunc: false });
  });

  it('metadata JSON stays <= 1024 bytes even with a 400-char envelope sender (from cut to 320)', async () => {
    const m = await load();
    const long = 'a'.repeat(400) + '@example.org';
    const s = setup({ from: long });
    await m.default.email(s.message, s.env);
    const meta = s.puts[0].opts.metadata as { from: string };
    expect(meta.from).toBe(long.slice(0, 320));
    expect(new TextEncoder().encode(JSON.stringify(s.puts[0].opts.metadata)).byteLength).toBeLessThanOrEqual(1024);
  });

  it('Amendment 2: a multi-byte and control-character envelope sender keeps the metadata JSON <= 1024 bytes (printable ASCII only)', async () => {
    const m = await load();
    const nasty = ('\u00e9\u4e2d\ud83d\ude00\u0000\u001f\u007fa@').repeat(120) + 'example.org';
    const s = setup({ from: nasty });
    await m.default.email(s.message, s.env);
    const meta = s.puts[0].opts.metadata as { from: string };
    expect(meta.from).toMatch(/^[\x20-\x7e]*$/);
    expect(meta.from.length).toBeLessThanOrEqual(320);
    expect(new TextEncoder().encode(JSON.stringify(s.puts[0].opts.metadata)).byteLength).toBeLessThanOrEqual(1024);
  });

  it('the stored key matches the makeKey shape', async () => {
    const m = await load();
    const s = setup();
    await m.default.email(s.message, s.env);
    expect(s.puts[0].key).toMatch(/^m-\d{8}T\d{9}Z-[0-9a-f]{16}$/);
  });

  it('falls back to 262144 bytes and 14 days when MAX_BYTES / TTL_DAYS are not numbers', async () => {
    const m = await load();
    const s = setup({ size: 300 * 1024 });
    s.env.MAX_BYTES = 'nope';
    s.env.TTL_DAYS = '';
    await m.default.email(s.message, s.env);
    expect(s.puts[0].value.byteLength).toBe(262144);
    expect(s.puts[0].opts.expirationTtl).toBe(14 * 86400);
  });
});

describe('AC-T1-01 makeKey', () => {
  it('is exactly m-<YYYYMMDD>T<HHMMSSmmm>Z-<16 hex of the 8 random bytes>', async () => {
    const m = await load();
    const key = m.makeKey(new Date('2026-12-06T13:20:05.007Z'), new Uint8Array([0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef]));
    expect(key).toBe('m-20261206T132005007Z-0123456789abcdef');
    expect(key).toMatch(/^m-\d{8}T\d{9}Z-[0-9a-f]{16}$/);
  });

  it('zero-pads hex bytes and sorts by time', async () => {
    const m = await load();
    const z = new Uint8Array(8);
    const a = m.makeKey(new Date('2026-01-02T03:04:05.000Z'), z);
    const b = m.makeKey(new Date('2026-01-02T03:04:05.001Z'), z);
    expect(a).toBe('m-20260102T030405000Z-0000000000000000');
    expect(a < b).toBe(true);
  });
});

describe('AC-T1-01 readCapped', () => {
  const stream = (...chunks: number[]) => new ReadableStream<Uint8Array>({
    start(c) { chunks.forEach((n, i) => c.enqueue(new Uint8Array(n).fill(i + 1))); c.close(); },
  });

  it('under the cap: all bytes, not truncated', async () => {
    const m = await load();
    const r = await m.readCapped(stream(5, 5), 20);
    expect(r.bytes.byteLength).toBe(10);
    expect(r.truncated).toBe(false);
  });

  it('exactly at the cap: not truncated', async () => {
    const m = await load();
    const r = await m.readCapped(stream(5, 5), 10);
    expect(r.bytes.byteLength).toBe(10);
    expect(r.truncated).toBe(false);
  });

  it('over the cap mid-chunk: first max bytes in order, truncated', async () => {
    const m = await load();
    const r = await m.readCapped(stream(6, 6), 8);
    expect(r.bytes.byteLength).toBe(8);
    expect(Array.from(r.bytes)).toEqual([1, 1, 1, 1, 1, 1, 2, 2]);
    expect(r.truncated).toBe(true);
  });

  it('empty stream: zero bytes, not truncated', async () => {
    const m = await load();
    const r = await m.readCapped(stream(), 8);
    expect(r.bytes.byteLength).toBe(0);
    expect(r.truncated).toBe(false);
  });
});
