import type { PriceKind } from '../../src/lib/data/types';

export interface ManifestFacts {
  slug: string;
  pageState: 'ended' | 'cancelled';
  title: string;
  summary: string;
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  startDate: string | null;
  endDate: string | null;
  timeKnown: boolean;
  venue: string | null;
  address: string | null;
  town: string | null;
  lat: number | null;
  lng: number | null;
  categories: string[];
  priceKind: PriceKind;
  priceMin: number | null;
  priceMax: number | null;
  age: string;
  url: string | null;
  sources: string[];
}

export type ManifestPage = { slug: string; pageState: 'upcoming' } | ManifestFacts;

export interface Manifest {
  pages: ManifestPage[];
  redirects: { slug: string; redirectSlug: string }[];
  pageTotal: number;
  redirectTotal: number;
  pageCapHit: boolean;
  redirectCapHit: boolean;
  /** Takedown-hidden slugs from list_gone_pages (build file only; not in the RPC envelope). */
  gone?: string[];
}

export const EMPTY_MANIFEST: Manifest = {
  pages: [],
  redirects: [],
  pageTotal: 0,
  redirectTotal: 0,
  pageCapHit: false,
  redirectCapHit: false,
  gone: [],
};

export const EVENT_SLUG_RE = /^[a-z0-9-]{3,60}-[a-z0-9]{6}$/;
export const GONE_SLUG_CAP = 400;
const GONE_ENVELOPE_KEYS = ['total', 'slugs', 'capped'] as const;

const ENVELOPE_KEYS = ['v', 'pageTotal', 'redirectTotal', 'pageCapHit', 'redirectCapHit', 'pages', 'redirects'] as const;
const FACT_KEYS = [
  'slug', 'pageState', 'title', 'summary', 'startsAt', 'endsAt', 'allDay', 'startDate', 'endDate', 'timeKnown',
  'venue', 'address', 'town', 'lat', 'lng', 'categories', 'priceKind', 'priceMin', 'priceMax', 'age', 'url', 'sources',
] as const;
const PRICES: readonly PriceKind[] = ['free', 'paid', 'donation', 'unknown'];

