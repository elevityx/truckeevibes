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

export function buildNlEmail(
  rendered: Rendered,
  to: string,
  from: string,
  replyTo: string,
  nlRef: string,
): import('./nlSend.ts').NlEmail {
  return {
    from, to, reply_to: replyTo, subject: rendered.subject, html: rendered.html, text: rendered.text,
    headers: rendered.headers, tags: [{ name: 'nl_ref', value: nlRef }],
  };
}