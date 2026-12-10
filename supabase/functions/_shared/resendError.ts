// Resend error capture (owner rehearsal 2026-12-10: a 422 left only `http_422`). Resend answers errors as
// {"statusCode","name","message"}. The stored code gains the `name` (a short identifier that fits the [a-z0-9_]{1,40}
// columns); the free-text `message` goes only to the function log, capped, with every email address, URL, link fragment,
// bearer/API key and long token-like run replaced (review P1). The body is read through a 4 KiB byte cap (review P2).
import { readCappedText } from './readCapped.ts';

const MAX_BODY = 4096;
const MAX_MSG = 200;
const EMAIL_RE = /[^\s<>"'`(),;:]+@[^\s<>"'`(),;:]+/g;

export function redactProviderMessage(s: string): string {
  const flat = s
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>')
    .replace(EMAIL_RE, '<addr>')
    .replace(/(^|\s)\/\S*/g, '$1<path>')
    .replace(/#\S*/g, '<frag>')
    .replace(/\bBearer\s+\S+/gi, 'Bearer <tok>')
    .replace(/\bre_[A-Za-z0-9_]+/g, '<key>')
    .replace(/[A-Za-z0-9_+/=-]{16,}/g, '<tok>')
    .replace(/\s+/g, ' ').trim();
  return flat.length > MAX_MSG ? flat.slice(0, MAX_MSG - 1) + '…' : flat;
}

function nameCode(name: unknown): string {
  if (typeof name !== 'string') return '';
  // Resend error names are snake_case identifiers (validation_error, missing_required_field …); anything else is not echoed.
  return /^[a-z][a-z_]{0,30}$/.test(name) ? name : 'unknown';
}

/** Reads a non-2xx Resend response once: `http_<status>[_<name>]` (max 40 chars) plus a redacted message. */
export async function providerErrorOf(res: Response): Promise<{ code: string; name: string | null; message: string | null }> {
  let name: string | null = null;
  let message: string | null = null;
  try {
    const raw = await readCappedText(res, MAX_BODY);
    if (raw === null) throw new Error('over cap');
    const j = JSON.parse(raw) as { name?: unknown; message?: unknown };
    const n = nameCode(j.name);
    if (n) name = n;
    if (typeof j.message === 'string') message = redactProviderMessage(j.message);
  } catch { /* not JSON or unreadable: status only */ }
  const base = `http_${res.status}`;
  const code = name ? `${base}_${name}`.slice(0, 40).replace(/_+$/, '') : base;
  return { code, name, message };
}

/** One log line per provider error: `provider_error {"status":422,"name":"validation_error","message":"…"}`. */
export function logProviderError(status: number, name: string | null, message: string | null): void {
  console.log(`provider_error ${JSON.stringify({ status, name, message })}`);
}
