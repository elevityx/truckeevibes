// Closed Markdown subset for autopilot daily email bodies (Spec_Vibes_Autopilot M2a).

const ESC = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const URL_RE = /https:\/\/[^\s<\]]+/g;
const MD_LINK_RE = /\[[^\]]*\]\([^)]*\)/g;

export function dailyAllow(u: URL): boolean {
  if (u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  if (h === 'truckeevibes.com' || h === 'claude.ai') return true;
  if (h === 'github.com') {
    const p = u.pathname;
    if (p === '/elevityx/truckeevibes' || p.startsWith('/elevityx/truckeevibes/')) return true;
    if (p === '/orgs/elevityx/projects/3' || p.startsWith('/orgs/elevityx/projects/3/')) return true;
  }
  return false;
}

export const DAILY_ALLOW = dailyAllow;

function linkPlain(s: string, allow: (u: URL) => boolean): string {
  let out = '';
  let last = 0;
  for (const m of s.matchAll(URL_RE)) {
    const i = m.index ?? 0;
    out += ESC(s.slice(last, i));
    const raw = m[0];
    try {
      const u = new URL(raw);
      out += allow(u) ? `<a href="${ESC(raw)}">${ESC(raw)}</a>` : ESC(raw);
    } catch {
      out += ESC(raw);
    }
    last = i + raw.length;
  }
  out += ESC(s.slice(last));
  return out;
}

function inlineHtml(line: string, allow: (u: URL) => boolean): string {
  const slots: string[] = [];
  const shielded = line.replace(MD_LINK_RE, (m) => {
    slots.push(m);
    return `\x00${slots.length - 1}\x00`;
  });
  let out = '';
  let last = 0;
  for (const m of shielded.matchAll(/\*\*([^*]+)\*\*/g)) {
    const i = m.index ?? 0;
    out += linkPlain(shielded.slice(last, i), allow);
    out += `<strong>${linkPlain(m[1]!, allow)}</strong>`;
    last = i + m[0].length;
  }
  out += linkPlain(shielded.slice(last), allow);
  return out.replace(/\x00(\d+)\x00/g, (_, n) => ESC(slots[Number(n)] ?? ''));
}

function inlineText(line: string): string {
  const slots: string[] = [];
  const shielded = line.replace(MD_LINK_RE, (m) => {
    slots.push(m);
    return `\x00${slots.length - 1}\x00`;
  });
  return shielded
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\x00(\d+)\x00/g, (_, n) => slots[Number(n)] ?? '');
}

type Item = { depth: number; body: string };

function listHtml(items: Item[], allow: (u: URL) => boolean): string {
  const walk = (depth: number, start: number): [string, number] => {
    const buf = ['<ul>'];
    let i = start;
    while (i < items.length && items[i]!.depth >= depth) {
      if (items[i]!.depth > depth) { i++; continue; }
      const it = items[i]!;
      i++;
      const [nested, ni] = i < items.length && items[i]!.depth === depth + 1 ? walk(depth + 1, i) : ['', i];
      i = ni;
      buf.push(`<li>${inlineHtml(it.body, allow)}${nested}</li>`);
    }
    buf.push('</ul>');
    return [buf.join(''), i];
  };
  return walk(0, 0)[0];
}

export function renderMd(md: string, allow: (u: URL) => boolean): { html: string; text: string } {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const html: string[] = [];
  const text: string[] = [];
  let para: string[] = [];

  const flushPara = () => {
    if (!para.length) return;
    html.push(`<p>${para.map((l) => inlineHtml(l, allow)).join('<br>\n')}</p>`);
    text.push(para.map(inlineText).join('\n'));
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') { flushPara(); continue; }
    const hm = /^(#{1,3})\s+(.*)$/.exec(line);
    if (hm) {
      flushPara();
      const level = hm[1]!.length;
      html.push(`<h${level}>${inlineHtml(hm[2]!, allow)}</h${level}>`);
      text.push(`${'#'.repeat(level)} ${inlineText(hm[2]!)}`);
      continue;
    }
    if (line.startsWith('- ') || line.startsWith('  - ')) {
      flushPara();
      const items: Item[] = [];
      while (i < lines.length && (lines[i]!.startsWith('- ') || lines[i]!.startsWith('  - '))) {
        const l = lines[i]!;
        items.push(l.startsWith('  - ')
          ? { depth: 1, body: l.slice(4) }
          : { depth: 0, body: l.slice(2) });
        i++;
      }
      i--;
      html.push(listHtml(items, allow));
      text.push(items.map((it) => `${'  '.repeat(it.depth)}- ${inlineText(it.body)}`).join('\n'));
      continue;
    }
    para.push(line);
  }
  flushPara();
  return { html: html.join('\n'), text: text.join('\n\n') };
}