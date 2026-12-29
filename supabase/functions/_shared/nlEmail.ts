// Transactional and issue newsletter templates (Spec §6.4, E1 branded HTML).

import { editorialEditionForWeeklyCode } from './editorial/load.ts';
import {
  editorialProseOk,
  isAllowedShareMailto,
  renderEditorialIssue,
  survivorsForEdition,
} from './editorial/render.ts';
import {
  addDays, btn, escA, fill, fmtDay, hero, isoMonday, rangeLabel, row, issueShell, shell, timeLabel,
} from './email/render.ts';

export type Intent = { weekly: boolean; monthly: boolean };
export type Rendered = { subject: string; html: string; text: string; headers: Record<string, string> };

export type IssuePick = {
  event_id: string; letter: string; rank: number; line: string; headline: boolean;
  title: string; slug: string; starts_at: string; start_day: string; all_day: boolean; time_known: boolean;
  free?: boolean;
  venue_name: string | null; area_label: string | null;
  url: string; url_class: 'organizer' | 'ticket' | 'site'; content_class: 'editorial' | 'sponsored';
};
export type IssueView = {
  code: string; kind: 'weekly' | 'monthly'; period_start: string; period_end: string; intro: string | null;
  subject: string; month_label: string | null; postal?: string | null; commercial?: boolean;
  cta_url: string; picks: IssuePick[];
};

export function nlCampaign(code: string): string {
  return code.replace(/-R[0-9]+$/, '');
}
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign'] as const;

const PROMO_RE = /\b(sale|discount|promo ?code|sponsored|buy now|deals?|coupon)\b/i;

export function lineOk(t: unknown): boolean {
  if (typeof t !== 'string') return false;
  const n = [...t].length;
  return n >= 10 && n <= 160 && !/[<>]/.test(t) && !/(https?:\/\/|www\.)/i.test(t) && !PROMO_RE.test(t) && !/% off/i.test(t) &&
    !t.includes('!!') && t !== t.toUpperCase();
}

const whenOf = (p: IssuePick) => (p.all_day ? 'All day' : p.time_known ? timeLabel(p.starts_at) : '');
const whereOf = (p: IssuePick) => [p.venue_name, p.area_label].filter(Boolean).join(' · ');
const dow = (p: IssuePick) => fmtDay(p.start_day, { weekday: 'short' }).toUpperCase();
const dnum = (p: IssuePick) => String(Number(p.start_day.slice(8, 10)));
const mon = (p: IssuePick) => fmtDay(p.start_day, { month: 'short' }).toUpperCase();
const byStart = (a: IssuePick, b: IssuePick) =>
  a.start_day.localeCompare(b.start_day) || a.starts_at.localeCompare(b.starts_at) || a.letter.localeCompare(b.letter);

