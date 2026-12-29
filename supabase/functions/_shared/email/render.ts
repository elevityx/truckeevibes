// Template fill helpers for branded newsletter HTML (Spec E1 item 3).
import { TEMPLATES } from './templates.gen.ts';

export function escA(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function fill(name: string, vals: Record<string, string>): string {
  const t = TEMPLATES[name];
  if (t === undefined) throw new Error('no template ' + name);
  return t.replace(/\{\{\{([a-z_0-9]+)\}\}\}|\{\{([a-z_0-9]+)\}\}/g, (_m, raw: string | undefined, e: string | undefined) => {
    const k = raw ?? e!;
    if (!(k in vals)) throw new Error(`${name}: missing ${k}`);
    return raw ? String(vals[k]) : escA(vals[k]!);
  }).trim();
}

export const shell = (o: Record<string, string>) => fill('layout', o);
export const issueShell = (o: Record<string, string>) => fill('issue-layout', o);
export const hero = (eyebrow: string, heading: string) => fill('hero', { eyebrow, heading });
export const btn = (kind: 'primary' | 'ghost', href: string, label: string, vmlW: string) =>
  fill(kind === 'ghost' ? 'button-ghost' : 'button-primary', { href, label, vml_w: vmlW });
export const row = (cells: string[], center = false) => fill(center ? 'btn-row-center' : 'btn-row', { cells: cells.join('\n') });

export const PT = 'America/Los_Angeles';
export const dayUtc = (d: string) => new Date(`${d}T00:00:00Z`);
export function fmtDay(d: string, o: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...o }).format(dayUtc(d));
}
export function addDays(d: string, n: number): string {
  return new Date(dayUtc(d).getTime() + n * 86_400_000).toISOString().slice(0, 10);
}
export function timeLabel(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: PT, hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(new Date(iso));
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${g('hour')}${g('minute') === '00' ? '' : `:${g('minute')}`} ${g('dayPeriod').toLowerCase()}`;
}
export function isoMonday(d: string): string {
  return addDays(d, -((dayUtc(d).getUTCDay() + 6) % 7));
}
export function rangeLabel(a: string, b: string): string {
  const ma = fmtDay(a, { month: 'short' });
  const mb = fmtDay(b, { month: 'short' });
  const da = Number(a.slice(8, 10));
  const db = Number(b.slice(8, 10));
  if (a === b) return `${ma} ${da}`;
  return ma === mb ? `${ma} ${da} – ${db}` : `${ma} ${da} – ${mb} ${db}`;
}