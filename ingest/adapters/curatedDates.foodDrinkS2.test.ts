// #192 Food & drink S2 (Spec_Food_Drink_S2 AC1–AC5): configs from the migration, replay through curated_dates + venue steps.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applySourceDefaults } from '../run';
import { applyFinalVenueAdult, applyVenueRule } from '../core/venueKind';
import { createPoliteFetch } from '../core/politeFetch';
import { adapter } from './curatedDates';
import { fakeNet, makeClock, source, text } from '../testing/fakes';
import type { SourceEvent } from '../types';

const DIR = join(process.cwd(), 'supabase/migrations');
const FILE = readdirSync(DIR).find((f) => f.endsWith('_food_drink_sources.sql'));
if (!FILE) throw new Error('missing *_food_drink_sources.sql');
const MIG = readFileSync(join(DIR, FILE), 'utf8');

function rowOf(slug: string): { host: string; config: Record<string, unknown> } {
  const re = new RegExp(
    `values\\s*\\(\\s*'${slug}',\\s*'[^']*(?:''[^']*)*',\\s*'https://[^']+',\\s*array\\['([a-z0-9.-]+)'\\],\\s*'curated_dates'[\\s\\S]*?'(\\{"tz"[\\s\\S]*?\\})'::jsonb\\)`,
  );
  const m = re.exec(MIG);
  if (!m) throw new Error(`no insert for ${slug}`);
  return { host: m[1], config: JSON.parse(m[2].replace(/''/g, "'")) };
}

const NOW = Date.parse('2026-12-06T20:00:00Z');
const SLUGS = [
  'rmu-trivia',
  'rmu-karaoke',
  'rmu-open-mic',
  'tahoe-national-trivia',
  'tahoe-tap-haus-bingo',
  'tahoe-tap-haus-trivia',
  'tfw-paired-tastings',
  'glasses-champagne-caviar',
  'glasses-new-years',
] as const;

const COUNTS: Record<(typeof SLUGS)[number], number> = {
  'rmu-trivia': 8,
  'rmu-karaoke': 8,
  'rmu-open-mic': 8,
  'tahoe-national-trivia': 6,
  'tahoe-tap-haus-bingo': 2,
  'tahoe-tap-haus-trivia': 1,
  'tfw-paired-tastings': 7,
  'glasses-champagne-caviar': 1,
  'glasses-new-years': 1,
};

async function fetchSlug(slug: (typeof SLUGS)[number]) {
  const { host, config } = rowOf(slug);
  const clock = makeClock(NOW);
  const net = fakeNet(() => text('nf', 404), clock.now);
  const src = source({
    slug,
    family: 'curated_dates',
    allowed_hosts: [host],
    allowed_methods: ['feed'],
    page_cap: 1,
    config,
  });
  const pf = createPoliteFetch(src, { fetch: net.fetch, now: clock.now, sleep: clock.sleep });
  const r = await adapter.fetch({ source: src, fetch: pf, now: new Date(NOW) });
  return { r, net, config };
}

function pipeline(item: SourceEvent): SourceEvent {
  return applyVenueRule(applySourceDefaults(applyFinalVenueAdult(item), {}));
}

describe('AC1 adapter replay (0 network)', () => {
  it.each(SLUGS)('%s', async (slug) => {
    const { r, net } = await fetchSlug(slug);
    expect(net.calls).toHaveLength(0);
    expect(r.status).toBe('ok');
    expect(r.items).toHaveLength(COUNTS[slug]);
  });
  it('42 items total', async () => {
    let n = 0;
    for (const slug of SLUGS) {
      const { r } = await fetchSlug(slug);
      n += r.items.length;
    }
    expect(n).toBe(42);
  });
});

describe('AC2 UTC instants', () => {
  it('rmu-trivia', async () => {
    const { r } = await fetchSlug('rmu-trivia');
    expect(r.items[0].startsAt).toBe('2026-12-08T03:00:00Z');
    expect(r.items[0].endsAt).toBe('2026-12-08T05:00:00Z');
    const last = r.items[r.items.length - 1];
    expect(last.startsAt).toBe('2027-01-26T03:00:00Z');
  });
  it('rmu-karaoke', async () => {
    const { r } = await fetchSlug('rmu-karaoke');
    expect(r.items[0].startsAt).toBe('2026-12-09T05:00:00Z');
    expect(r.items[0].endsAt).toBe('2026-12-09T07:45:00Z');
    expect(r.items[r.items.length - 1].startsAt).toBe('2027-01-27T05:00:00Z');
  });
  it('rmu-open-mic first', async () => {
    const { r } = await fetchSlug('rmu-open-mic');
    expect(r.items[0].startsAt).toBe('2026-12-10T03:00:00Z');
    expect(r.items[0].endsAt).toBe('2026-12-10T06:00:00Z');
  });
  it('tahoe-national-trivia', async () => {
    const { r } = await fetchSlug('tahoe-national-trivia');
    expect(r.items.map((i) => i.startsAt)).toEqual([
      '2026-12-11T03:00:00Z',
      '2026-12-18T03:00:00Z',
      '2027-01-08T03:00:00Z',
      '2027-01-15T03:00:00Z',
      '2027-01-22T03:00:00Z',
      '2027-01-29T03:00:00Z',
    ]);
  });
  it('tahoe-tap-haus-bingo', async () => {
    const { r } = await fetchSlug('tahoe-tap-haus-bingo');
    expect(r.items.map((i) => [i.startsAt, i.endsAt])).toEqual([
      ['2026-12-09T01:30:00Z', undefined],
      ['2026-12-23T01:30:00Z', undefined],
    ]);
  });
  it('tahoe-tap-haus-trivia', async () => {
    const { r } = await fetchSlug('tahoe-tap-haus-trivia');
    expect(r.items[0].startsAt).toBe('2026-12-16T02:30:00Z');
    expect(r.items[0].endsAt).toBe('2026-12-16T04:30:00Z');
  });
  it('tfw-paired-tastings', async () => {
    const { r } = await fetchSlug('tfw-paired-tastings');
    expect(r.items[0].startsAt).toBe('2026-12-17T20:00:00Z');
    expect(r.items[0].endsAt).toBe('2026-12-18T02:00:00Z');
    expect(r.items[r.items.length - 1].startsAt).toBe('2027-01-02T20:00:00Z');
    expect(r.items[0].priceMin).toBe(51);
  });
  it('glasses-champagne-caviar', async () => {
    const { r } = await fetchSlug('glasses-champagne-caviar');
    expect(r.items[0].startsAt).toBe('2026-12-11T03:00:00Z');
    expect(r.items[0].priceMin).toBe(125);
    expect(r.items[0].priceMax).toBe(145);
  });
  it('glasses-new-years', async () => {
    const { r } = await fetchSlug('glasses-new-years');
    expect(r.items[0].startsAt).toBe('2027-01-01T05:00:00Z');
  });
  it.each(SLUGS)('%s external keys', async (slug) => {
    const { r, config } = await fetchSlug(slug);
    const dates = config.dates as { date: string }[];
    expect(r.items.map((i) => i.externalKey)).toEqual(dates.map((d) => `curated:${slug}#${d.date}`));
  });
});

