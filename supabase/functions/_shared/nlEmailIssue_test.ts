// Newsletter N3 issue templates and content gate (Spec §6.4, §7.4, §7.5; AC-N3-12, -13, -14, -15).
// The fixture views are the exact views 46_newsletter_send.test.sql materializes from its rows (that suite compares them), so the
// golden emails below describe a real issue. Goldens: fixtures/nl_weekly.html/.txt, nl_monthly.html/.txt (generated once from the
// template, reviewed against mockup screens 5 and 6, then frozen).
import { assert, assertEquals, assertStringIncludes, assertThrows } from '@std/assert';
import { assertContentGate, type IssueView, lineOk, renderAlready, renderConfirm, renderIssue, type Rendered } from './nlEmail.ts';

const fx = (name: string) => Deno.readTextFileSync(new URL(name.endsWith('.json') ? `../../tests/fixtures/${name}` : `./fixtures/${name}`, import.meta.url));
const WEEKLY: IssueView = JSON.parse(fx('nl_view_weekly.json'));
const MONTHLY: IssueView = JSON.parse(fx('nl_view_monthly.json'));
const EXPECTED = JSON.parse(fx('nl_issue_expected.json'));
const SITE = 'https://truckeevibes.com';
const FN = 'fixture-project.supabase.test';
const POSTAL = 'PO Box 1, Truckee CA 96160';

function render(view: IssueView, postal: string | null = null): Rendered {
  return renderIssue({ view, masked: 'a•••@example.test', prefsToken: 'PREFS', unsubToken: 'UNSUB', site: SITE, fnHost: FN, postal });
}
function gate(r: Rendered, view: IssueView, postal: string | null = null, commercial = false): string {
  try {
    assertContentGate(r, { view, site: SITE, fnHost: FN, postal, commercial });
    return 'pass';
  } catch (e) {
    return (e as Error).message;
  }
}
const clone = (v: IssueView): IssueView => structuredClone(v);

// ---- AC-N3-13 / -14 golden templates ---------------------------------------------------------------------------------
Deno.test('AC-N3-13 weekly HTML and text equal the frozen fixtures; subject; exact footer; no postal line', () => {
  const r = render(WEEKLY);
  assertEquals(r.html, fx('nl_weekly.html'));
  assertEquals(r.text, fx('nl_weekly.txt'));
  assertEquals(r.subject, EXPECTED.subject.weekly);
  assert(r.text.endsWith(EXPECTED.footer_text.weekly + '\n'), 'text footer is exact and last');
  assertStringIncludes(r.html, 'You get this because you subscribed to TruckeeVibes picks at a•••@example.test.');
  assertStringIncludes(r.html, 'Every event links to its organizer; check details there.');
  assertStringIncludes(r.html, 'foot-last');
  assertStringIncludes(r.html, 'TruckeeVibes · truckeevibes.com · picked by a local, no ads');
  assert(!r.text.includes('PO Box') && !r.html.includes('PO Box'), 'no postal line');
  assertEquals(gate(r, WEEKLY), 'pass');
});

Deno.test('AC-N3-14 monthly HTML and text equal the frozen fixtures; ISO-week groups inside the month; subject', () => {
  const r = render(MONTHLY);
  assertEquals(r.html, fx('nl_monthly.html'));
  assertEquals(r.text, fx('nl_monthly.txt'));
  assertEquals(r.subject, EXPECTED.subject.monthly);
  const heads = ['Jan 1 – 3', 'Jan 4 – 10', 'Jan 11 – 17', 'Jan 25 – 31'];
  let at = -1;
  for (const h of heads) {
    const i = r.html.indexOf(h);
    assert(i > at, `group heading ${h} in order`);
    at = i;
  }
  assert(!r.html.includes('Jan 18 – 24'), 'an empty week has no heading');
  assert(!r.text.includes('Every event links to its organizer'), 'the organizer line is weekly only');
  assertEquals(gate(r, MONTHLY), 'pass');
});

