// Transactional newsletter templates (Spec §6.4 N1: confirm, already, fresh_link).

export type Intent = { weekly: boolean; monthly: boolean };
export type Rendered = { subject: string; html: string; text: string; headers: Record<string, string> };

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function intentLabel(i: Intent): string {
  if (i.weekly && i.monthly) return 'Weekly + monthly picks';
  if (i.weekly) return 'Weekly picks';
  if (i.monthly) return 'Monthly picks';
  return 'Email picks';
}

export function renderConfirm(i: { masked: string; secretB64: string; intent: Intent; site: string }): Rendered {
  const site = i.site.replace(/\/+$/, '');
  const link = `${site}/newsletter/confirm/#c=${i.secretB64}`;
  const intro = 'The best events around Truckee and North Lake Tahoe — our best events every Sunday evening, and the month ahead once a month.';
  const html = `<p>Hi ${esc(i.masked)},</p><p>${esc(intro)}</p><p><a href="${esc(link)}">Confirm my email</a></p>` +
    `<p>Didn't ask for this? Ignore this email and you won't hear from us again. The link works for 7 days.</p>`;
  const text = `Hi ${i.masked},\n\n${intro}\n\nConfirm: ${link}\n\nDidn't ask for this? Ignore this email and you won't hear from us again. The link works for 7 days.`;
  return { subject: 'Confirm your TruckeeVibes picks', html, text, headers: {} };
}

export function renderAlready(i: { prefsToken: string; unsubToken: string; site: string; fresh: boolean }): Rendered {
  const site = i.site.replace(/\/+$/, '');
  const prefs = `${site}/newsletter/manage/#t=${encodeURIComponent(i.prefsToken)}`;
  const unsub = `${site}/newsletter/unsubscribed/#t=${encodeURIComponent(i.unsubToken)}`;
  const ttl = 'This link works for 60 days.';
  const html = `<p><a href="${esc(prefs)}">Change what I get</a></p><p><a href="${esc(unsub)}">Unsubscribe</a></p><p>${ttl}</p>`;
  const text = `Change what I get: ${prefs}\nUnsubscribe: ${unsub}\n\n${ttl}`;
  const subject = i.fresh ? 'Your TruckeeVibes email settings' : 'Your TruckeeVibes email settings';
  return { subject, html, text, headers: {} };
}

/** Resend tag values allow only ASCII letters, digits, `_` and `-`: the database ref `ob:<uuid>` / `nl:<uuid>` is tagged
 *  `ob_<uuid>` / `nl_<uuid>` (the Idempotency-Key keeps the colon form). `validNlRef` maps it back for webhooks. */
export function nlRefTag(nlRef: string): string {
  return nlRef.replace(/^(ob|nl):/, '$1_');
}

export function buildNlEmail(
  rendered: Rendered,
  to: string,
  from: string,
  replyTo: string,
  nlRef: string,
): import('./nlSend.ts').NlEmail {
  return {
    from, to, reply_to: replyTo, subject: rendered.subject, html: rendered.html, text: rendered.text,
    headers: rendered.headers, tags: [{ name: 'nl_ref', value: nlRefTag(nlRef) }],
  };
}
// ---- N3 issue templates and the content gate (Spec §6.4, §7.4, §7.5) -------------------------------------------------
// Every value comes from the frozen render view (§7.4); nothing here reads an event. Times are Pacific.

export type IssuePick = {
  event_id: string; letter: string; rank: number; line: string; headline: boolean;
  title: string; slug: string; starts_at: string; start_day: string; all_day: boolean; time_known: boolean;
  venue_name: string | null; area_label: string | null;
  url: string; url_class: 'organizer' | 'ticket' | 'site'; content_class: 'editorial' | 'sponsored';
};
export type IssueView = {
  code: string; kind: 'weekly' | 'monthly'; period_start: string; period_end: string; intro: string | null;
  subject: string; month_label: string | null; postal?: string | null; commercial?: boolean;
  /** The frozen see-all link: <site>/?utm_source=newsletter&utm_medium=email&utm_campaign=<campaign> (Amendment N3a-3). */
  cta_url: string; picks: IssuePick[];
};