function bad(reason: string): never {
  throw new Error(`manifest: bad envelope ${reason}`);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function exactKeys(o: Record<string, unknown>, keys: readonly string[], label: string): void {
  const set = new Set(Object.keys(o));
  for (const k of keys) {
    if (!set.has(k)) bad(`${label} missing ${k}`);
    set.delete(k);
  }
  if (set.size > 0) bad(`${label} extra key ${[...set][0]}`);
}

function strOrNull(v: unknown): string | null {
  return v === null ? null : typeof v === 'string' ? v : (bad('expected string or null'), null);
}

function numOrNull(v: unknown): number | null {
  return v === null ? null : typeof v === 'number' && Number.isFinite(v) ? v : (bad('expected number or null'), null);
}

function parsePage(p: unknown): ManifestPage {
  if (!isObj(p)) bad('page not object');
  if (typeof p.slug !== 'string') bad('page slug');
  if (p.pageState === 'upcoming') {
    exactKeys(p, ['slug', 'pageState'], 'upcoming page');
    return { slug: p.slug, pageState: 'upcoming' };
  }
  if (p.pageState !== 'ended' && p.pageState !== 'cancelled') bad(`unknown pageState ${String(p.pageState)}`);
  exactKeys(p, [...FACT_KEYS], 'fact page');
  if (typeof p.title !== 'string' || typeof p.summary !== 'string') bad('title/summary');
  if (typeof p.startsAt !== 'string' || Number.isNaN(Date.parse(p.startsAt))) bad('startsAt');
  const endsAt = strOrNull(p.endsAt);
  if (endsAt !== null && Number.isNaN(Date.parse(endsAt))) bad('endsAt');
  if (typeof p.allDay !== 'boolean' || typeof p.timeKnown !== 'boolean') bad('allDay/timeKnown');
  const startDate = strOrNull(p.startDate);
  const endDate = strOrNull(p.endDate);
  if (typeof p.venue !== 'string' && p.venue !== null) bad('venue');
  if (typeof p.address !== 'string' && p.address !== null) bad('address');
  if (typeof p.town !== 'string' && p.town !== null) bad('town');
  const lat = numOrNull(p.lat);
  const lng = numOrNull(p.lng);
  if (!Array.isArray(p.categories) || !p.categories.every((c) => typeof c === 'string')) bad('categories');
  if (!PRICES.includes(p.priceKind as PriceKind)) bad('priceKind');
  const priceMin = numOrNull(p.priceMin);
  const priceMax = numOrNull(p.priceMax);
  if (typeof p.age !== 'string') bad('age');
  const url = strOrNull(p.url);
  if (!Array.isArray(p.sources) || !p.sources.every((s) => typeof s === 'string')) bad('sources');
  return {
    slug: p.slug,
    pageState: p.pageState,
    title: p.title,
    summary: p.summary,
    startsAt: p.startsAt,
    endsAt,
    allDay: p.allDay,
    startDate,
    endDate,
    timeKnown: p.timeKnown,
    venue: p.venue as string | null,
    address: p.address as string | null,
    town: p.town as string | null,
    lat,
    lng,
    categories: p.categories as string[],
    priceKind: p.priceKind as PriceKind,
    priceMin,
    priceMax,
    age: p.age,
    url,
    sources: p.sources as string[],
  };
}

export function parseManifest(body: unknown): Manifest {
  if (Array.isArray(body)) bad('top-level array');
  if (!isObj(body)) bad('not object');
  exactKeys(body, [...ENVELOPE_KEYS], 'envelope');
  if (body.v !== 1) bad(`v must be 1`);
  if (typeof body.pageTotal !== 'number' || !Number.isInteger(body.pageTotal) || body.pageTotal < 0) bad('pageTotal');
  if (typeof body.redirectTotal !== 'number' || !Number.isInteger(body.redirectTotal) || body.redirectTotal < 0) bad('redirectTotal');
  if (typeof body.pageCapHit !== 'boolean' || typeof body.redirectCapHit !== 'boolean') bad('cap flags');
  if (!Array.isArray(body.pages)) bad('pages');
  if (!Array.isArray(body.redirects)) bad('redirects');
  const pages = body.pages.map(parsePage);
  const redirects: Manifest['redirects'] = [];
  for (const r of body.redirects) {
    if (!isObj(r)) bad('redirect not object');
    exactKeys(r, ['slug', 'redirectSlug'], 'redirect');
    if (typeof r.slug !== 'string' || typeof r.redirectSlug !== 'string') bad('redirect slugs');
    redirects.push({ slug: r.slug, redirectSlug: r.redirectSlug });
  }
  return {
    pages,
    redirects,
    pageTotal: body.pageTotal,
    redirectTotal: body.redirectTotal,
    pageCapHit: body.pageCapHit,
    redirectCapHit: body.redirectCapHit,
  };
}

export function checkCaps(m: Manifest): void {
  if (m.pageCapHit) {
    throw new Error(`manifest: page cap 3000 reached (${m.pageTotal}); raise it by migration`);
  }
  if (m.redirectCapHit) {
    throw new Error(`manifest: redirect cap 1000 reached (${m.redirectTotal}); raise it by migration`);
  }
  if (m.pages.length < m.pageTotal) {
    throw new Error(`manifest: truncated response (${m.pages.length}/${m.pageTotal})`);
  }
  if (m.redirects.length < m.redirectTotal) {
    throw new Error(`manifest: truncated response (${m.redirects.length}/${m.redirectTotal})`);
  }
}

export async function fetchManifest(url: string, key: string, fetchImpl: typeof fetch = fetch): Promise<Manifest> {
  const res = await fetchImpl(`${url.replace(/\/+$/, '')}/rest/v1/rpc/list_event_pages`, {
    method: 'POST',
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`list_event_pages HTTP ${res.status}`);
  const data: unknown = await res.json();
  return parseManifest(data);
}

export function parseGoneEnvelope(body: unknown): { total: number; slugs: string[]; capped: boolean } {
  if (!isObj(body)) throw new Error('list_gone_pages: bad body');
  exactKeys(body, [...GONE_ENVELOPE_KEYS], 'gone envelope');
  if (typeof body.total !== 'number' || !Number.isInteger(body.total) || body.total < 0) {
    throw new Error('list_gone_pages: bad total');
  }
  if (!Array.isArray(body.slugs)) throw new Error('list_gone_pages: bad slugs');
  if (typeof body.capped !== 'boolean') throw new Error('list_gone_pages: bad capped');
  const slugs = validateGoneSlugList(body.slugs, 'list_gone_pages');
  return { total: body.total, slugs, capped: body.capped };
}

export function checkGoneCaps(g: { total: number; slugs: string[]; capped: boolean }): void {
  const expectLen = Math.min(g.total, GONE_SLUG_CAP);
  if (g.slugs.length !== expectLen) {
    throw new Error(`list_gone_pages: bad slug count (${g.slugs.length}, expected ${expectLen} for total ${g.total})`);
  }
  if (g.capped !== g.total > GONE_SLUG_CAP) {
    throw new Error(`list_gone_pages: capped flag mismatch (capped=${g.capped}, total=${g.total})`);
  }
}

/** Strict parse for the `gone` field in `.build/event-pages.json`. */
export function parseGoneFileList(gone: unknown): string[] {
  if (gone === undefined) return [];
  if (!Array.isArray(gone)) throw new Error('manifest: bad gone array');
  return validateGoneSlugList(gone, 'manifest');
}

export function validateGoneSlugList(items: readonly unknown[], label: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of items) {
    if (typeof s !== 'string') throw new Error(`${label}: bad gone element`);
    if (!EVENT_SLUG_RE.test(s)) throw new Error(`${label}: bad gone slug ${s}`);
    if (seen.has(s)) throw new Error(`${label}: duplicate gone slug ${s}`);
    seen.add(s);
    out.push(s);
  }
  return out;
}

export async function fetchGonePages(url: string, key: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  const res = await fetchImpl(`${url.replace(/\/+$/, '')}/rest/v1/rpc/list_gone_pages`, {
    method: 'POST',
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`list_gone_pages HTTP ${res.status}`);
  const data: unknown = await res.json();
  const parsed = parseGoneEnvelope(data);
  checkGoneCaps(parsed);
  if (parsed.capped) {
    console.warn(`list_gone_pages: capped at ${GONE_SLUG_CAP} (${parsed.total} taken-down slugs; oldest redirects omitted)`);
  }
  return parsed.slugs;
}

export function validateGoneSlugs(gone: readonly string[], manifest: Manifest, eventSlugs?: Iterable<string>): void {
  validateGoneSlugList(gone, 'manifest');
  const pageSlugs = new Set(manifest.pages.map((p) => p.slug));
  const redirectSlugs = new Set(manifest.redirects.map((r) => r.slug));
  const events = eventSlugs ? new Set(eventSlugs) : null;
  for (const slug of gone) {
    if (pageSlugs.has(slug)) {
      throw new Error(`manifest: gone slug ${slug} is also in list_event_pages`);
    }
    if (redirectSlugs.has(slug)) {
      throw new Error(`manifest: gone slug ${slug} is also in manifest redirects`);
    }
    if (events?.has(slug)) {
      throw new Error(`manifest: gone slug ${slug} is also in events.json`);
    }
  }
}