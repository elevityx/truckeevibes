// Resend error capture (owner rehearsal 2026-12-10: a 422 left only `http_422`). Resend answers errors as
// {"statusCode","name","message"}. The stored code gains the `name` (a short identifier that fits the [a-z0-9_]{1,40}
// columns); the free-text `message` goes only to the function log, capped, with every email address replaced by <addr>.

const MAX_BODY = 4096;
const MAX_MSG = 200;
const EMAIL_RE = /[^\s<>"'`(),;:]+@[^\s<>"'`(),;:]+/g;

export function redactProviderMessage(s: string): string {
  const flat = s.replace(EMAIL_RE, '<addr>').replace(/\s+/g, ' ').trim();
  return flat.length > MAX_MSG ? flat.slice(0, MAX_MSG - 1) + '…' : flat;
}

function nameCode(name: unknown): string {
  if (typeof name !== 'string') return '';
  return name.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
}

/** Reads a non-2xx Resend response once: `http_<status>[_<name>]` (max 40 chars) plus a redacted message. */
export async function providerErrorOf(res: Response): Promise<{ code: string; name: string | null; message: string | null }> {
  let name: string | null = null;
  let message: string | null = null;
  try {
    const raw = (await res.text()).slice(0, MAX_BODY);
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