/** utm_campaign of an issue: its code without any -R<n> rehearsal suffix (Amendment N3a-3). */
export function nlCampaign(code: string): string {
  return code.replace(/-R[0-9]+$/, '');
}
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign'] as const;

const PT = 'America/Los_Angeles';
const PROMO_RE = /\b(sale|discount|promo ?code|sponsored|buy now|deals?|coupon)\b/i;

/** The TS twin of private.nl_line_ok (shared vectors: supabase/tests/fixtures/nl_line_ok.json). */
export function lineOk(t: unknown): boolean {
  if (typeof t !== 'string') return false;
  const n = [...t].length;
  return n >= 10 && n <= 160 && !/[<>]/.test(t) && !/(https?:\/\/|www\.)/i.test(t) && !PROMO_RE.test(t) && !/% off/i.test(t) &&
    !t.includes('!!') && t !== t.toUpperCase();
}

function escA(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const dayUtc = (d: string) => new Date(`${d}T00:00:00Z`);
function fmtDay(d: string, o: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...o }).format(dayUtc(d));
}
function addDays(d: string, n: number): string {
  return new Date(dayUtc(d).getTime() + n * 86_400_000).toISOString().slice(0, 10);
}
function timeLabel(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: PT, hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const mm = get('minute');
  return `${get('hour')}${mm === '00' ? '' : `:${mm}`} ${get('dayPeriod').toLowerCase()}`;
}
function metaLine(p: IssuePick): string {
  const when = p.all_day ? 'All day' : p.time_known ? timeLabel(p.starts_at) : '';
  const where = p.venue_name ? `${p.venue_name}${p.area_label ? `, ${p.area_label}` : ''}` : (p.area_label ?? '');
  return [when, where].filter((x) => x !== '').join(' · ');
}
const weekdayOf = (p: IssuePick) => fmtDay(p.start_day, { weekday: 'short' }).toUpperCase();
const dayNumOf = (p: IssuePick) => String(Number(p.start_day.slice(8, 10)));
function byStart(a: IssuePick, b: IssuePick): number {
  return a.start_day.localeCompare(b.start_day) || a.starts_at.localeCompare(b.starts_at) || a.letter.localeCompare(b.letter);
}
function isoMonday(d: string): string {
  const dow = dayUtc(d).getUTCDay();          // 0 = Sunday
  return addDays(d, -((dow + 6) % 7));
}
function rangeLabel(a: string, b: string): string {
  const ma = fmtDay(a, { month: 'short' });
  const mb = fmtDay(b, { month: 'short' });
  const da = Number(a.slice(8, 10));
  const db = Number(b.slice(8, 10));
  if (a === b) return `${ma} ${da}`;
  return ma === mb ? `${ma} ${da} – ${db}` : `${ma} ${da} – ${mb} ${db}`;
}

function pickHtml(p: IssuePick): string {
  const badge = p.rank === 1 ? ' <span class="badge">TOP PICK</span>' : '';
  return `<tr><td class="day"><span class="dow">${escA(weekdayOf(p))}</span><br><b>${escA(dayNumOf(p))}</b></td>` +
    `<td class="ev"><a href="${escA(p.url)}"><b>${escA(p.title)}</b></a>${badge}<br>` +
    `<span class="meta">${escA(metaLine(p))}</span><br>${escA(p.line)}</td></tr>\n`;
}
function pickText(p: IssuePick): string {
  return `${weekdayOf(p)} ${dayNumOf(p)} · ${p.title}${p.rank === 1 ? ' (top pick)' : ''}\n${metaLine(p)}\n${p.line}\n${p.url}\n`;
}

