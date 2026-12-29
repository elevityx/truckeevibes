// Reference renderer for golden files (vault render.mjs, templates from templates.gen.ts).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const templatesPath = fileURLToPath(new URL('../../supabase/functions/_shared/email/templates.gen.ts', import.meta.url));
const raw = readFileSync(templatesPath, 'utf8');
const jsonStart = raw.indexOf('{');
const jsonEnd = raw.lastIndexOf('};');
const T = JSON.parse(raw.slice(jsonStart, jsonEnd + 1));

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export function fill(name, vals) {
  const t = T[name];
  if (t === undefined) throw new Error('no template ' + name);
  return t.replace(/\{\{\{([a-z_0-9]+)\}\}\}|\{\{([a-z_0-9]+)\}\}/g, (m, raw, e) => {
    const k = raw ?? e;
    if (!(k in vals)) throw new Error(`${name}: missing ${k}`);
    return raw ? String(vals[k]) : esc(vals[k]);
  }).trim();
}

const PT = 'America/Los_Angeles';
const dayUtc = (d) => new Date(`${d}T00:00:00Z`);
const fmtDay = (d, o) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...o }).format(dayUtc(d));
const addDays = (d, n) => new Date(dayUtc(d).getTime() + n * 86400000).toISOString().slice(0, 10);
function timeLabel(iso) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: PT, hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(new Date(iso));
  const g = (t) => parts.find((p) => p.type === t)?.value ?? '';
  return `${g('hour')}${g('minute') === '00' ? '' : `:${g('minute')}`} ${g('dayPeriod').toLowerCase()}`;
}
const whenOf = (p) => (p.all_day ? 'All day' : p.time_known ? timeLabel(p.starts_at) : '');
const whereOf = (p) => [p.venue_name, p.area_label].filter(Boolean).join(' · ');
const dow = (p) => fmtDay(p.start_day, { weekday: 'short' }).toUpperCase();
const dnum = (p) => String(Number(p.start_day.slice(8, 10)));
const mon = (p) => fmtDay(p.start_day, { month: 'short' }).toUpperCase();
const byStart = (a, b) => a.start_day.localeCompare(b.start_day) || a.starts_at.localeCompare(b.starts_at) || a.letter.localeCompare(b.letter);
const isoMonday = (d) => addDays(d, -((dayUtc(d).getUTCDay() + 6) % 7));
function rangeLabel(a, b) {
  const ma = fmtDay(a, { month: 'short' }), mb = fmtDay(b, { month: 'short' }), da = +a.slice(8), db = +b.slice(8);
  if (a === b) return `${ma} ${da}`;
  return ma === mb ? `${ma} ${da} – ${db}` : `${ma} ${da} – ${mb} ${db}`;
}
const shell = (o) => fill('layout', o);
const hero = (eyebrow, heading) => fill('hero', { eyebrow, heading });
const btn = (kind, href, label, vml_w) => fill(kind === 'ghost' ? 'button-ghost' : 'button-primary', { href, label, vml_w });
const row = (cells, center = false) => fill(center ? 'btn-row-center' : 'btn-row', { cells: cells.join('\n') });

export function renderIssue({ view: v, masked, prefsToken, unsubToken, site, postal = null }) {
  site = site.replace(/\/+$/, '');
  const weekly = v.kind === 'weekly';
  const picks = [...v.picks].sort(byStart);
  const month = (v.month_label ?? fmtDay(v.period_start, { month: 'long' })).split(' ')[0];
  const range = `${fmtDay(v.period_start, { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '')} – ${fmtDay(addDays(v.period_end, -1), { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '')}`;
  const eyebrow = (weekly ? `Our picks · ${range}` : `The month ahead · ${v.month_label ?? month}`).toUpperCase();
  const heading = weekly ? `${picks.length} picks for the week` : `${picks.length} picks for ${month}`;
  const lead = weekly ? v.intro : (v.intro ?? "Save the dates. We'll send each week's details on Sundays.");
  const prefs = `${site}/newsletter/manage/#t=${encodeURIComponent(prefsToken)}`;
  const unsub = `${site}/newsletter/unsubscribed/#t=${encodeURIComponent(unsubToken)}`;
  const cta = 'See all on truckeevibes.com';
  const groups = [];
  if (weekly) groups.push({ head: null, picks });
  else {
    const last = addDays(v.period_end, -1);
    for (const p of picks) {
      const m = isoMonday(p.start_day);
      const head = rangeLabel(m < v.period_start ? v.period_start : m, addDays(m, 6) > last ? last : addDays(m, 6));
      const g = groups.at(-1);
      if (g && g.head === head) g.picks.push(p); else groups.push({ head, picks: [p] });
    }
  }
  const pickHtml = (p) => fill('pick', {
    dow: dow(p), day: dnum(p), time: whenOf(p) ? fill('pick-time', { time: whenOf(p) }) : '',
    href: p.url, title: p.title,
    tags: (p.rank === 1 ? fill('tag-top', {}) : '') + (p.free === true ? fill('tag-free', {}) : ''),
    meta: whereOf(p), line: p.line,
  });
  const groupsHtml = groups.map((g) => (g.head ? fill('week', { range: g.head }) : '') + g.picks.map(pickHtml).join('\n')).join('\n');
  const body = fill('issue', {
    hero: hero(eyebrow, heading), lead: lead ? fill('lead', { lead }) : '', groups: groupsHtml, cta: row([btn('primary', v.cta_url, cta, 300)], true),
  });
  const footer = fill('issue-foot', {
    masked, prefs, unsub,
    organizer: weekly ? fill('foot-organizer', {}) : '',
    postal: postal ? fill('foot-postal', { postal }) : '',
  });
  const preheader = lead ?? `${picks.length} local picks, ${weekly ? range : month}.`;
  const html = fill('issue-layout', { title: v.subject, preheader, kicker: weekly ? 'Weekly picks' : 'Monthly picks', body, footer });
  const pickText = (p) => [`${dow(p)} ${mon(p)} ${dnum(p)}${whenOf(p) ? ` · ${whenOf(p)}` : ''}`,
    `${p.title}${p.rank === 1 ? ' (top pick)' : ''}${p.free === true ? ' (free)' : ''}`, whereOf(p), p.line, p.url].filter(Boolean).join('\n') + '\n';
  let text = `TruckeeVibes · ${weekly ? 'Weekly picks' : 'Monthly picks'}\n\n${eyebrow}\n${heading}\n${lead ? `${lead}\n` : ''}`;
  for (const g of groups) { text += '\n'; if (g.head) text += `${g.head}\n\n`; text += g.picks.map(pickText).join('\n'); }
  text += `\n${cta}: ${v.cta_url}\n\n` + [`You get this because you subscribed to TruckeeVibes picks at ${masked}.`, `Change what I get: ${prefs}`, `Unsubscribe: ${unsub}`,
    ...(weekly ? ['Every event links to its organizer; check details there.'] : []), 'TruckeeVibes · truckeevibes.com · picked by a local, no ads', ...(postal ? [postal] : [])].join('\n') + '\n';
  return { subject: v.subject, html, text };
}

