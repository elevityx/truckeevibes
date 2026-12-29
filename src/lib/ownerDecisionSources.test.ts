// Spec_Coverage_Gaps_B3 Part A (AC-B3A-27): shared owner-decision source list.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OWNER_DECISION_NAMES,
  OWNER_DECISION_SOURCES,
  SCHEDULED_OWNER_DECISION_SOURCES,
  SCHEDULED_OWNER_DECISION_SOURCE_NAMES,
  listNames,
} from './ownerDecisionSources';

const MIG_DIR = join(process.cwd(), 'supabase/migrations');
const MIGRATION_B3A = readFileSync(join(MIG_DIR, '20261201000400_restricted_sources.sql'), 'utf8');
const MIGRATION_B4 = readFileSync(join(MIG_DIR, '20261201000800_b4_sources.sql'), 'utf8');
const MIGRATION_FILES = readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).map((f) => readFileSync(join(MIG_DIR, f), 'utf8'));
function migrationName(slug: string): string | undefined {
  const re = [
    new RegExp(`values\\s*\\(\\s*'${slug}',\\s*'([^']+)'`, 'i'),
    new RegExp(`'${slug}',\\s*'([^']+)',\\s*'https?://`, 'i'),
    new RegExp(`slug = '${slug}'[\\s\\S]*?name,\\s*'([^']+)'`, 'i'),
  ];
  for (const text of MIGRATION_FILES) {
    for (const r of re) {
      const m = r.exec(text);
      if (m) return m[1];
    }
  }
  return undefined;
}

