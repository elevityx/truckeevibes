// Amendment E1 branded HTML emails (Spec §16.26 AC-E1-01…AC-E1-09).
import { assert, assertEquals, assertFalse, assertStringIncludes } from '@std/assert';
import {
  assertContentGate, type IssueView, renderAlready, renderConfirm, renderIssue, type Rendered,
} from './nlEmail.ts';

const fx = (name: string) => Deno.readTextFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const fxJson = (name: string) => JSON.parse(Deno.readTextFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url)));

const SITE = 'https://truckeevibes.com';
const FN = 'fixture-project.supabase.test';
const WEEKLY: IssueView = fxJson('nl_view_weekly.json');
const MONTHLY: IssueView = fxJson('nl_view_monthly.json');

const ASSET_URLS = [
  'https://truckeevibes.com/email/badge-96.png',
  'https://truckeevibes.com/email/fonts/BricolageWordmark.woff2',
  'https://truckeevibes.com/email/fonts/BricolageGrotesque-latin.woff2',
  'https://truckeevibes.com/email/fonts/AtkinsonHyperlegibleNext-latin.woff2',
];

const tokens = JSON.parse(Deno.readTextFileSync(new URL('../../../src/styles/tokens.json', import.meta.url)));
const ALLOWED_HEX = new Set<string>();
for (const t of tokens.color.tokens) {
  ALLOWED_HEX.add(t.value.daylight.toLowerCase());
  ALLOWED_HEX.add(t.value.afterdark.toLowerCase());
}