export function renderIssue(i: {
  view: IssueView; masked: string; prefsToken: string; unsubToken: string; site: string; fnHost: string; postal: string | null;
}): Rendered {
  const v = i.view;
  const site = i.site.replace(/\/+$/, '');
  const weekly = v.kind === 'weekly';
  const picks = [...v.picks].sort(byStart);
  const month = (v.month_label ?? fmtDay(v.period_start, { month: 'long' })).split(' ')[0]!;
  const eyebrow = weekly
    ? `OUR PICKS · ${fmtDay(v.period_start, { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '')} – ` +
      `${fmtDay(addDays(v.period_end, -1), { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '')}`.toUpperCase()
    : `THE MONTH AHEAD · ${(v.month_label ?? month).toUpperCase()}`;
  const eyebrowU = eyebrow.toUpperCase();
  const heading = weekly ? `${picks.length} picks for the week` : `${picks.length} picks for ${month}`;
  const lead = weekly ? v.intro : (v.intro ?? "Save the dates. We'll send each week's details on Sundays.");
  const prefsUrl = `${site}/newsletter/manage/#t=${encodeURIComponent(i.prefsToken)}`;
  const unsubUrl = `${site}/newsletter/unsubscribed/#t=${encodeURIComponent(i.unsubToken)}`;
  const cta = weekly ? 'See all events this week' : `See everything in ${month}`;
  const ctaUrl = v.cta_url;                      // frozen in the view with its utm keys (Amendment N3a-3)

  const groups: { head: string | null; picks: IssuePick[] }[] = [];
  if (weekly) {
    groups.push({ head: null, picks });
  } else {
    const last = addDays(v.period_end, -1);
    for (const p of picks) {
      const mon = isoMonday(p.start_day);
      const a = mon < v.period_start ? v.period_start : mon;
      const sun = addDays(mon, 6);
      const b = sun > last ? last : sun;
      const head = rangeLabel(a, b);
      const g = groups[groups.length - 1];
      if (g && g.head === head) g.picks.push(p);
      else groups.push({ head, picks: [p] });
    }
  }

  const footerText = [
    `You get this because you subscribed to TruckeeVibes picks at ${i.masked}.`,
    `Change what I get: ${prefsUrl}`,
    `Unsubscribe: ${unsubUrl}`,
    ...(weekly ? ['Every event links to its organizer; check details there.'] : []),
    'TruckeeVibes · truckeevibes.com · picked by a local, no ads',
    ...(i.postal ? [i.postal] : []),
  ];

  let html = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    `<title>${escA(v.subject)}</title>\n<style>body{margin:0;background:#f3f1ec;color:#1d1d1b;font-family:-apple-system,Helvetica,Arial,sans-serif}` +
    '.wrap{max-width:560px;margin:0 auto;padding:24px 20px;background:#fff}.brand{font-size:22px;font-weight:700;margin:0}' +
    '.brand span{color:#b8471f}.eyebrow{font-size:12px;letter-spacing:.08em;color:#55524c;margin:8px 0 0}h1{font-size:26px;margin:6px 0 12px}' +
    'table{width:100%;border-collapse:collapse}td{vertical-align:top;padding:12px 0;border-top:1px solid #e4e0d8}' +
    '.day{width:52px;text-align:center}.dow{font-size:11px;color:#55524c}.ev a{color:#1d1d1b;text-decoration:none}' +
    '.meta{font-size:13px;color:#55524c}.badge{font-size:11px;background:#f0c34e;padding:1px 6px;border-radius:4px}' +
    '.wk{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#55524c;margin:18px 0 0}.cta{display:inline-block;background:#1f6f86;color:#fff;' +
    'padding:12px 22px;border-radius:24px;text-decoration:none;font-weight:700}.foot{font-size:13px;color:#55524c;border-top:1px solid #e4e0d8;' +
    'margin-top:20px;padding-top:12px}</style></head>\n<body><div class="wrap">\n' +
    '<p class="brand">Truckee<span>Vibes</span></p>\n' +
    `<p class="eyebrow">${escA(eyebrowU)}</p>\n<h1>${escA(heading)}</h1>\n` +
    (lead ? `<p class="lead">${escA(lead)}</p>\n` : '');
  for (const g of groups) {
    if (g.head) html += `<p class="wk">${escA(g.head)}</p>\n`;
    html += '<table>\n' + g.picks.map(pickHtml).join('') + '</table>\n';
  }
  html += `<p><a class="cta" href="${escA(ctaUrl)}">${escA(cta)}</a></p>\n` +
    `<div class="foot"><p>You get this because you subscribed to TruckeeVibes picks at ${escA(i.masked)}.</p>\n` +
    `<p><a href="${escA(prefsUrl)}">Change what I get</a> · <a href="${escA(unsubUrl)}">Unsubscribe</a></p>\n` +
    (weekly ? '<p>Every event links to its organizer; check details there.</p>\n' : '') +
    '<p>TruckeeVibes · truckeevibes.com · picked by a local, no ads</p>\n' +
    (i.postal ? `<p>${escA(i.postal)}</p>\n` : '') +
    '</div>\n</div></body></html>\n';

  let text = `TruckeeVibes\n${eyebrowU}\n${heading}\n${lead ? `${lead}\n` : ''}`;
  for (const g of groups) {
    text += '\n';
    if (g.head) text += `${g.head}\n\n`;
    text += g.picks.map(pickText).join('\n');
  }
  text += `\n${cta}: ${ctaUrl}\n\n${footerText.join('\n')}\n`;

  return {
    subject: v.subject,
    html,
    text,
    headers: {
      'List-Unsubscribe': `<https://${i.fnHost}/functions/v1/newsletter-manage?t=${encodeURIComponent(i.unsubToken)}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}

function normUrl(u: string): string | null {
  try {
    const x = new URL(u);
    x.hash = '';
    return x.href;
  } catch {
    return null;
  }
}

const AFF_KEY = /^(aff|affiliate|partner|ref|tag|irclickid|clickid)$/i;
const FOOT_LAST = 'TruckeeVibes · truckeevibes.com · picked by a local, no ads';

const NAMED_REF: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** An attribute value decoded the way HTML does for every character reference: decimal and hex, with or without the `;`
 * (Amendment N3a-2 #3). The renderer escapes only `& < > " '`, so any other named reference cannot come from it: the value is
 * then null and the gate refuses it rather than guess. */
function decodeAttr(v: string): string | null {
  let bad = false;
  const out = v.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#([0-9]+);?|([A-Za-z][A-Za-z0-9]*);?)/g, (m, hex, dec, name) => {
    if (name !== undefined) {
      const c = NAMED_REF[name];
      if (c === undefined || !m.endsWith(';')) bad = true;
      return c ?? m;
    }
    const n = hex !== undefined ? parseInt(hex, 16) : parseInt(dec, 10);
    return n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) ? '\ufffd' : String.fromCodePoint(n);
  });
  return bad ? null : out;
}

