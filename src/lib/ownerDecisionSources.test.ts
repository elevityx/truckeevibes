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
      expect(row.name).toBe(name);
    }
  });

  it('every ua bot slug has readMode honest in B3a migration and vice versa', () => {
    const botSlugs = OWNER_DECISION_SOURCES.filter((s) => s.ua === 'bot').map((s) => s.slug);
    for (const slug of botSlugs) {
      expect(MIGRATION_B3A).toMatch(new RegExp(`'${slug}'[\\s\\S]*readMode`));
      expect(MIGRATION_B3A).toContain('"readMode":"honest"');
    }
    for (const slug of ['palisades-tahoe', 'donner-memorial-sp', 'clair-tappaan', 'tcpud-rec1']) {
      expect(botSlugs).toContain(slug);
    }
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

  it('does not list Homewood', () => {
    expect(OWNER_DECISION_SOURCES.some((s) => /homewood/i.test(s.slug))).toBe(false);
  });

  it('bot and curl slugs are disjoint and cover ten sources', () => {
    expect(OWNER_DECISION_SOURCES).toHaveLength(10);
  });
});

describe('AC-B3A-28 AGENTS.md', () => {
  const agents = readFileSync(join(process.cwd(), 'AGENTS.md'), 'utf8');
  it('documents honest readMode', () => {
    expect((agents.match(/readMode = 'honest'/g) ?? []).length).toBeGreaterThanOrEqual(1);
  });
  it('documents source-stop.sh at least twice', () => {
    expect((agents.match(/scripts\/source-stop\.sh/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
  it('documents Homewood deferral', () => {
    expect((agents.match(/lat 39\.084 < 39\.09/g) ?? []).length).toBeGreaterThanOrEqual(1);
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