describe('AC3 config + migration guards', () => {
  const KEYS = new Set(['tz', 'provenance', 'title', 'venueName', 'address', 'town', 'lat', 'lng', 'url', 'priceText', 'categories', 'dates']);
  it.each(SLUGS)('%s config shape', (slug) => {
    const { host, config } = rowOf(slug);
    for (const k of Object.keys(config)) expect(KEYS.has(k)).toBe(true);
    for (const k of KEYS) if (k !== 'priceText') expect(config).toHaveProperty(k);
    const url = config.url as string;
    expect(url.startsWith('https://')).toBe(true);
    expect(new URL(url).hostname).toBe(host);
    expect(config.provenance).toMatch(/checked 2026-12-\d{2}/);
    const dates = config.dates as { date: string }[];
    expect(dates.length).toBeGreaterThanOrEqual(1);
    expect(dates.length).toBeLessThanOrEqual(12);
    for (const d of dates) expect(d.date <= '2027-01-31').toBe(true);
    expect((config.categories as string[]).includes('food-drink')).toBe(true);
  });
  it('migration has no petenpeters and no tahoe.com https URLs', () => {
    expect(MIG.toLowerCase()).not.toMatch(/petenpeters/);
    // Any scheme, any case: every URL in the migration must be https and never on tahoe.com (incl. subdomains).
    const candidates = [...MIG.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi)].map((m) => m[0]);
    // Schemeless host references (e.g. "tahoe.com/events", "www.tahoe.com/x") are refused too.
    expect(MIG).not.toMatch(/(^|[^a-z0-9.-])(?:[a-z0-9-]+\.)*tahoe\.com\//i);
    expect(candidates.length).toBeGreaterThan(0);
    for (const raw of candidates) {
      let parsed: URL;
      try {
        parsed = new URL(raw);
      } catch {
        throw new Error(`not an absolute https URL: ${raw}`);
      }
      expect(parsed.protocol).toBe('https:');
      const host = parsed.hostname.toLowerCase();
      expect(host === 'tahoe.com' || host.endsWith('.tahoe.com')).toBe(false);
    }
    expect(MIG).toMatch(/tahoe\.com Tap Haus/);
  });
});

describe('AC4 classify + venue pipeline', () => {
  it.each(SLUGS)('%s', async (slug) => {
    const { r, config } = await fetchSlug(slug);
    for (const raw of r.items) {
      const i = pipeline(raw);
      expect(i.categoriesHint).toContain('food-drink');
      for (const c of config.categories as string[]) expect(i.categoriesHint).toContain(c);
      expect(i.categoriesHint).not.toContain('kids');
      expect(i.categoriesHint).not.toContain('family');
      expect(i.venueName).toBe(raw.venueName);
      expect(i.address).toBe(raw.address);
      expect(i.lat).toBe(raw.lat);
      expect(i.lng).toBe(raw.lng);
    }
  });
});

describe('AC5 clustering inputs', () => {
  const MANUAL = readFileSync(join(DIR, '20261031000100_manual_sources.sql'), 'utf8');
  it('tahoe-national-trivia matches manual read venue', () => {
    const m = MANUAL.match(
      /'tahoe-national-brewing'[\s\S]*?"venue":\{"name":"([^"]+)","address":"([^"]+)","lat":([\d.]+),"lng":([-\d.]+)\}/,
    );
    expect(m).toBeTruthy();
    const cfg = rowOf('tahoe-national-trivia').config;
    expect(cfg.venueName).toBe(m![1]);
    expect(cfg.address).toBe(m![2]);
    expect(cfg.lat).toBe(Number(m![3]));
    expect(cfg.lng).toBe(Number(m![4]));
    expect(cfg.title).toBe('Thursday Trivia at National');
  });
  it('Tap Haus coordinates', () => {
    for (const slug of ['tahoe-tap-haus-bingo', 'tahoe-tap-haus-trivia'] as const) {
      const cfg = rowOf(slug).config;
      expect(cfg.lat).toBe(39.170892404946);
      expect(cfg.lng).toBe(-120.141152743518);
    }
  });
});