/** Every href attribute in the HTML in any of its three forms (double-quoted, single-quoted, unquoted), decoded like HTML. */
function htmlHrefs(html: string): (string | null)[] {
  return [...html.matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/gi)]
    .map((m) => decodeAttr(m[1] ?? m[2] ?? m[3] ?? ''));
}

/** URL-like tokens in plain text: any `scheme://`; the special schemes in every form new URL() accepts (`https:/x`, `http:x`,
 * backslashes; Amendment N3a-2 #3); the non-hierarchical schemes mail clients act on; and bare `www.` hosts. A non-http scheme
 * counts only when its body follows the colon directly, in the scheme's minimal syntax (Amendment N3a-4 #2): `data:` + a
 * media-type/base64 character, `file:` + a slash, `tel:`/`sms:` + a digit or `+`, the others + any non-space character. So a title
 * such as "Data: weekly snow report" or "SMS: text alerts" is text, not a URL. */
const TEXT_URL =
  /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bhttps?:|\b(?:ftp|wss?|javascript|vbscript|mailto):(?=[^\s<>"])|\bdata:(?=[a-z0-9!#$&^_.+=,;/-])|\bfile:(?=[/\\])|\b(?:tel|sms):(?=[0-9+])|\bwww\.)[^\s<>"]*/gi;

/** Content gate (§6.4 table). Throws Error('content_gate:<reason>'); returns when the rendered mail may be stored and sent. */
export function assertContentGate(r: Rendered, g: { view: IssueView; site: string; fnHost: string; postal: string | null; commercial: boolean }): void {
  const fail = (why: string): never => { throw new Error(`content_gate:${why}`); };
  const picks = g.view.picks ?? [];
  if (picks.length === 0) fail('empty');
  for (const p of picks) if (!lineOk(p.line)) fail('lint');
  if (g.view.intro !== null && g.view.intro !== undefined && !lineOk(g.view.intro)) fail('lint');
  if (picks.some((p) => p.content_class !== 'editorial') || g.commercial) {
    // the footer itself must end with the postal line (an address elsewhere in the body does not count)
    const footAt = r.html.lastIndexOf('<div class="foot">');
    const htmlOk = !!g.postal && footAt >= 0 && r.html.slice(footAt).includes(`<p>${escA(FOOT_LAST)}</p>\n<p>${escA(g.postal)}</p>\n`);
    const textOk = !!g.postal && r.text.endsWith(`${FOOT_LAST}\n${g.postal}\n`);
    if (!htmlOk || !textOk) fail('sponsored_needs_postal');
  }
  const pickUrls = new Set(picks.map((p) => normUrl(p.url)).filter((x): x is string => x !== null));
  const siteOrigin = new URL(g.site).origin;
  const fnOrigin = `https://${g.fnHost}`;
  const hrefs = htmlHrefs(r.html);
  const parsed = hrefs.map((h) => { if (h === null) return null; try { return new URL(h); } catch { return null; } });
  for (const u of parsed) {
    if (!u) fail('scheme');
    if (u!.protocol === 'https:') continue;
    if (u!.protocol === 'http:' && pickUrls.has(normUrl(u!.href)!)) continue;
    fail('scheme');
  }
  // Amendment N3a-3: a site link (not a /newsletter/ token page) may carry exactly utm_source=newsletter, utm_medium=email and
  // utm_campaign=<the view's campaign>, each once; any other utm key or a token link with any utm key -> affiliate. Off-site links
  // keep the §6.4 rule (a utm_source other than truckeevibes -> affiliate).
  const want = { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: nlCampaign(g.view.code) };
  for (const u of parsed) {
    const site = u!.origin === siteOrigin;
    const utm: string[] = [];
    for (const [k, val] of u!.searchParams) {
      if (AFF_KEY.test(k) || (!site && k.toLowerCase() === 'utm_source' && val !== 'truckeevibes')) fail('affiliate');
      if (/^utm_/i.test(k)) utm.push(k);
    }
    if (!site || utm.length === 0) continue;
    if (u!.pathname.startsWith('/newsletter/') || utm.length !== UTM_KEYS.length ||
        UTM_KEYS.some((k) => u!.searchParams.getAll(k).length !== 1 || u!.searchParams.get(k) !== want[k])) {
      fail('affiliate');
    }
  }
  for (const u of parsed) {
    const ok = u!.origin === siteOrigin ||
      (u!.origin === fnOrigin && u!.pathname === '/functions/v1/newsletter-manage') ||
      pickUrls.has(normUrl(u!.href)!);
    if (!ok) fail('link_class');
  }
  const htmlSet = new Set(parsed.map((u) => normUrl(u!.href)));
  for (const m of r.text.matchAll(TEXT_URL)) {
    const n = normUrl(m[0]);
    if (n === null || !htmlSet.has(n)) fail('text_link');
  }
}
