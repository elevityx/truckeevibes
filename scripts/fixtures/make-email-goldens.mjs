// Regenerate supabase/functions/_shared/fixtures/*.html/.txt from the reference renderer.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderIssue, renderConfirm, renderAlready, renderAck } from './email-reference.mjs';

const outDir = fileURLToPath(new URL('../../supabase/functions/_shared/fixtures/', import.meta.url));
const testsFix = fileURLToPath(new URL('../../supabase/tests/fixtures/', import.meta.url));
const SITE = 'https://truckeevibes.com';

const weekly = JSON.parse(readFileSync(`${testsFix}/nl_view_weekly.json`, 'utf8'));
const monthly = JSON.parse(readFileSync(`${testsFix}/nl_view_monthly.json`, 'utf8'));

const issueArgs = { masked: 'a•••@example.test', prefsToken: 'PREFS', unsubToken: 'UNSUB', site: SITE, postal: null };

const w = renderIssue({ view: weekly, ...issueArgs });
const m = renderIssue({ view: monthly, ...issueArgs });
const confirm = renderConfirm({
  masked: 'a•••@example.test', secretB64: 'SECRET123', intent: { weekly: true, monthly: true }, site: SITE,
});
const already = renderAlready({ prefsToken: 'PREFS', unsubToken: 'UNSUB', site: SITE, fresh: false });
const fresh = renderAlready({ prefsToken: 'PREFS', unsubToken: 'UNSUB', site: SITE, fresh: true });
const ack = renderAck();

const pairs = [
  ['nl_weekly', w],
  ['nl_monthly', m],
  ['nl_confirm', confirm],
  ['nl_already', already],
  ['nl_fresh', fresh],
  ['td_ack', ack],
];

for (const [name, r] of pairs) {
  writeFileSync(`${outDir}/${name}.html`, r.html);
  if (r.text !== undefined) writeFileSync(`${outDir}/${name}.txt`, r.text);
  console.log(name, r.html.length, r.text?.length ?? 0);
}