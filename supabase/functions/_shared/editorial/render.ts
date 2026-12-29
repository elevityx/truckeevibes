// Christmas / editorial weekly HTML+text (table layout, inline styles).

import { escA, fill, shell } from '../email/render.ts';
import type { EditorialEdition, EditorialSection } from './types.ts';

export type EditorialPickRef = { slug: string; url: string; free?: boolean };

export type EditorialRendered = {
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
};

/** Spruce, cream, cranberry — email-safe hex only in this template. */
const C = {
  spruce: '#1a3d34',
  spruceMid: '#2d5a4d',
  cream: '#faf6ee',
  creamLine: '#e8dfd0',
  cranberry: '#9b2d41',
  ink: '#2a2420',
  inkSoft: '#5c534c',
  onCran: '#fff8f4',
};

export type EditorialSurvivor = {
  section: EditorialSection;
  pick: EditorialPickRef;
};

export function survivorsForEdition(edition: EditorialEdition, picks: EditorialPickRef[]): EditorialSurvivor[] {
  const bySlug = new Map(picks.map((p) => [p.slug, p]));
  const out: EditorialSurvivor[] = [];
  for (const section of edition.sections) {
    const pick = bySlug.get(section.slug);
    if (pick) out.push({ section, pick });
  }
  return out;
}

export function shareMailtoHref(site: string, sections: EditorialSurvivor[] = [], newYear = false): string {
  const base = site.replace(/\/+$/, '');
  const signup = `${base}/newsletter/`;
  const subject = encodeURIComponent(newYear ? 'New Year’s week in Truckee' : 'Christmas week in Truckee');
  const picks = sections.map(({section}) => section.title + ' — ' + section.when + ', ' + section.place).join('\n');
  const body = encodeURIComponent(
    (newYear ? 'Six local picks for New Year’s week in Truckee.\n\n' : 'Thought you might like these TruckeeVibes Christmas picks.\n\n') +
      picks + `\n\nGet the weekly guide: ${signup}\n\nQuestions: events@truckeevibes.com\n`,
  );
  return `mailto:?subject=${subject}&body=${body}`;
}

const pStyle = (extra = '') =>
  `margin:0;font-family:Atkinson Hyperlegible Next,-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:26px;color:${C.ink};${extra}`;

function masthead(headline: string, newYear = false): string {
  return `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
<tr><td style="background:${newYear ? '#1a2840' : C.spruce};border-radius:14px 14px 0 0;padding:26px 24px 22px 24px;text-align:center;">
<p style="margin:0;font-family:Bricolage Grotesque,Helvetica Neue,Helvetica,Arial,sans-serif;font-size:11px;line-height:14px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:${C.cream};opacity:0.92;">${newYear ? 'December 29, 2026 – January 3, 2027' : 'December 21–27, 2026'}</p>
<h1 style="margin:14px 0 0 0;font-family:Georgia,Times New Roman,serif;font-size:36px;line-height:1.15;font-weight:800;letter-spacing:-0.02em;color:${C.cream};max-width:480px;display:inline-block;">${escA(headline)}</h1>
<table role="presentation" align="center" border="0" cellpadding="0" cellspacing="0" style="margin-top:16px;"><tr>
<td width="40" height="3" style="background:${C.cranberry};border-radius:2px;font-size:0;line-height:0;">&nbsp;</td>
</tr></table>
</td></tr>
<tr><td style="background:${C.cream};padding:22px 24px 8px 24px;border-left:1px solid ${C.creamLine};border-right:1px solid ${C.creamLine};">`;
}

function sectionBlock(s: EditorialSurvivor): string {
  const { section, pick } = s;
  const freeTag = pick.free === true
    ? `<span style="display:inline-block;margin-left:8px;font-size:11px;line-height:15px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:${C.spruce};border:1px solid ${C.spruceMid};border-radius:4px;padding:1px 6px;vertical-align:2px;">Free</span>`
    : '';
  const paras = section.body.map((para) =>
    `<p style="${pStyle('padding-top:10px;')}">${escA(para)}</p>`
  ).join('');
  const aside = section.aside
    ? `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-top:14px;border-collapse:collapse;"><tr>
<td style="border-left:3px solid ${C.cranberry};padding:4px 0 4px 14px;">
<p style="margin:0;font-family:Atkinson Hyperlegible Next,-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:22px;color:${C.inkSoft};font-style:italic;">${escA(section.aside)}</p>
</td></tr></table>`
    : '';
  return `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-top:22px;border-collapse:collapse;border-top:2px solid ${C.creamLine};">
<tr><td style="padding:16px 0 2px 0;">
<p style="margin:0;font-size:11px;line-height:14px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:${C.cranberry};">${escA(section.label)}</p>
<h2 style="margin:8px 0 0 0;font-family:Georgia,Times New Roman,serif;font-size:23px;line-height:1.25;font-weight:700;color:${C.ink};">
<a href="${escA(pick.url)}" style="color:${C.ink};text-decoration:none;">${escA(section.title)}</a>${freeTag}
</h2>
<p style="margin:6px 0 0 0;font-size:14px;line-height:20px;color:${C.inkSoft};">${escA(section.when)} · ${escA(section.place)}</p>
${paras}
<p style="margin:14px 0 0 0;">
<a href="${escA(pick.url)}" style="font-family:Atkinson Hyperlegible Next,-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;display:inline-block;padding:12px 0;font-size:15px;line-height:20px;font-weight:700;color:${C.cranberry};text-decoration:underline;">${escA(section.linkLabel)} →</a>
</p>
${aside}
</td></tr></table>`;
}

