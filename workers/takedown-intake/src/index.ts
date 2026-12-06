// Takedown intake Worker (#193, Spec_Takedown_Autopilot §I1, §P-1).
// takedown@ mail: forward to the owner first, then drop a capped copy in a staff-only KV inbox.
// No secrets, no parsing, no replies, no fetches.

interface EmailMessageLike {
  readonly from: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  forward(to: string): Promise<unknown>;
}

interface KvLike {
  put(
    key: string,
    value: Uint8Array,
    opts: { expirationTtl?: number; metadata?: Record<string, unknown> },
  ): Promise<unknown>;
}

interface Env {
  INBOX: KvLike;
  FORWARD_TO: string;
  MAX_BYTES: string;
  TTL_DAYS: string;
}

// T0 finding: a forward failure is rethrown so the sender's server retries (setReject is permanent).
export const FORWARD_FAIL: 'rethrow' | 'reject' = 'rethrow';

const pad = (n: number, w: number): string => String(n).padStart(w, '0');

/** `m-<YYYYMMDD>T<HHMMSSmmm>Z-<16 hex>`; sorts by receipt time. */
export function makeKey(now: Date, rand: Uint8Array): string {
  const date = `${pad(now.getUTCFullYear(), 4)}${pad(now.getUTCMonth() + 1, 2)}${pad(now.getUTCDate(), 2)}`;
  const time = `${pad(now.getUTCHours(), 2)}${pad(now.getUTCMinutes(), 2)}${pad(now.getUTCSeconds(), 2)}${pad(now.getUTCMilliseconds(), 3)}`;
  const hex = Array.from(rand.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
  return `m-${date}T${time}Z-${hex}`;
}

/** Reads at most `max` bytes; `truncated` is true only when more bytes existed beyond the cap. */
export async function readCapped(
  stream: ReadableStream<Uint8Array>,
  max: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = stream.getReader();
  const out = new Uint8Array(max);
  let n = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const room = max - n;
      if (value.byteLength > room) {
        out.set(value.subarray(0, room), n);
        n += room;
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      out.set(value, n);
      n += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return { bytes: out.slice(0, n), truncated };
}

const worker = {
  async email(message: EmailMessageLike, env: Env): Promise<void> {
    await message.forward(env.FORWARD_TO); // a throw propagates (FORWARD_FAIL = 'rethrow')
    const key = makeKey(new Date(), crypto.getRandomValues(new Uint8Array(8)));
    try {
      const { bytes, truncated } = await readCapped(message.raw, Number(env.MAX_BYTES) || 262144);
      await env.INBOX.put(key, bytes, {
        expirationTtl: (Number(env.TTL_DAYS) || 14) * 86400,
        metadata: { v: 1, from: String(message.from ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 320), size: message.rawSize, trunc: truncated },
      });
    } catch (e) {
      console.log(JSON.stringify({ evt: 'kv_put_failed', key, code: String((e as Error)?.name ?? 'Error').slice(0, 40) }));
    }
  },
};

export default worker;
