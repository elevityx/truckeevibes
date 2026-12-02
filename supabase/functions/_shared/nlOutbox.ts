// Shared confirm / already / fresh_link outbox fill (Spec §4.2).
import { buildNlEmail, renderAlready, renderConfirm } from './nlEmail.ts';
import { serializePayload } from './nlSend.ts';
import { PREFS_TTL_S, signNl, type KeyRing } from './nlToken.ts';

export type OutboxDb = { outboxFill(outbox: string, payloadText: string): Promise<boolean> };

export type NlMailEnv = { siteUrl: string; nlFrom: string; nlReplyTo: string };

function b64urlSecret(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function fillConfirmOutbox(
  env: NlMailEnv, ring: KeyRing, db: OutboxDb, row: Record<string, unknown>, secret: Uint8Array<ArrayBuffer>, toEmail: string,
): Promise<void> {
  const outbox = String(row.outbox);
  const intent = (row.intent as { prefs?: { weekly?: boolean; monthly?: boolean } })?.prefs ?? {};
  const rendered = renderConfirm({
    masked: String(row.masked),
    secretB64: b64urlSecret(secret),
    intent: { weekly: intent.weekly !== false, monthly: intent.monthly !== false },
    site: env.siteUrl,
  });
  const mail = buildNlEmail(rendered, toEmail, env.nlFrom, env.nlReplyTo, `ob:${outbox}`);
  await db.outboxFill(outbox, serializePayload(mail));
}

export async function fillAlreadyOutbox(
  env: NlMailEnv, ring: KeyRing, db: OutboxDb, row: Record<string, unknown>, toEmail: string, nowS: number, fresh: boolean,
): Promise<void> {
  const outbox = String(row.outbox);
  const publicId = String(row.public_id);
  const version = Number(row.version);
  const prefsTok = await signNl(ring, { publicId, version, purpose: 'prefs', kid: ring.current, exp: nowS + PREFS_TTL_S });
  const unsubTok = await signNl(ring, { publicId, version, purpose: 'unsub', kid: ring.current, exp: 0 });
  const rendered = renderAlready({ prefsToken: prefsTok, unsubToken: unsubTok, site: env.siteUrl, fresh });
  const mail = buildNlEmail(rendered, toEmail, env.nlFrom, env.nlReplyTo, `ob:${outbox}`);
  await db.outboxFill(outbox, serializePayload(mail));
}