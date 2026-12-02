// AC-N1-30 nlToken vectors (fixed ring, nowS = 1796000000).
import { assertEquals } from '@std/assert';

const NOW_S = 1796000000;
const PID = '00000000-0000-4000-8000-000000000001';
const NONCE = '00000000-0000-4000-8000-000000000002';

function b64(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes));
}

const RING = {
  current: 'k2',
  keys: {
    k1: Uint8Array.from(atob(b64(Array.from({ length: 32 }, (_, i) => i + 1))), (c) => c.charCodeAt(0)),
    k2: Uint8Array.from(atob(b64(Array.from({ length: 32 }, (_, i) => 64 + i))), (c) => c.charCodeAt(0)),
  },
};

async function load() {
  return await import('./nlToken.ts');
}

Deno.test('AC-N1-30 round trip per purpose', async () => {
  const { signNl, verifyNl } = await load();
  for (const purpose of ['prefs', 'unsub', 'undo'] as const) {
  const exp = purpose === 'unsub' ? 0 : NOW_S + 86400;
  const c = { publicId: PID, version: 1, purpose, kid: 'k2', exp, ...(purpose === 'undo' ? { nonce: NONCE } : {}) };
    const tok = await signNl(RING, c);
    const v = await verifyNl(RING, tok, NOW_S);
    assertEquals(v.ok, true);
    if (v.ok) assertEquals(v.c.purpose, purpose);
  }
});

Deno.test('AC-N1-30 bad_sig, expired, malformed, unknown_kid, allowExpired', async () => {
  const { signNl, verifyNl } = await load();
  const prefs = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp: NOW_S + 100 });
  const parts = prefs.split('.');
  const sig = parts[parts.length - 1];
  const badSig = sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A');
  parts[parts.length - 1] = badSig;
  const flipped = await verifyNl(RING, parts.join('.'), NOW_S);
  assertEquals(flipped.ok, false);
  if (!flipped.ok) assertEquals(flipped.code, 'bad_sig');

  const atExp = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp: NOW_S });
  assertEquals((await verifyNl(RING, atExp, NOW_S)).code, 'expired');
  assertEquals((await verifyNl(RING, atExp, NOW_S + 1)).ok, true);

  const badUnsub = await signNl(RING, { publicId: PID, version: 1, purpose: 'unsub', kid: 'k2', exp: 1 });
  assertEquals((await verifyNl(RING, badUnsub, NOW_S)).code, 'malformed');

  const withNonce = await signNl(RING, { publicId: PID, version: 1, purpose: 'undo', kid: 'k2', exp: NOW_S + 100, nonce: NONCE });
  const undoParts = withNonce.split('.');
  const undoNoNonce = [...undoParts.slice(0, 6), undoParts[undoParts.length - 1]].join('.');
  assertEquals((await verifyNl(RING, undoNoNonce, NOW_S)).code, 'malformed');

  const oldKid = await signNl(RING, { publicId: PID, version: 2, purpose: 'prefs', kid: 'k1', exp: NOW_S + 100 });
  assertEquals((await verifyNl(RING, oldKid, NOW_S)).ok, true);

  const k9 = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k9', exp: NOW_S + 100 });
  assertEquals((await verifyNl(RING, k9, NOW_S)).code, 'unknown_kid');

  const expiredPrefs = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp: NOW_S - 1 });
  assertEquals((await verifyNl(RING, expiredPrefs, NOW_S, { allowExpired: true })).ok, true);
  const tampered = expiredPrefs.slice(0, -2) + 'xx';
  assertEquals((await verifyNl(RING, tampered, NOW_S, { allowExpired: true })).code, 'bad_sig');

  assertEquals((await verifyNl(RING, 'x'.repeat(201), NOW_S)).code, 'malformed');
  const v01 = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp: NOW_S + 100 });
  const v01mal = v01.replace('.1.', '.01.');
  assertEquals((await verifyNl(RING, v01mal, NOW_S)).code, 'malformed');
});