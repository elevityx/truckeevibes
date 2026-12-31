// What kind of answer a site gave, in a closed vocabulary (V11): never a header value, a URL or any body text.
// Stored with a failed run so a refusal, a site fault and a reader fault can be told apart later.

const TYPES: [RegExp, string][] = [
  [/^text\/calendar\b/i, 'calendar'], [/^(?:text\/html|application\/xhtml\+xml)\b/i, 'html'], [/^application\/(?:[\w.-]+\+)?json\b/i, 'json'],
  [/^(?:text|application)\/(?:[\w.-]+\+)?xml\b/i, 'xml'], [/^text\/plain\b/i, 'text'],
];
const typeOf = (v: string | null) => (v ? (TYPES.find(([re]) => re.test(v.trim()))?.[1] ?? 'other') : 'none');

function bodyKind(body: Uint8Array): string {
  if (body.byteLength === 0) return 'empty';
  const text = new TextDecoder('utf-8').decode(body).trim();
  if (text === '') return 'blank';
  if (/^BEGIN:VCALENDAR\b/i.test(text)) return /END:VCALENDAR$/i.test(text) ? 'ics' : 'ics_cut';
  if (/^[[{]/.test(text)) return 'json';
  if (/^(?:<!--[\s\S]{0,2000}?-->\s*)*<(?:!doctype html|html|head|body|meta|script)\b/i.test(text)) return 'html';
  return 'other';
}

/**
 * A bot challenge, from the vendor's own header or its own challenge-page marker. Cloudflare also puts `challenge-platform` scripts on
 * ordinary pages, so that string is not a marker.
 */
export function challengeOf(headers: Headers, body?: Uint8Array): 'cloudflare' | 'siteground' | undefined {
  if (headers.get('cf-mitigated')?.trim().toLowerCase() === 'challenge') return 'cloudflare';
  if (headers.has('sg-captcha')) return 'siteground';
  if (!body?.byteLength) return undefined;
  const head = new TextDecoder('utf-8').decode(body.subarray(0, 20_000));
  if (/\b_cf_chl_opt\b/.test(head)) return 'cloudflare';
  return head.includes('/.well-known/sgcaptcha/') ? 'siteground' : undefined;
}

/** For example `http_403 type_html body_html challenge_cloudflare`. Without a body the body part is left out. */
export function responseHint(status: number, headers: Headers, body?: Uint8Array): string {
  const challenge = challengeOf(headers, body);
  return [`http_${status}`, `type_${typeOf(headers.get('content-type'))}`, body && `body_${bodyKind(body)}`, challenge && `challenge_${challenge}`]
    .filter(Boolean).join(' ');
}
