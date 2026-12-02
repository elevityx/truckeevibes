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
  parts[parts.length - 1] = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const flipped = await verifyNl(RING, parts.join('.'), NOW_S);
  assertEquals(flipped.ok, false);
  if (!flipped.ok) assertEquals(flipped.code, 'bad_sig');

  const atExp = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp: NOW_S });
  const atExpR = await verifyNl(RING, atExp, NOW_S);
  assertEquals(atExpR.ok, false);
  if (!atExpR.ok) assertEquals(atExpR.code, 'expired');
  const fresh = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp: NOW_S + 2 });
  assertEquals((await verifyNl(RING, fresh, NOW_S + 1)).ok, true);

  const badUnsub = `v1.${PID}.1.unsub.k2.1.${'A'.repeat(20)}`;
  const badUnsubR = await verifyNl(RING, badUnsub, NOW_S);
  assertEquals(badUnsubR.ok, false);
  if (!badUnsubR.ok) assertEquals(badUnsubR.code, 'malformed');

  const withNonce = await signNl(RING, { publicId: PID, version: 1, purpose: 'undo', kid: 'k2', exp: NOW_S + 100, nonce: NONCE });
  const undoParts = withNonce.split('.');
  const undoNoNonce = [...undoParts.slice(0, 6), undoParts[undoParts.length - 1]].join('.');
  const undoR = await verifyNl(RING, undoNoNonce, NOW_S);
  assertEquals(undoR.ok, false);
  if (!undoR.ok) assertEquals(undoR.code, 'malformed');

  const oldKid = await signNl(RING, { publicId: PID, version: 2, purpose: 'prefs', kid: 'k1', exp: NOW_S + 100 });
  assertEquals((await verifyNl(RING, oldKid, NOW_S)).ok, true);

  const k9tok = `v1.${PID}.1.prefs.k9.${NOW_S + 100}.AAAA`;
  const k9r = await verifyNl(RING, k9tok, NOW_S);
  assertEquals(k9r.ok, false);
  if (!k9r.ok) assertEquals(k9r.code, 'unknown_kid');

  const expiredPrefs = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp: NOW_S - 1 });
  assertEquals((await verifyNl(RING, expiredPrefs, NOW_S, { allowExpired: true })).ok, true);
  const tampered = expiredPrefs.slice(0, -2) + 'xx';
  const tamR = await verifyNl(RING, tampered, NOW_S, { allowExpired: true });
  assertEquals(tamR.ok, false);
  if (!tamR.ok) assertEquals(tamR.code, 'bad_sig');

  const longR = await verifyNl(RING, 'x'.repeat(201), NOW_S);
  assertEquals(longR.ok, false);
  if (!longR.ok) assertEquals(longR.code, 'malformed');
  const v01 = await signNl(RING, { publicId: PID, version: 1, purpose: 'prefs', kid: 'k2', exp: NOW_S + 100 });
  const v01mal = v01.replace('.1.', '.01.');
  const v01r = await verifyNl(RING, v01mal, NOW_S);
  assertEquals(v01r.ok, false);
  if (!v01r.ok) assertEquals(v01r.code, 'malformed');

  const bigVer = await signNl(RING, { publicId: PID, version: 1_000_000_000, purpose: 'prefs', kid: 'k2', exp: NOW_S + 100 });
  assertEquals((await verifyNl(RING, bigVer, NOW_S)).ok, true);

  const extraDot = `${prefs}.extra.part`;
  const extraR = await verifyNl(RING, extraDot, NOW_S);
  assertEquals(extraR.ok, false);
  if (!extraR.ok) assertEquals(extraR.code, 'malformed');
});