export function renderConfirm({ masked, secretB64, intent, site }) {
  site = site.replace(/\/+$/, '');
  const link = `${site}/newsletter/confirm/#c=${secretB64}`;
  const privacy = `${site}/privacy/`;
  const kinds = [];
  if (intent.weekly) kinds.push(['Weekly picks', '5–7 picks for the coming week. Sunday evenings at 6 pm.']);
  if (intent.monthly) kinds.push(['Monthly picks', 'A Wednesday evening, 1–2 weeks before each month.']);
  const kindsHtml = kinds.map(([name, when], i) => fill(i ? 'kind-sep' : 'kind', { name, when })).join('\n');
  const body = fill('confirm', { hero: hero('One last step', 'Confirm your picks'), masked, kinds: kindsHtml, buttons: row([btn('primary', link, 'Confirm my email', 220)]), link });
  const footer = fill('confirm-foot', { privacy });
  const html = shell({ title: 'Confirm your TruckeeVibes picks', preheader: 'Tap Confirm to start getting our picks. The link works for 7 days.', kicker: '', body, footer });
  const text = `TruckeeVibes\n\nONE LAST STEP\nConfirm your picks\n\nYou asked for TruckeeVibes emails at ${masked}. Open this link to start getting them:\n\n` +
    kinds.map(([n, w]) => `${n} · ${w}`).join('\n') + `\n\nConfirm my email: ${link}\n\nDidn't ask for this? Ignore this email and you won't hear from us again. The link works for 7 days.\n\n` +
    `Free. No account, no password. Unsubscribe in one click, in every email.\nPrivacy: ${privacy}\nTruckeeVibes · truckeevibes.com · picked by a local, no ads\n`;
  return { subject: 'Confirm your TruckeeVibes picks', html, text };
}

export function renderAlready({ prefsToken, unsubToken, site, fresh }) {
  site = site.replace(/\/+$/, '');
  const prefs = `${site}/newsletter/manage/#t=${encodeURIComponent(prefsToken)}`;
  const unsub = `${site}/newsletter/unsubscribed/#t=${encodeURIComponent(unsubToken)}`;
  const heading = fresh ? 'Your new settings link' : "You're already getting TruckeeVibes picks";
  const intro = fresh ? 'Here is a fresh link to change what you get or to unsubscribe.'
    : 'Someone asked to sign this address up for TruckeeVibes picks. It already gets them, so nothing changed. To change what you get, use the button.';
  const body = fill('already', { hero: hero('Your email settings', heading), intro, buttons: row([btn('primary', prefs, 'Change what I get', 220), btn('ghost', unsub, 'Unsubscribe', 170)]) });
  const html = shell({ title: 'Your TruckeeVibes email settings', preheader: 'Change what you get or unsubscribe. This link works for 60 days.', kicker: '', body, footer: fill('plain-foot', {}) });
  const text = `TruckeeVibes\n\nYOUR EMAIL SETTINGS\n${heading}\n\n${intro}\n\nChange what I get: ${prefs}\nUnsubscribe: ${unsub}\n\nThis link works for 60 days. Didn't ask for this? You can ignore this email; nothing changes.\n\nTruckeeVibes · truckeevibes.com · picked by a local, no ads\n`;
  return { subject: 'Your TruckeeVibes email settings', html, text };
}

export function renderAck() {
  const line1 = 'We got your message to takedown@truckeevibes.com. We act on requests within 24 hours.';
  const line2 = 'How we list events and handle requests: ';
  const url = 'https://truckeevibes.com/bot/';
  const body = fill('ack', { hero: hero('Takedown requests', 'We got your message'), line1, line2, url });
  const html = shell({ title: 'TruckeeVibes: we got your message', preheader: line1, kicker: '', body, footer: fill('plain-foot', {}) });
  return { html, text: `${line1}\n\n${line2}${url}` };
}