Deno.test('templates: every interpolated value is HTML-escaped; Pacific times; all-day and no-venue picks', () => {
  const v = clone(WEEKLY);
  v.picks[0].title = 'Rock & Roll "Night" \'26';
  v.picks[0].line = 'Tom & Jerry play "live" tonight.';
  const r = render(v);
  assertStringIncludes(r.html, 'Rock &amp; Roll &quot;Night&quot; &#39;26');
  assertStringIncludes(r.html, 'Tom &amp; Jerry play &quot;live&quot; tonight.');
  assertStringIncludes(r.text, 'Rock & Roll "Night" \'26');
  assertStringIncludes(r.text, 'WED DEC 9 · 8 pm');
  assertStringIncludes(r.text, 'Nl Send Hall · Truckee');
  assertStringIncludes(r.text, 'FRI DEC 11 · 12:15 pm');
  assertStringIncludes(r.text, 'SUN DEC 13 · All day');
  assertStringIncludes(r.text, 'SAT DEC 12 · 8 am\nPancake');
  assertStringIncludes(r.text, 'Truckee\nPancakes next');                // no venue on pancake row
});

// ---- AC-N3-15 headers ------------------------------------------------------------------------------------------------
Deno.test('AC-N3-15 issue mail: exactly one https List-Unsubscribe (no mailto) and List-Unsubscribe-Post; transactional mail has neither', () => {
  const r = render(WEEKLY);
  assertEquals(r.headers, {
    'List-Unsubscribe': `<https://${FN}/functions/v1/newsletter-manage?t=UNSUB>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  });
  assert(!/mailto:/i.test(r.headers['List-Unsubscribe']));
  assertEquals((r.headers['List-Unsubscribe'].match(/<https:\/\//g) ?? []).length, 1);
  const c = renderConfirm({ masked: 'a•••@example.test', secretB64: 'abc', intent: { weekly: true, monthly: true }, site: SITE });
  const a = renderAlready({ prefsToken: 'p', unsubToken: 'u', site: SITE, fresh: false });
  assertEquals(c.headers, {});
  assertEquals(a.headers, {});
});

// ---- AC-N3-12 content gate truth table -------------------------------------------------------------------------------
Deno.test('AC-N3-12 row 1: editorial picks, commercial false, clean lines and links -> pass (postal null and set)', () => {
  assertEquals(gate(render(WEEKLY), WEEKLY), 'pass');
  assertEquals(gate(render(WEEKLY, POSTAL), WEEKLY, POSTAL), 'pass');
});

Deno.test('AC-N3-12 row 2: a line or a non-null intro failing nl_line_ok -> lint (postal null and set); a null intro is not linted', () => {
  const v = clone(WEEKLY);
  v.picks[2].line = '50% off tickets!!';
  assertEquals(gate(render(v), v), 'content_gate:lint');
  assertEquals(gate(render(v, POSTAL), v, POSTAL), 'content_gate:lint');
  const i = clone(WEEKLY);
  i.intro = '50% off!!';
  assertEquals(gate(render(i), i), 'content_gate:lint');
  assertEquals(gate(render(i, POSTAL), i, POSTAL), 'content_gate:lint');
  const ok = clone(WEEKLY);
  ok.intro = null;
  assertEquals(gate(render(ok), ok), 'pass');
  const good = clone(WEEKLY);
  good.intro = 'Snowplay opens and a bass legend plays.';
  assertEquals(gate(render(good), good), 'pass');
});

Deno.test('AC-N3-12 row 3: sponsored pick or commercial -> sponsored_needs_postal without postal; with postal it renders in the footer and passes', () => {
  const s = clone(WEEKLY);
  s.picks[1].content_class = 'sponsored';
  assertEquals(gate(render(s), s), 'content_gate:sponsored_needs_postal');
  assertEquals(gate(render(WEEKLY), WEEKLY, null, true), 'content_gate:sponsored_needs_postal');
  const r = render(s, POSTAL);
  assert(r.text.endsWith(`TruckeeVibes · truckeevibes.com · picked by a local, no ads\n${POSTAL}\n`), 'postal is the footer\'s last line');
  assertStringIncludes(r.html, POSTAL);
  const footIdx = r.html.lastIndexOf('data-nl="foot"');
  const foot = r.html.slice(footIdx);
  assert(foot.includes('foot-last') && foot.includes('foot-postal'));
  assert(foot.indexOf('foot-postal') > foot.indexOf('foot-last'), 'AC-E1-09 foot-postal after foot-last');
  assertEquals(gate(r, s, POSTAL), 'pass');
  assertEquals(gate(render(WEEKLY, POSTAL), WEEKLY, POSTAL, true), 'pass');
  // postal set in the gate but missing from the rendered footer -> refused
  assertEquals(gate(render(s), s, POSTAL), 'content_gate:sponsored_needs_postal');
});

Deno.test('AC-N3-12 row 4: a same-host different-path URL -> link_class; any path on the site origin passes', () => {
  const r = render(WEEKLY);
  const bad = { ...r, html: r.html.replace('href="https://organizer.example.test/show"', 'href="https://organizer.example.test/other"') };
  assert(bad.html !== r.html, 'fixture link replaced');
  assertEquals(gate(bad, WEEKLY), 'content_gate:link_class');
  assertEquals(gate(bad, WEEKLY, POSTAL), 'content_gate:link_class');
  const site = { ...r, html: r.html + '<a href="https://truckeevibes.com/any/path/?x=1">x</a>' };
  assertEquals(gate(site, WEEKLY), 'pass');
  const normalized = { ...r, html: r.html + '<a href="HTTPS://Organizer.Example.test:443/show#frag">x</a>' };
  assertEquals(gate(normalized, WEEKLY), 'pass', 'scheme/host case, default port and fragment are normalized');
  const otherFn = { ...r, html: r.html + `<a href="https://${FN}/functions/v1/newsletter-subscribe">x</a>` };
  assertEquals(gate(otherFn, WEEKLY), 'content_gate:link_class', 'only the one-click path on the function host');
});

Deno.test('AC-N3-12 row 5: ?ref=abc and a foreign utm_source -> affiliate; utm_source=truckeevibes passes', () => {
  for (const url of ['https://organizer.example.test/show?ref=abc', 'https://organizer.example.test/show?utm_source=other',
                     'https://organizer.example.test/show?irclickid=1', 'https://organizer.example.test/show?AFF=1']) {
    const v = clone(WEEKLY);
    v.picks[0].url = url;
    assertEquals(gate(render(v), v), 'content_gate:affiliate', url);
    assertEquals(gate(render(v, POSTAL), v, POSTAL), 'content_gate:affiliate', url);
  }
  assertEquals(gate(render(WEEKLY), WEEKLY), 'pass', 'the fixture holds utm_source=truckeevibes');
});

// ---- Amendment N3a-3 / AC-N3-32 utm attribution on site/event links (frozen in the view; the gate accepts exactly the three keys)
const UTM = (c: string) => `utm_source=newsletter&utm_medium=email&utm_campaign=${c}`;
const hrefsOf = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));
const utmKeys = (u: URL) => [...u.searchParams.keys()].filter((k) => /^utm_/i.test(k));

for (const [name, view, campaign] of [['weekly', WEEKLY, 'W-2026-12-07'], ['monthly', MONTHLY, 'M-2027-01']] as const) {
  Deno.test(`AC-N3-32 ${name} golden: every site/event link carries exactly the three utm keys with the issue code; token and organizer links none`, () => {
    const r = render(view);
    const siteHrefs = new Set<string>();
    for (const h of hrefsOf(r.html)) {
      const u = new URL(h);
      if (u.origin === SITE && !u.pathname.startsWith('/newsletter/')) {
        siteHrefs.add(u.href.replace(/&amp;/g, '&'));
        assertEquals(utmKeys(u), ['utm_source', 'utm_medium', 'utm_campaign'], h);
        assertEquals([u.searchParams.get('utm_source'), u.searchParams.get('utm_medium'), u.searchParams.get('utm_campaign')],
          ['newsletter', 'email', campaign], h);
      } else if (u.origin === SITE) {
        assertEquals(utmKeys(u), [], `token link ${h}`);
      } else {
        assert(view.picks.some((p) => p.url === h), `off-site link ${h} is the frozen view URL unchanged`);
        assert(u.searchParams.get('utm_source') !== 'newsletter' && !u.searchParams.has('utm_campaign'), `no utm added to ${h}`);
      }
    }
    assertEquals(siteHrefs.size, view.picks.filter((p) => p.url_class === 'site').length + 1, 'site picks + the see-all link (VML twin deduped)');
    assertStringIncludes(r.html, `class="btn btn-primary" href="https://truckeevibes.com/?${UTM(campaign).replace(/&/g, '&amp;')}"`);
    assertStringIncludes(r.text, `See all on truckeevibes.com: https://truckeevibes.com/?${UTM(campaign)}\n`);
    for (const p of view.picks.filter((x) => x.url_class === 'site')) assert(p.url.endsWith(`&${UTM(campaign)}`), p.url);
    assert(!/utm_/i.test(r.headers['List-Unsubscribe']!), 'List-Unsubscribe carries no utm key');
    assert(!/(manage|unsubscribed)\/[^\s"]*utm_/i.test(r.html + r.text), 'manage/unsub links carry no utm key');
    assertEquals(gate(r, view), 'pass');
  });
}

Deno.test('AC-N3-32 the see-all link is the frozen view URL (not rebuilt from the site origin)', () => {
  const v = clone(WEEKLY);
  v.cta_url = 'https://truckeevibes.com/?utm_source=newsletter&utm_medium=email&utm_campaign=W-2026-12-07&x=frozen';
  const r = render(v);
  assertStringIncludes(r.html, 'class="btn btn-primary" href="https://truckeevibes.com/?utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=W-2026-12-07&amp;x=frozen"');
  assertStringIncludes(r.text, 'See all on truckeevibes.com: https://truckeevibes.com/?utm_source=newsletter&utm_medium=email&utm_campaign=W-2026-12-07&x=frozen\n');
});

Deno.test('AC-N3-32 gate: a utm campaign that differs from the frozen view is refused; a rehearsal code maps to its issue code', () => {
  const r = render(WEEKLY);
  const swap = (from: string, to: string) => ({ ...r, html: r.html.split(from).join(to), text: r.text.split(from).join(to) });
  assertEquals(gate(swap('utm_campaign=W-2026-12-07', 'utm_campaign=W-2026-12-14'), WEEKLY), 'content_gate:affiliate', 'campaign differs');
  assertEquals(gate(swap('utm_campaign=W-2026-12-07', 'utm_campaign=W-2026-12-07-R1'), WEEKLY), 'content_gate:affiliate',
    'the rehearsal suffix never reaches the campaign');
  const reh = clone(WEEKLY);
  reh.code = 'W-2026-12-07-R2';
  assertEquals(gate(render(reh), reh), 'pass', 'rehearsal W-2026-12-07-R2: campaign W-2026-12-07 passes');
  const other = clone(WEEKLY);
  other.code = 'W-2026-12-14';
  assertEquals(gate(r, other), 'content_gate:affiliate', 'the same mail checked against another issue view is refused');
});

Deno.test('AC-N3-32 gate: exactly the three keys with their values on site links; any other added key still fails', () => {
  const r = render(WEEKLY);
  const add = (href: string) => gate({ ...r, html: r.html + `<a href="${href}">x</a>` }, WEEKLY);
  const C = 'utm_campaign=W-2026-12-07';
  assertEquals(add(`https://truckeevibes.com/?utm_source=newsletter&amp;utm_medium=email&amp;${C}`), 'pass');
  for (const h of [
    `https://truckeevibes.com/?utm_source=other&amp;utm_medium=email&amp;${C}`,
    `https://truckeevibes.com/?utm_source=newsletter&amp;utm_medium=social&amp;${C}`,
    `https://truckeevibes.com/?utm_source=newsletter&amp;utm_medium=email&amp;${C}&amp;utm_content=hero`,
    `https://truckeevibes.com/?utm_source=newsletter&amp;utm_medium=email&amp;${C}&amp;utm_source=newsletter`,
    `https://truckeevibes.com/?utm_source=newsletter&amp;${C}`,
    `https://truckeevibes.com/?utm_term=x`,
    `https://truckeevibes.com/?UTM_SOURCE=newsletter&amp;utm_medium=email&amp;${C}`,
    `https://truckeevibes.com/?utm_source=newsletter&amp;utm_medium=email&amp;${C}&amp;ref=abc`,
    `https://truckeevibes.com/newsletter/manage/?utm_source=newsletter&amp;utm_medium=email&amp;${C}#t=PREFS`,
    `https://${FN}/functions/v1/newsletter-manage?t=UNSUB&amp;utm_source=newsletter&amp;utm_medium=email&amp;${C}`,
    `https://organizer.example.test/show?utm_source=newsletter&amp;utm_medium=email&amp;${C}`,
  ]) assertEquals(add(h), 'content_gate:affiliate', h);
});

Deno.test('AC-N3-12 row 6: javascript: -> scheme; an event URL stored as http is allowed as is', () => {
  const r = render(WEEKLY);
  const js = { ...r, html: r.html + '<a href="javascript:alert(1)">x</a>' };
  assertEquals(gate(js, WEEKLY), 'content_gate:scheme');
  assertEquals(gate(js, WEEKLY, POSTAL), 'content_gate:scheme');
  const plain = { ...r, html: r.html + '<a href="http://truckeevibes.com/">x</a>' };
  assertEquals(gate(plain, WEEKLY), 'content_gate:scheme', 'http is allowed only for a stored event URL');
  const v = clone(WEEKLY);
  v.picks[4].url = 'http://library.example.test/crafts';
  assertEquals(gate(render(v), v), 'pass');
});

Deno.test('AC-N3-12 row 7: a URL in the text part that is not among the HTML links -> text_link', () => {
  const r = render(WEEKLY);
  const t = { ...r, text: r.text + '\nMore: https://elsewhere.example.test/x\n' };
  assertEquals(gate(t, WEEKLY), 'content_gate:text_link');
  assertEquals(gate(t, WEEKLY, POSTAL), 'content_gate:text_link');
});

// ---- Amendment N3a-1 #4: the gate checks every item of its contract on the rendered output, not only the renderer's own forms
Deno.test('Amendment N3a-1 gate probes: single-quoted foreign href -> link_class; single-quoted affiliate -> affiliate', () => {
  const r = render(WEEKLY);
  assertEquals(gate({ ...r, html: r.html + "<a href='https://elsewhere.example.test/x'>x</a>" }, WEEKLY), 'content_gate:link_class');
  assertEquals(gate({ ...r, html: r.html + "<a href='https://organizer.example.test/show?ref=abc'>x</a>" }, WEEKLY), 'content_gate:affiliate');
  assertEquals(gate({ ...r, html: r.html + '<a href=https://elsewhere.example.test/y>x</a>' }, WEEKLY), 'content_gate:link_class',
    'unquoted foreign href');
});

Deno.test('Amendment N3a-1 gate probes: unquoted (and single-quoted) javascript: href -> scheme', () => {
  const r = render(WEEKLY);
  assertEquals(gate({ ...r, html: r.html + '<a href=javascript:alert(1)>x</a>' }, WEEKLY), 'content_gate:scheme');
  assertEquals(gate({ ...r, html: r.html + "<a HREF = 'javascript:alert(1)'>x</a>" }, WEEKLY), 'content_gate:scheme');
});

Deno.test('Amendment N3a-1 gate probes: an unlisted URL of any scheme in a rendered title -> text_link', () => {
  for (const t of ['Swap meet ftp://files.example.test/list', 'Gallery night www.gallery.example.test', 'Call tel:5305550100 now',
                   'Mail mailto:host@example.test today']) {
    const v = clone(WEEKLY);
    v.picks[1].title = t;
    assertEquals(gate(render(v), v), 'content_gate:text_link', t);
  }
  const ok = clone(WEEKLY);
  ok.picks[1].title = 'Re:Union night at 8:00';
  assertEquals(gate(render(ok), ok), 'pass', 'a colon in a title is not a URL');
});

// ---- Amendment N3a-2 #3 (recheck P2): the href is read the way a browser decodes it, and every URL form a mail client would follow
// in the text part counts
Deno.test('Amendment N3a-2 gate probes: a character reference in an href is decoded like HTML (numeric, hex, no semicolon)', () => {
  const r = render(WEEKLY);
  for (const h of ['https://truckeevibes.com/?r&#101;f=abc', 'https://truckeevibes.com/?r&#x65;f=abc', 'https://truckeevibes.com/?r&#101f=abc',
                   "https://truckeevibes.com/?&#x61;ff=1"]) {
    assertEquals(gate({ ...r, html: r.html + `<a href="${h}">x</a>` }, WEEKLY), 'content_gate:affiliate', h);
  }
  assertEquals(gate({ ...r, html: r.html + '<a href="https&#58;//elsewhere.example.test/x">x</a>' }, WEEKLY), 'content_gate:link_class');
  assertEquals(gate({ ...r, html: r.html + '<a href="&#106;avascript:alert(1)">x</a>' }, WEEKLY), 'content_gate:scheme');
  assertEquals(gate({ ...r, html: r.html + '<a href="https&colon;//elsewhere.example.test/x">x</a>' }, WEEKLY), 'content_gate:scheme',
    'a named reference the gate does not decode is refused, not passed');
  assertEquals(gate({ ...r, html: r.html + '<a href="https://truckeevibes.com/?a=1&amp;b=2">x</a>' }, WEEKLY), 'pass', '&amp; stays allowed');
});

Deno.test('Amendment N3a-2 gate probes: special-scheme URLs without "//" in the text part -> text_link', () => {
  for (const t of ['Swap https:/elsewhere.example.test/x', 'Swap http:elsewhere.example.test', 'Swap HTTPS:\\elsewhere.example.test\\x',
                   'Swap ftp:/files.example.test/x']) {
    const v = clone(WEEKLY);
    v.picks[1].title = t;
    assertEquals(gate(render(v), v), 'content_gate:text_link', t);
  }
});

// ---- Amendment N3a-4 #2 (Bugbot @ c0bd4e7): a non-http scheme counts as a URL only when its body follows the colon directly
Deno.test('Amendment N3a-4 gate probes: a scheme name used as a title prefix ("Data: ...") is not a URL -> pass', () => {
  for (const t of ['Data: weekly snow report', 'SMS: text alerts', 'File: the town archive', 'Tel: call ahead for seats',
                   'Mailto: write in', 'JavaScript: a beginners talk', 'VBScript: legacy night', 'FTP: a history talk',
                   'WS: west shore meetup', 'Data:  double space', 'Tel: +1 is the country code', 'SMS: 2 alerts a week']) {
    const v = clone(WEEKLY);
    v.picks[1].title = t;
    assertEquals(gate(render(v), v), 'pass', t);
  }
});

Deno.test('Amendment N3a-4 gate probes: the real non-http schemes with a body -> text_link', () => {
  for (const t of ['Map data:text/html;base64,PGI+eDwvYj4=', 'Inline data:,hello', 'Open file:/etc/passwd', 'Open file:///etc/passwd',
                   'Open FILE:\\\\host\\share', 'Text sms:+15305550100', 'Text SMS:5305550100', 'Call tel:+15305550100',
                   'Call tel:5305550100 now', 'Run javascript:alert(1)', 'Run vbscript:msgbox(1)', 'Mail mailto:host@example.test',
                   'Swap ftp:files.example.test', 'Live wss:/socket.example.test/x']) {
    const v = clone(WEEKLY);
    v.picks[1].title = t;
    assertEquals(gate(render(v), v), 'content_gate:text_link', t);
  }
});

Deno.test('Amendment N3a-1 gate probes: commercial with the postal address only in the body (not the footer) -> sponsored_needs_postal', () => {
  const v = clone(WEEKLY);
  v.intro = `Find us at ${POSTAL} anytime.`;
  const r = render(v);                                  // rendered without a footer postal line
  assertStringIncludes(r.html, POSTAL);
  assertStringIncludes(r.text, POSTAL);
  assertEquals(gate(r, v, POSTAL, true), 'content_gate:sponsored_needs_postal');
  const s = clone(WEEKLY);
  s.picks[1].content_class = 'sponsored';
  s.picks[1].line = `Visit ${POSTAL} for more.`;
  assertEquals(gate(render(s), s, POSTAL), 'content_gate:sponsored_needs_postal');
  assertEquals(gate(render(v, POSTAL), v, POSTAL, true), 'pass', 'with the footer postal line it passes');
});

Deno.test('nl_line_ok parity: the TS lint agrees with the shared vectors (supabase/tests/fixtures/nl_line_ok.json)', () => {
  const vec = JSON.parse(Deno.readTextFileSync(new URL('../../tests/fixtures/nl_line_ok.json', import.meta.url)));
  for (const s of vec.ok) assertEquals(lineOk(s), true, s);
  for (const s of vec.bad) assertEquals(lineOk(s), false, s);
  assertThrows(() => assertContentGate(render({ ...clone(WEEKLY), picks: [] }), { view: { ...clone(WEEKLY), picks: [] }, site: SITE, fnHost: FN, postal: null, commercial: false }),
    Error, 'content_gate:empty');
});