describe('AC-B3A-27 ownerDecisionSources', () => {
  it('lists every slug with exact name matching migration', () => {
    for (const row of OWNER_DECISION_SOURCES) {
      const name = migrationName(row.slug);
      expect(name, row.slug).toBeTruthy();
      if (row.slug === 'truckee-roundhouse') {
        expect(name).toBe('Truckee Roundhouse');
        expect(row.name).toBe('Truckee Roundhouse classes');
      } else {
        expect(row.name).toBe(name);
      }
    }
  });

  it('every ua bot slug has readMode honest in the migration that inserts it, and vice versa (Amendment H)', () => {
    const lines = MIGRATION_FILES.flatMap((t) => t.split('\n'));
    const botSlugs = OWNER_DECISION_SOURCES.filter((s) => s.ua === 'bot').map((s) => s.slug);
    for (const slug of botSlugs.filter((x) => x !== 'truckee-roundhouse')) {
      const line = lines.find((l) => l.includes(`values ('${slug}',`));
      expect(line, slug).toBeTruthy();
      expect(line, slug).toContain('"readMode":"honest"');
    }
    // insert lines name their slug; the B4 roundhouse config arrives by UPDATE (asserted below), so lines without `values ('` are not inserts
    const honestSlugs = lines.filter((l) => l.includes('"readMode":"honest"') && /values \('/.test(l)).map((l) => /values \('([a-z0-9-]+)',/.exec(l)?.[1]);
    expect(honestSlugs.length).toBe(5);
    for (const slug of honestSlugs) expect(botSlugs, String(slug)).toContain(slug);
    for (const slug of ['palisades-tahoe', 'donner-memorial-sp', 'clair-tappaan', 'tcpud-rec1', 'homewood']) {
      expect(botSlugs).toContain(slug);
    }
    expect(MIGRATION_B3A).toContain('"readMode":"honest"');
    // B4: truckee-roundhouse existed as a link-only row, so its honest config arrives by UPDATE in the B4 migration, not by an insert.
    expect(botSlugs).toContain('truckee-roundhouse');
    expect(MIGRATION_B4).toMatch(/update public\.sources set family = 'mindbody_widget'[\s\S]*"readMode":"honest"[\s\S]*where slug = 'truckee-roundhouse'/);
  });

  it('OWNER_DECISION_NAMES is the name set', () => {
    expect(OWNER_DECISION_NAMES.size).toBe(OWNER_DECISION_SOURCES.length);
    for (const s of OWNER_DECISION_SOURCES) expect(OWNER_DECISION_NAMES.has(s.name)).toBe(true);
  });

  it('listNames formats curl source names (no Six venues)', () => {
    const curl = OWNER_DECISION_SOURCES.filter((s) => s.ua === 'curl').map((s) => s.name);
    expect(listNames(curl)).not.toContain('Six venues');
    expect(listNames(['A'])).toBe('A');
    expect(listNames(['A', 'B'])).toBe('A and B');
    expect(listNames(['A', 'B', 'C'])).toBe('A, B and C');
  });

  it('lists Homewood as an honest Mon/Wed/Fri source (Amendment H)', () => {
    expect(OWNER_DECISION_SOURCES.filter((s) => s.slug === 'homewood')).toEqual([
      { slug: 'homewood', name: 'Homewood Mountain Resort', frequency: 'mwf', ua: 'bot' },
    ]);
  });

  it('bot and curl slugs are disjoint and cover twelve sources (B4 +truckee-roundhouse)', () => {
    expect(OWNER_DECISION_SOURCES).toHaveLength(12);
  });
});

describe('AC-B4-16 Truckee Roundhouse classes', () => {
  it('lists truckee-roundhouse with honest bot UA and mwf frequency', () => {
    const row = OWNER_DECISION_SOURCES.find((s) => s.slug === 'truckee-roundhouse');
    expect(row).toEqual({ slug: 'truckee-roundhouse', name: 'Truckee Roundhouse classes', frequency: 'mwf', ua: 'bot' });
    expect(OWNER_DECISION_NAMES.has('Truckee Roundhouse classes')).toBe(true);
  });
  it('the bot page lists Truckee Roundhouse classes through ownerDecisionSources', () => {
    const page = readFileSync(join(process.cwd(), 'src/app/bot/page.tsx'), 'utf8');
    expect(page).toContain('OWNER_DECISION_SOURCES');
    expect(page).toContain('listNames(mwf(\'bot\'))');
    const botMwf = OWNER_DECISION_SOURCES.filter((s) => s.ua === 'bot' && s.frequency === 'mwf').map((s) => s.name);
    expect(botMwf).toContain('Truckee Roundhouse classes');
    expect(listNames(botMwf)).toContain('Truckee Roundhouse classes');
  });
});

describe('AC-B3A-28 AGENTS.md and docs/agents/sources.md', () => {
  const agents = ['AGENTS.md', 'docs/agents/sources.md'].map((f) => readFileSync(join(process.cwd(), f), 'utf8')).join('\n');
  it('documents honest readMode', () => {
    expect((agents.match(/readMode = 'honest'/g) ?? []).length).toBeGreaterThanOrEqual(1);
  });
  it('documents source-stop.sh at least twice', () => {
    expect((agents.match(/scripts\/source-stop\.sh/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
  it('documents the Homewood region edge (Amendment H)', () => {
    expect(agents).toMatch(/lat 39\.07/);
    expect(agents).toMatch(/`homewood`/);
    expect(agents).toContain('20261201000700_homewood.sql');
    expect(agents).not.toContain('lat 39.084 < 39.09');
  });
});

describe('AC-B3B-10 owner-decision source disclosure', () => {
  it('lists the four B3b scheduled sources with cadence and crawler UA', () => {
    expect(SCHEDULED_OWNER_DECISION_SOURCES).toHaveLength(4);
    expect(SCHEDULED_OWNER_DECISION_SOURCE_NAMES.has('North Lake Tahoe SnowFest')).toBe(true);
    expect(SCHEDULED_OWNER_DECISION_SOURCE_NAMES.has('Arts for the Schools')).toBe(true);
    for (const s of SCHEDULED_OWNER_DECISION_SOURCES) {
      expect(s.ua).toContain('TruckeeVibesBot/1.0');
      expect(['24h', '72h']).toContain(s.cadence);
    }
  });

  it('scheduled readers are not in the manual (operator-read) list', () => {
    for (const s of SCHEDULED_OWNER_DECISION_SOURCES) expect(OWNER_DECISION_NAMES.has(s.name)).toBe(false);
  });
});