export function renderIssue(i: {
  view: IssueView; masked: string; prefsToken: string; unsubToken: string; site: string; fnHost: string; postal: string | null;
}): Rendered {
  const v = i.view;
  const site = i.site.replace(/\/+$/, '');
  const weekly = v.kind === 'weekly';
  if (weekly) {
    const edition = editorialEditionForWeeklyCode(v.code);
    if (edition) {
      return renderEditorialIssue({
        edition,
        newYear: v.period_start === '2026-12-28',
        ctaUrl: v.cta_url,
        picks: v.picks,
        masked: i.masked,
        prefsToken: i.prefsToken,
        unsubToken: i.unsubToken,
        site,
        fnHost: i.fnHost,
        postal: i.postal,
      });
    }
  }
  const picks = [...v.picks].sort(byStart);
  const month = (v.month_label ?? fmtDay(v.period_start, { month: 'long' })).split(' ')[0]!;
  const range = `${fmtDay(v.period_start, { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '')} – ${fmtDay(addDays(v.period_end, -1), { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '')}`;
  const eyebrow = (weekly ? `Our picks · ${range}` : `The month ahead · ${v.month_label ?? month}`).toUpperCase();
  const heading = weekly ? `${picks.length} picks for the week` : `${picks.length} picks for ${month}`;
  const lead = weekly ? v.intro : (v.intro ?? "Save the dates. We'll send each week's details on Sundays.");
  const prefs = `${site}/newsletter/manage/#t=${encodeURIComponent(i.prefsToken)}`;
  const unsub = `${site}/newsletter/unsubscribed/#t=${encodeURIComponent(i.unsubToken)}`;
  const cta = 'See all on truckeevibes.com';
  const groups: { head: string | null; picks: IssuePick[] }[] = [];
  if (weekly) {
    groups.push({ head: null, picks });
  } else {
    const last = addDays(v.period_end, -1);
    for (const p of picks) {
      const m = isoMonday(p.start_day);
      const head = rangeLabel(m < v.period_start ? v.period_start : m, addDays(m, 6) > last ? last : addDays(m, 6));
      const g = groups.at(-1);
      if (g && g.head === head) g.picks.push(p);
      else groups.push({ head, picks: [p] });
    }
  }
  const pickHtml = (p: IssuePick) => fill('pick', {
    dow: dow(p), day: dnum(p), time: whenOf(p) ? fill('pick-time', { time: whenOf(p) }) : '',
    href: p.url, title: p.title,
    tags: (p.rank === 1 ? fill('tag-top', {}) : '') + (p.free === true ? fill('tag-free', {}) : ''),
    meta: whereOf(p), line: p.line,
  });
  const groupsHtml = groups.map((g) => (g.head ? fill('week', { range: g.head }) : '') + g.picks.map(pickHtml).join('\n')).join('\n');
  const body = fill('issue', {
    hero: hero(eyebrow, heading), lead: lead ? fill('lead', { lead }) : '', groups: groupsHtml,
    cta: row([btn('primary', v.cta_url, cta, '300')], true),
  });
  const footer = fill('issue-foot', {
    masked: i.masked, prefs, unsub,
    organizer: weekly ? fill('foot-organizer', {}) : '',
    postal: i.postal ? fill('foot-postal', { postal: i.postal }) : '',
  });
  const preheader = lead ?? `${picks.length} local picks, ${weekly ? range : month}.`;
  const html = issueShell({
    title: v.subject, preheader, kicker: weekly ? 'Weekly picks' : 'Monthly picks', body, footer,
  });
  const pickText = (p: IssuePick) => [`${dow(p)} ${mon(p)} ${dnum(p)}${whenOf(p) ? ` · ${whenOf(p)}` : ''}`,
    `${p.title}${p.rank === 1 ? ' (top pick)' : ''}${p.free === true ? ' (free)' : ''}`, whereOf(p), p.line, p.url].filter(Boolean).join('\n') + '\n';
  let text = `TruckeeVibes · ${weekly ? 'Weekly picks' : 'Monthly picks'}\n\n${eyebrow}\n${heading}\n${lead ? `${lead}\n` : ''}`;
  for (const g of groups) {
    text += '\n';
    if (g.head) text += `${g.head}\n\n`;
    text += g.picks.map(pickText).join('\n');
  }
  text += `\n${cta}: ${v.cta_url}\n\n` + [
    `You get this because you subscribed to TruckeeVibes picks at ${i.masked}.`,
    `Change what I get: ${prefs}`,
    `Unsubscribe: ${unsub}`,
    ...(weekly ? ['Every event links to its organizer; check details there.'] : []),
    'TruckeeVibes · truckeevibes.com · picked by a local, no ads',
    ...(i.postal ? [i.postal] : []),
  ].join('\n') + '\n';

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

export function renderConfirm(i: { masked: string; secretB64: string; intent: Intent; site: string }): Rendered {
  const site = i.site.replace(/\/+$/, '');
  const link = `${site}/newsletter/confirm/#c=${i.secretB64}`;
  const privacy = `${site}/privacy/`;
  const kinds: [string, string][] = [];
  if (i.intent.weekly) kinds.push(['Weekly picks', '5–7 picks for the coming week. Sunday evenings at 6 pm.']);
  if (i.intent.monthly) kinds.push(['Monthly picks', 'A Wednesday evening, 1–2 weeks before each month.']);
  const kindsHtml = kinds.map(([name, when], idx) => fill(idx ? 'kind-sep' : 'kind', { name, when })).join('\n');
  const body = fill('confirm', {
    hero: hero('One last step', 'Confirm your picks'), masked: i.masked, kinds: kindsHtml,
    buttons: row([btn('primary', link, 'Confirm my email', '220')]), link,
  });
  const footer = fill('confirm-foot', { privacy });
  const html = shell({
    title: 'Confirm your TruckeeVibes picks',
    preheader: 'Tap Confirm to start getting our picks. The link works for 7 days.',
    kicker: '', body, footer,
  });
  const text = `TruckeeVibes\n\nONE LAST STEP\nConfirm your picks\n\nYou asked for TruckeeVibes emails at ${i.masked}. Open this link to start getting them:\n\n` +
    kinds.map(([n, w]) => `${n} · ${w}`).join('\n') + `\n\nConfirm my email: ${link}\n\nDidn't ask for this? Ignore this email and you won't hear from us again. The link works for 7 days.\n\n` +
    `Free. No account, no password. Unsubscribe in one click, in every email.\nPrivacy: ${privacy}\nTruckeeVibes · truckeevibes.com · picked by a local, no ads\n`;
  return { subject: 'Confirm your TruckeeVibes picks', html, text, headers: {} };
}

export function renderAlready(i: { prefsToken: string; unsubToken: string; site: string; fresh: boolean }): Rendered {
  const site = i.site.replace(/\/+$/, '');
  const prefs = `${site}/newsletter/manage/#t=${encodeURIComponent(i.prefsToken)}`;
  const unsub = `${site}/newsletter/unsubscribed/#t=${encodeURIComponent(i.unsubToken)}`;
  const heading = i.fresh ? 'Your new settings link' : "You're already getting TruckeeVibes picks";
  const intro = i.fresh ? 'Here is a fresh link to change what you get or to unsubscribe.'
    : 'Someone asked to sign this address up for TruckeeVibes picks. It already gets them, so nothing changed. To change what you get, use the button.';
  const body = fill('already', {
    hero: hero('Your email settings', heading), intro,
    buttons: row([btn('primary', prefs, 'Change what I get', '220'), btn('ghost', unsub, 'Unsubscribe', '170')]),
  });
  const html = shell({
    title: 'Your TruckeeVibes email settings',
    preheader: 'Change what you get or unsubscribe. This link works for 60 days.',
    kicker: '', body, footer: fill('plain-foot', {}),
  });
  const text = `TruckeeVibes\n\nYOUR EMAIL SETTINGS\n${heading}\n\n${intro}\n\nChange what I get: ${prefs}\nUnsubscribe: ${unsub}\n\nThis link works for 60 days. Didn't ask for this? You can ignore this email; nothing changes.\n\nTruckeeVibes · truckeevibes.com · picked by a local, no ads\n`;
  return { subject: 'Your TruckeeVibes email settings', html, text, headers: {} };
}

export function renderAck(): { html: string; text: string } {
  const line1 = 'We got your message to takedown@truckeevibes.com. We act on requests within 24 hours.';
  const line2 = 'How we list events and handle requests: ';
  const url = 'https://truckeevibes.com/bot/';
  const body = fill('ack', { hero: hero('Takedown requests', 'We got your message'), line1, line2, url });
  const html = shell({
    title: 'TruckeeVibes: we got your message', preheader: line1, kicker: '', body, footer: fill('plain-foot', {}),
  });
  return { html, text: `${line1}\n\n${line2}${url}` };
}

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

function normUrl(u: string): string | null {
  try {
    const x = new URL(u);
    x.hash = '';
    return x.href;
  } catch {
    return null;
  }
}

const FOOT_LAST = 'TruckeeVibes · truckeevibes.com · picked by a local, no ads';

const NAMED_REF: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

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

function htmlHrefs(html: string): (string | null)[] {
  return [...html.matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/gi)]
    .map((m) => decodeAttr(m[1] ?? m[2] ?? m[3] ?? ''));
}

