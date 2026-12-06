// Generates scripts/fixtures/food-drink-s1.json (#192 Food & drink, Slice 1) from the approved Dec 5 snapshot and the approved
// after-list. `after` comes from the vault OUTPUT file (beforeafter_r2_2026-12-05.out), never from the new code, so the code is
// tested against the list the owner approved. Public data only (the public events.json).
//
//   cp "<vault>/10 - Projects/P-TruckeeVibes/Assets/FoodDrink_S1/{events-2026-12-05T0537Z.json,beforeafter_r2_2026-12-05.out}" .build/
//   node scripts/fixtures/make-food-drink-s1.mjs
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SNAP = join(ROOT, '.build', 'events-2026-12-05T0537Z.json');
const OUT = join(ROOT, '.build', 'beforeafter_r2_2026-12-05.out');
const LO = '2026-12-06';
const HI = '2027-01-04';
const SNAP_SHA_PREFIX = 'fb0c6810';

const raw = readFileSync(SNAP);
const sha = createHash('sha256').update(raw).digest('hex');
if (!sha.startsWith(SNAP_SHA_PREFIX)) throw new Error(`snapshot sha ${sha} does not start with ${SNAP_SHA_PREFIX}`);
const doc = JSON.parse(raw.toString('utf8'));

// Pacific day, fixed -08:00 exactly as the approved python script does (the whole window and every snapshot start are PST).
const pacificDate = (iso) => new Date(Date.parse(iso) - 8 * 3_600_000).toISOString().slice(0, 10);
function span(e) {
  if (e.allDay && e.startDate) return [e.startDate, e.endDate || e.startDate];
  const s = pacificDate(e.startsAt);
  return [s, e.endsAt ? pacificDate(e.endsAt) : s];
}
const win = doc.events
  .filter((e) => { const [s, en] = span(e); return s <= HI && en >= LO; })
  .sort((a, b) => (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : a.title < b.title ? -1 : a.title > b.title ? 1 : 0));

// the approved JOINS block: `  date | title | venue | why | main | secondaries | sources`
const text = readFileSync(OUT, 'utf8');
const block = /JOINS \((\d+)\)\n([\s\S]*?)\n\nBLOCKED/.exec(text);
if (!block) throw new Error('no JOINS block');
const lines = block[2].split('\n').map((l) => l.trim()).filter(Boolean);
if (lines.length !== Number(block[1])) throw new Error('JOINS count mismatch');
const joins = new Map();
for (const l of lines) {
  const p = l.split(' | ');
  if (p.length !== 7) throw new Error(`bad JOINS line: ${l}`);
  const [date, title, venue, why, main, , sources] = p;
  const k = [date, title, venue, sources].join('|');
  if (joins.has(k)) throw new Error(`duplicate JOINS key ${k}`);
  joins.set(k, { why: why.startsWith('title:') ? 'title_kw' : why.startsWith('venue:') ? 'venue_kind' : null, main });
}

const rows = win.map((e) => {
  const k = [span(e)[0], e.title, e.venue || '-', e.sources.join('; ')].join('|');
  const j = joins.get(k);
  if (j) joins.delete(k);
  const before = [...e.categories];
  const after = j && !before.includes('food-drink') ? [...before, 'food-drink'] : before;
  return {
    id: e.id, title: e.title, venue: e.venue, sources: e.sources, age: e.age, startsAt: e.startsAt, endsAt: e.endsAt,
    allDay: e.allDay, startDate: e.startDate, endDate: e.endDate, before, after, why: j ? j.why : null,
  };
});
if (joins.size) throw new Error(`unmatched JOINS rows: ${[...joins.keys()].join(' ; ')}`);

const ADULT = new Set(['18_plus', '21_plus']);
const LISTS = {
  all: () => true,
  art: (c) => c.includes('arts'),
  music: (c) => c.includes('music'),
  '21-plus': (c, a) => a === '21_plus',
  kids: (c, a) => c.includes('kids') && !ADULT.has(a),
  family: (c, a) => (c.includes('family') || c.includes('kids') || a === 'all_ages' || a === 'family') && !ADULT.has(a),
  outdoors: (c) => c.includes('outdoors'),
  'food-drink': (c) => c.includes('food-drink'),
};
const count = (key) => Object.fromEntries(Object.entries(LISTS).map(([s, f]) => [s, rows.filter((r) => f(r[key], r.age)).length]));
const meta = {
  source: 'events-2026-12-05T0537Z.json', sha256: sha, builtAt: doc.builtAt, window: [LO, HI],
  rows: rows.length, whyNonNull: rows.filter((r) => r.why).length, before: count('before'), after: count('after'),
};
// the approved table in the .out file must equal what we computed
for (const [slug, key] of [['art', 'art'], ['music', 'music'], ['21-plus', '21-plus'], ['kids', 'kids'], ['family', 'family'], ['outdoors', 'outdoors'], ['food-drink', 'food-drink']]) {
  const m = new RegExp(`^\\s+${slug.replace('+', '\\+')}\\s+(\\d+)\\s+(\\d+)$`, 'm').exec(text);
  if (!m || Number(m[1]) !== meta.before[key] || Number(m[2]) !== meta.after[key]) throw new Error(`count mismatch for ${slug}: ${m?.[0]} vs ${meta.before[key]}/${meta.after[key]}`);
}
writeFileSync(join(ROOT, 'scripts', 'fixtures', 'food-drink-s1.json'), `${JSON.stringify({ meta, rows }, null, 1)}\n`);
console.log(JSON.stringify(meta));
