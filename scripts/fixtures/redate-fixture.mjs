// Lighthouse input (test:lhci): the visual fixture moved forward by whole days so its builtAt is today (Pacific).
// The fixture is dated 2026-10-15 for the pixel tests' frozen clock. Lighthouse cannot freeze the page clock, so on the
// stale fixture the client drops every past event right after hydration (Our picks and the day list collapse), which is a
// state production only reaches when the snapshot is out of date. Usage: node scripts/fixtures/redate-fixture.mjs [outDir]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DAY = 86_400_000;
const SRC = 'scripts/fixtures';

/** Whole days from the fixture's Pacific build day to today's Pacific day. */
export function dayShift(builtAt, now = Date.now()) {
  const pacific = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  return Math.round((Date.parse(`${pacific(now)}T00:00:00Z`) - Date.parse(`${pacific(Date.parse(builtAt))}T00:00:00Z`)) / DAY);
}

const shiftIso = (iso, days) => (iso ? new Date(Date.parse(iso) + days * DAY).toISOString() : iso);
const shiftDate = (ymd, days) => (ymd ? new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10) : ymd);

function shiftManifestPage(p, days) {
  if (p.pageState === 'upcoming') return p;
  return {
    ...p,
    startsAt: shiftIso(p.startsAt, days),
    endsAt: shiftIso(p.endsAt, days),
    startDate: shiftDate(p.startDate, days),
    endDate: shiftDate(p.endDate, days),
  };
}

export function redate(snapshot, picks, days, manifest = null) {
  const out = {
    snapshot: {
      ...snapshot,
      builtAt: shiftIso(snapshot.builtAt, days),
      events: snapshot.events.map((e) => ({ ...e, startsAt: shiftIso(e.startsAt, days), endsAt: shiftIso(e.endsAt, days), startDate: shiftDate(e.startDate, days), endDate: shiftDate(e.endDate, days) })),
    },
    picks: { ...picks, weekOf: shiftDate(picks.weekOf, days) },
    manifest: null,
  };
  if (manifest) {
    out.manifest = {
      ...manifest,
      pages: manifest.pages.map((p) => shiftManifestPage(p, days)),
    };
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = process.argv[2] ?? '.build/lhci';
  const snapshot = JSON.parse(readFileSync(join(SRC, 'snapshot-visual.json'), 'utf8'));
  const picks = JSON.parse(readFileSync(join(SRC, 'picks-visual.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(join(SRC, 'event-pages-visual.json'), 'utf8'));
  const days = dayShift(snapshot.builtAt);
  const r = redate(snapshot, picks, days, manifest);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'snapshot-visual.json'), JSON.stringify(r.snapshot, null, 1) + '\n');
  writeFileSync(join(out, 'picks-visual.json'), JSON.stringify(r.picks, null, 1) + '\n');
  writeFileSync(join(out, 'event-pages-visual.json'), JSON.stringify(r.manifest, null, 1) + '\n');
  console.log(`redate-fixture: +${days} days → ${r.snapshot.builtAt} (${out})`);
}