function issueRender(view: IssueView, postal: string | null = null): Rendered {
  return renderIssue({
    view, masked: 'a•••@example.test', prefsToken: 'PREFS', unsubToken: 'UNSUB', site: SITE, fnHost: FN, postal,
  });
}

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
function normUrl(u: string): string | null {
  try { const x = new URL(u); x.hash = ''; return x.href; } catch { return null; }
}
function htmlHrefs(html: string): (string | null)[] {
  return [...html.matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/gi)]
    .map((m) => decodeAttr(m[1] ?? m[2] ?? m[3] ?? ''));
}
const TEXT_URL = /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bhttps?:|\b(?:ftp|wss?|javascript|vbscript|mailto):(?=[^\s<>"])|\bdata:(?=[a-z0-9!#$&^_.+=,;/-])|\bfile:(?=[/\\])|\b(?:tel|sms):(?=[0-9+])|\bwww\.)[^\s<>"]*/gi;

function assertStructure(html: string, preheader: string) {
  assert(html.startsWith('<!doctype html>'), 'doctype');
  assertStringIncludes(html, '<meta name="color-scheme" content="light dark">');
  assertStringIncludes(html, 'supported-color-schemes');
  assertStringIncludes(html, 'name="viewport"');
  assertStringIncludes(html, '@media (prefers-color-scheme: dark)');
  assertStringIncludes(html, 'max-width: 600px');
  assertStringIncludes(html, 'role="presentation"');
  const pre = html.match(/<div style="display:none[^>]*>([\s\S]*?)<\/div>/);
  assert(pre, 'hidden preheader div');
  assert(pre![1]!.startsWith(preheader), 'preheader text first');
  assertFalse(/<script/i.test(html));
  assertFalse(/<link[\s>]/i.test(html));
  assertFalse(/<form/i.test(html));
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    assert(/\balt="[^"]+"/i.test(m[0]!), 'img alt');
  }
  for (const m of html.matchAll(/<a\s/gi)) {
    const chunk = html.slice(m.index!, m.index! + 400);
    assert(/\bstyle="/i.test(chunk), 'inline style on <a');
  }
}

// ---- AC-E1-01 golden byte equality -------------------------------------------------------
const GOLDENS: { name: string; run: () => { subject?: string; html: string; text?: string; headers?: Record<string, string> } }[] = [
  { name: 'nl_weekly', run: () => issueRender(WEEKLY) },
  { name: 'nl_monthly', run: () => issueRender(MONTHLY) },
  {
    name: 'nl_confirm',
    run: () => renderConfirm({
      masked: 'a•••@example.test', secretB64: 'SECRET123', intent: { weekly: true, monthly: true }, site: SITE,
    }),
  },
  { name: 'nl_already', run: () => renderAlready({ prefsToken: 'PREFS', unsubToken: 'UNSUB', site: SITE, fresh: false }) },
  { name: 'nl_fresh', run: () => renderAlready({ prefsToken: 'PREFS', unsubToken: 'UNSUB', site: SITE, fresh: true }) },
];

for (const { name, run } of GOLDENS) {
  Deno.test(`AC-E1-01 golden ${name}: html and text equal fixtures`, () => {
    const r = run();
    assertEquals(r.html, fx(`${name}.html`));
    assertEquals(r.text, fx(`${name}.txt`));
  });
}

Deno.test('AC-E1-01 weekly/monthly subjects and List-Unsubscribe headers unchanged', () => {
  const w = issueRender(WEEKLY);
  assertEquals(w.subject, WEEKLY.subject);
  assertEquals(w.headers, {
    'List-Unsubscribe': `<https://${FN}/functions/v1/newsletter-manage?t=UNSUB>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  });
  const m = issueRender(MONTHLY);
  assertEquals(m.subject, MONTHLY.subject);
});

// ---- AC-E1-02 href / text URL parity -----------------------------------------------------
for (const label of ['weekly', 'monthly', 'confirm', 'already', 'fresh'] as const) {
  Deno.test(`AC-E1-02 ${label}: html href set equals text URLs; tokens in both parts`, () => {
    const r = label === 'weekly' ? issueRender(WEEKLY)
      : label === 'monthly' ? issueRender(MONTHLY)
      : label === 'confirm' ? renderConfirm({
        masked: 'a•••@example.test', secretB64: 'SECRET123', intent: { weekly: true, monthly: true }, site: SITE,
      })
      : renderAlready({ prefsToken: 'PREFS', unsubToken: 'UNSUB', site: SITE, fresh: label === 'fresh' });
    const htmlSet = new Set(htmlHrefs(r.html).map((h) => h && normUrl(h)).filter((x): x is string => x !== null));
    const textUrls = new Set<string>();
    for (const m of (r.text ?? '').matchAll(TEXT_URL)) {
      const n = normUrl(m[0]);
      if (n) textUrls.add(n);
    }
    assertEquals(textUrls, htmlSet);
    for (const tok of ['#c=', 'PREFS', 'UNSUB', 'SECRET123']) {
      if (label === 'confirm' && (tok === 'UNSUB' || tok === 'PREFS')) continue;
      if ((label === 'already' || label === 'fresh') && tok === 'SECRET123') continue;
      if (tok === '#c=' && label !== 'confirm') continue;
      if (label === 'weekly' || label === 'monthly') {
        if (tok === 'SECRET123') continue;
        assertStringIncludes(r.html, tok === 'PREFS' ? '#t=PREFS' : tok === 'UNSUB' ? '#t=UNSUB' : tok);
        assertStringIncludes(r.text!, tok === 'PREFS' ? '#t=PREFS' : tok === 'UNSUB' ? '#t=UNSUB' : tok);
      } else if (label === 'confirm' && (tok === 'SECRET123' || tok === '#c=')) {
        assertStringIncludes(r.html, '#c=SECRET123');
        assertStringIncludes(r.text!, '#c=SECRET123');
      } else if (tok !== 'SECRET123') {
        assertStringIncludes(r.html, '#t=' + tok);
        assertStringIncludes(r.text!, '#t=' + tok);
      }
    }
  });
}

// ---- AC-E1-03 structure ------------------------------------------------------------------
Deno.test('AC-E1-03 structure on weekly, confirm, and ack golden', async () => {
  const w = issueRender(WEEKLY);
  assertStructure(w.html, '5 local picks, Mon Dec 7 – Sun Dec 13.');
  const c = renderConfirm({
    masked: 'a•••@example.test', secretB64: 'SECRET123', intent: { weekly: true, monthly: true }, site: SITE,
  });
  assertStructure(c.html, 'Tap Confirm to start getting our picks. The link works for 7 days.');
  const { ACK_HTML } = await import('../weekly-email/index.ts');
  assertStructure(ACK_HTML, 'We got your message to takedown@truckeevibes.com. We act on requests within 24 hours.');
});

// ---- AC-E1-04 fixed assets only ----------------------------------------------------------
for (const label of ['weekly', 'confirm', 'ack'] as const) {
  Deno.test(`AC-E1-04 no tracking assets in ${label}`, async () => {
    const html = label === 'weekly' ? issueRender(WEEKLY).html
      : label === 'confirm' ? renderConfirm({
        masked: 'a•••@example.test', secretB64: 'SECRET123', intent: { weekly: true, monthly: true }, site: SITE,
      }).html
      : (await import('../weekly-email/index.ts')).ACK_HTML;
    for (const m of html.matchAll(/<img[^>]+src="([^"]+)"/gi)) {
      const s = m[1]!.replace(/&amp;/g, '&');
      assert(ASSET_URLS.includes(s), `img src ${s}`);
      assertFalse(/[?#]/.test(s));
    }
    for (const m of html.matchAll(/url\(([^)]+)\)/gi)) {
      const raw = m[1]!.replace(/^['"]|['"]$/g, '').replace(/&amp;/g, '&');
      assert(ASSET_URLS.includes(raw), `url() ${raw}`);
    }
  });
}

// ---- AC-E1-05 VML buttons ----------------------------------------------------------------
Deno.test('AC-E1-05 bulletproof button counts', async () => {
  const vml = (html: string) => (html.match(/<v:roundrect/gi) ?? []).length;
  const prim = (html: string) => (html.match(/class="btn btn-primary"/g) ?? []).length;
  const ghost = (html: string) => (html.match(/class="btn btn-ghost"/g) ?? []).length;
  const w = issueRender(WEEKLY);
  assertEquals(prim(w.html), 1);
  assertEquals(vml(w.html), prim(w.html) + ghost(w.html));
  const c = renderConfirm({
    masked: 'x', secretB64: 's', intent: { weekly: true, monthly: true }, site: SITE,
  });
  assertEquals(prim(c.html), 1);
  assertEquals(vml(c.html), 1);
  const a = renderAlready({ prefsToken: 'p', unsubToken: 'u', site: SITE, fresh: false });
  assertEquals(prim(a.html) + ghost(a.html), 2);
  assertEquals(vml(a.html), 2);
  const { ACK_HTML } = await import('../weekly-email/index.ts');
  assertEquals((ACK_HTML.match(/<a /g) ?? []).length, 1);
  assertEquals(vml(ACK_HTML), 0);
});

// ---- AC-E1-06 brand colors and wordmark --------------------------------------------------
function hexColors(html: string): string[] {
  return [...html.matchAll(/(?<!&)#([0-9a-fA-F]{3,8})\b/g)].map((m) => `#${m[1]!.toLowerCase()}`);
}
Deno.test('AC-E1-06 brand: only token hex colors; Truckee + wm-v Vibes; no Our pick label', () => {
  for (const html of [issueRender(WEEKLY).html, renderConfirm({
    masked: 'x', secretB64: 's', intent: { weekly: true, monthly: false }, site: SITE,
  }).html]) {
    for (const h of hexColors(html)) assert(ALLOWED_HEX.has(h), `unexpected ${h}`);
    assertStringIncludes(html, 'Truckee<span class="wm-v"');
    assertStringIncludes(html, '>Vibes</span>');
    assertFalse(/\bOur pick\b/i.test(html));
  }
});

// ---- AC-E1-07 tags -----------------------------------------------------------------------
Deno.test('AC-E1-07 Top pick and Free tags', () => {
  const r = issueRender(WEEKLY);
  assertStringIncludes(r.html, 'Top pick');
  assertStringIncludes(r.html, '>Free<');
  assertStringIncludes(r.text!, '(top pick)');
  assertStringIncludes(r.text!, '(free)');
  const v = structuredClone(WEEKLY);
  v.picks = v.picks.map((p) => ({ ...p, rank: 2, free: false }));
  const r2 = issueRender(v);
  assertFalse(r2.html.includes('Top pick'));
  assertFalse(r2.html.includes('>Free<'));
  assertFalse(r2.text!.includes('(free)'));
  const v3 = structuredClone(WEEKLY);
  v3.picks = v3.picks.map((p) => { const q = { ...p }; delete (q as { free?: boolean }).free; return q; });
  const r3 = issueRender(v3);
  assertFalse(r3.html.includes('>Free<'), 'a missing free key shows no Free tag');
  assertFalse(r3.text!.includes('(free)'));
});

// ---- AC-E1-08 size -----------------------------------------------------------------------
Deno.test('AC-E1-08 twelve-pick monthly render under 90_000 bytes', () => {
  const picks = [...MONTHLY.picks];
  while (picks.length < 12) picks.push({ ...picks[picks.length - 1]!, letter: 'Z' + picks.length });
  const big: IssueView = { ...MONTHLY, picks };
  const bytes = new TextEncoder().encode(issueRender(big).html).length;
  assert(bytes < 90_000, `html length ${bytes}`);
});

// ---- AC-E1-09 gate with new footer -------------------------------------------------------
const POSTAL = 'PO Box 1, Truckee CA 96160';
Deno.test('AC-E1-09 gate: sponsored footer needs foot-postal after foot-last inside data-nl=foot', () => {
  const s = structuredClone(WEEKLY);
  s.picks[1]!.content_class = 'sponsored';
  const r = issueRender(s, POSTAL);
  const footIdx = r.html.lastIndexOf('data-nl="foot"');
  assert(footIdx >= 0);
  const foot = r.html.slice(footIdx);
  const lastAt = foot.indexOf('foot-last');
  const postalAt = foot.indexOf('foot-postal');
  assert(lastAt >= 0 && postalAt > lastAt, 'foot-postal follows foot-last in footer');
  assertContentGate(r, { view: s, site: SITE, fnHost: FN, postal: POSTAL, commercial: false });
  const bad = issueRender(s, POSTAL);
  const withBodyPostal = { ...bad, html: bad.html.replace(`<p class="fp foot-postal"`, '<p class="fp"') };
  let err = '';
  try { assertContentGate(withBodyPostal, { view: s, site: SITE, fnHost: FN, postal: POSTAL, commercial: false }); }
  catch (e) { err = (e as Error).message; }
  assertStringIncludes(err, 'sponsored_needs_postal');
  // the postal text moved into the subscribe sentence, with the postal paragraph emptied
  const gate = (html: string, postal: string, base: Rendered = bad) => {
    try { assertContentGate({ ...base, html }, { view: s, site: SITE, fnHost: FN, postal, commercial: false }); return 'pass'; }
    catch (e) { return (e as Error).message; }
  };
  const emptied = bad.html.replace(`>${POSTAL}</p>`, '></p>').replace('You get this because', `${POSTAL} You get this because`);
  assertEquals(gate(emptied, POSTAL), 'content_gate:sponsored_needs_postal');
  // a postal string that already sits inside the brand line, with the postal paragraph emptied
  const r4 = issueRender(s, 'truckeevibes.com');
  assertEquals(gate(r4.html, 'truckeevibes.com', r4), 'pass');
  assertEquals(gate(r4.html.replace('>truckeevibes.com</p>', '></p>'), 'truckeevibes.com', r4), 'content_gate:sponsored_needs_postal');
  // foot-last class removed
  assertEquals(gate(bad.html.replace('class="fp foot-last"', 'class="fp"'), POSTAL), 'content_gate:sponsored_needs_postal');
});