const TEXT_URL =
  /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bhttps?:|\b(?:ftp|wss?|javascript|vbscript|mailto):(?=[^\s<>"])|\bdata:(?=[a-z0-9!#$&^_.+=,;/-])|\bfile:(?=[/\\])|\b(?:tel|sms):(?=[0-9+])|\bwww\.)[^\s<>"]*/gi;

export function assertContentGate(r: Rendered, g: { view: IssueView; site: string; fnHost: string; postal: string | null; commercial: boolean }): void {
  const fail = (why: string): never => { throw new Error(`content_gate:${why}`); };
  const picks = g.view.picks ?? [];
  const edition = g.view.kind === 'weekly' ? editorialEditionForWeeklyCode(g.view.code) : null;
  const editorialSurv = edition ? survivorsForEdition(edition, picks) : [];
  if (edition) {
    if (editorialSurv.length === 0) fail('empty');
    if (!editorialProseOk(edition)) fail('lint');
  } else {
    if (picks.length === 0) fail('empty');
    for (const p of picks) if (!lineOk(p.line)) fail('lint');
    if (g.view.intro !== null && g.view.intro !== undefined && !lineOk(g.view.intro)) fail('lint');
  }
  if (picks.some((p) => p.content_class !== 'editorial') || g.commercial) {
    const footAt = r.html.lastIndexOf('data-nl="foot"');
    const foot = footAt >= 0 ? r.html.slice(footAt) : '';
    // the footer must carry the brand line immediately followed by the filled postal paragraph (Amendment E1 item 5)
    const htmlOk = !!g.postal && footAt >= 0 && foot.includes(`${fill('plain-foot', {})}\n${fill('foot-postal', { postal: g.postal })}`);
    const textOk = !!g.postal && r.text.endsWith(`${FOOT_LAST}\n${g.postal}\n`);
    if (!htmlOk || !textOk) fail('sponsored_needs_postal');
  }
  const pickUrls = new Set(picks.map((p) => normUrl(p.url)).filter((x): x is string => x !== null));
  const siteOrigin = new URL(g.site).origin;
  const fnOrigin = `https://${g.fnHost}`;
  const hrefs = htmlHrefs(r.html);
  const parsed = hrefs.map((h) => { if (h === null) return null; try { return new URL(h); } catch { return null; } });
  const siteBase = g.site.replace(/\/+$/, '');
  for (const u of parsed) {
    if (!u) fail('scheme');
    if (u!.protocol === 'https:') continue;
    if (u!.protocol === 'mailto:' && edition && isAllowedShareMailto(u!.href, siteBase, editorialSurv, g.view.period_start === '2026-12-28')) continue;
    if (u!.protocol === 'http:' && pickUrls.has(normUrl(u!.href)!)) continue;
    fail('scheme');
  }
  const want = { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: nlCampaign(g.view.code) };
  for (const u of parsed) {
    const site = u!.origin === siteOrigin;
    const utm: string[] = [];
    for (const [k, val] of u!.searchParams) {
      if (/^(aff|affiliate|partner|ref|tag|irclickid|clickid)$/i.test(k) || (!site && k.toLowerCase() === 'utm_source' && val !== 'truckeevibes')) fail('affiliate');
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
      pickUrls.has(normUrl(u!.href)!) ||
      (edition && u!.protocol === 'mailto:' && isAllowedShareMailto(u!.href, siteBase, editorialSurv, g.view.period_start === '2026-12-28'));
    if (!ok) fail('link_class');
  }
  const htmlSet = new Set(parsed.map((u) => normUrl(u!.href)));
  for (const m of r.text.matchAll(TEXT_URL)) {
    const n = normUrl(m[0]);
    if (n === null || !htmlSet.has(n)) fail('text_link');
  }
}