function closeCard(): string {
  return `</td></tr></table>`;
}

export function renderEditorialIssue(i: {
  edition: EditorialEdition;
  newYear?: boolean;
  ctaUrl: string;
  picks: EditorialPickRef[];
  masked: string;
  prefsToken: string;
  unsubToken: string;
  site: string;
  fnHost: string;
  postal: string | null;
}): EditorialRendered {
  const site = i.site.replace(/\/+$/, '');
  const surv = survivorsForEdition(i.edition, i.picks);
  const complete = surv.length === i.edition.sections.length;
  const headline = complete ? i.edition.headline : i.newYear ? 'New Year’s week around Truckee' : 'Christmas week around Truckee';
  const subject = complete ? i.edition.subject : headline;
  const intro = complete ? i.edition.intro : i.newYear ? 'Here are this week’s local outings.' : 'Merry Christmas from Truckee. Here are the local outings in your holiday guide.';
  const share = shareMailtoHref(site, surv, i.newYear);
  const prefs = `${site}/newsletter/manage/#t=${encodeURIComponent(i.prefsToken)}`;
  const unsub = `${site}/newsletter/unsubscribed/#t=${encodeURIComponent(i.unsubToken)}`;
  const ctaLabel = 'See all on truckeevibes.com';
  const sectionsHtml = surv.map(sectionBlock).join('\n');
  const inner = `${masthead(headline, i.newYear)}
<p style="${pStyle()}">${escA(intro)}</p>
${sectionsHtml}
<p style="${pStyle('padding-top:22px;')}">${escA(i.edition.signoff)}</p>
<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-top:8px;border-collapse:collapse;"><tr><td style="padding-top:18px;">
<a href="${escA(i.ctaUrl)}" style="color:${C.spruce};font-size:16px;font-weight:bold;">${ctaLabel}</a>
</td></tr><tr><td style="padding-top:12px;text-align:center;">
<a href="${escA(share)}" style="font-family:Atkinson Hyperlegible Next,-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:22px;font-weight:700;color:${C.spruceMid};text-decoration:underline;">Share with a friend or family member</a><br><br>
<a href="mailto:events@truckeevibes.com" style="color:${C.spruceMid};font-weight:bold;text-decoration:underline;">Pitch an event to TruckeeVibes</a>
</td></tr></table>
${closeCard()}`;

  const body = inner;

  const footer = fill('issue-foot', {
    masked: i.masked,
    prefs,
    unsub,
    organizer: fill('foot-organizer', {}),
    postal: i.postal ? fill('foot-postal', { postal: i.postal }) : '',
  });

  const preheader = complete
    ? i.newYear ? 'Glowsticks at Palisades, a quiet hour by the fire and an early toast at Glasses.' : 'Christmas Eve at the depot, Santa on the slopes and a late set at Bar of America.'
    : intro;
  const html = shell({
    title: subject,
    preheader,
    kicker: i.newYear ? 'New Year’s edition' : 'Christmas edition',
    body,
    footer,
  });

  let text = `TruckeeVibes · ${i.newYear ? 'New Year’s edition' : 'Christmas edition'}\n\n${headline}\n\n${intro}\n\n`;
  for (const { section, pick } of surv) {
    text += `${section.label.toUpperCase()}\n${section.title}${pick.free === true ? ' (free)' : ''}\n${section.when} · ${section.place}\n`;
    text += section.body.map((para) => `${para}\n`).join('');
    if (section.aside) text += `${section.aside}\n`;
    text += `${section.linkLabel}: ${pick.url}\n\n`;
  }
  text += `${i.edition.signoff}\n\n${ctaLabel}: ${i.ctaUrl}\n`;
  text += `Share with a friend: ${share}\nPitch an event: mailto:events@truckeevibes.com\n\n`;
  text += [
    `You get this because you subscribed to TruckeeVibes picks at ${i.masked}.`,
    `Change what I get: ${prefs}`,
    `Unsubscribe: ${unsub}`,
    'Every event links to its organizer; check details there.',
    'TruckeeVibes · truckeevibes.com · picked by a local, no ads',
    ...(i.postal ? [i.postal] : []),
  ].join('\n') + '\n';

  return {
    subject,
    html,
    text,
    headers: {
      'List-Unsubscribe': `<https://${i.fnHost}/functions/v1/newsletter-manage?t=${encodeURIComponent(i.unsubToken)}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}

/** Content-gate probe: share mailto only carries the public signup URL and events@. */
export function isAllowedShareMailto(href: string, site: string, sections: EditorialSurvivor[] = [], newYear = false): boolean {
  return href === shareMailtoHref(site, sections, newYear) || href === 'mailto:events@truckeevibes.com';
}

const URL_IN_PROSE = /(?:https?:\/\/|www\.)/i;
const PROMO_IN_PROSE = /\b(sale|discount|promo ?code|sponsored|buy now|deals?|coupon)\b/i;

export function editorialProseOk(edition: EditorialEdition): boolean {
  const chunks = [edition.intro, edition.signoff, ...edition.sections.flatMap((s) => [...s.body, ...(s.aside ? [s.aside] : [])])];
  for (const t of chunks) {
    if (typeof t !== 'string' || t.includes('<') || t.includes('>') || URL_IN_PROSE.test(t) || PROMO_IN_PROSE.test(t)) return false;
  }
  return true;
}