import robotsParser from 'robots-parser';
import * as cheerio from 'cheerio';
import { isIP } from 'node:net';
import { crawlDelayOf, MAX_CRAWL_DELAY_S, ROBOTS_TOKEN } from '../core/politeFetch';
import { normText } from '../core/normText';
import { isBlocked } from './rec1';
import { HONEST_UA } from './honest';
import type { CurlReq, CurlResult } from './manualDb';

export type NightOutcome =
  | 'found' | 'missing' | 'gone' | 'transient' | 'blocked' | 'needs_js' | 'robots' | 'redirect'
  | 'private_ip' | 'http_other' | 'crawl_delay';
export const NIGHT_MIN_SPACING_MS = 2_000;
export const NIGHT_MAX_HOPS = 3;

export interface NightDeps {
  http(req: CurlReq): Promise<CurlResult>;
  resolve(host: string): Promise<string[]>;
  now(): number;
  sleep(ms: number): Promise<void>;
}
export interface NightCheck { outcome: NightOutcome; http: number | null; hops: number }

function expandIpv6(ip: string): number[] | null {
  if (!ip.includes(':')) return null;
  const parts = ip.toLowerCase().split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':').filter(Boolean) : [];
  const tail = parts[1] ? parts[1].split(':').filter(Boolean) : [];
  if (head.length + tail.length > 8) return null;
  const missing = 8 - head.length - tail.length;
  if (parts.length === 1 && head.length !== 8) return null;
  const groups = [...head, ...Array(Math.max(0, missing)).fill('0'), ...tail];
  if (groups.length !== 8) return null;
  const out: number[] = [];
  for (const g of groups) {
    if (g.includes('.')) {
      const v4 = g.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
      if (!v4) return null;
      const o = v4.slice(1).map(Number);
      if (o.some((x: number) => x > 255)) return null;
      out.push((o[0] << 8) | o[1], (o[2] << 8) | o[3]);
      continue;
    }
    const n = parseInt(g || '0', 16);
    if (Number.isNaN(n) || n > 0xffff) return null;
    out.push(n);
  }
  return out.length === 8 ? out : null;
}

function v4Private(octets: number[]): boolean {
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && octets[2] === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && b >= 18 && b <= 19) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateAddress(ip: string): boolean {
  const t = ip.trim();
  if (!t) return true;
  const kind = isIP(t);
  if (kind === 4) {
    const p = t.split('.').map(Number);
    if (p.length !== 4 || p.some((x) => Number.isNaN(x) || x > 255)) return true;
    return v4Private(p);
  }
  if (kind === 6) {
    const low = t.toLowerCase();
    if (low === '::' || low === '::1') return true;
    if (low.startsWith('64:ff9b::')) {
      const tail = low.slice('64:ff9b::'.length);
      if (tail.includes(':')) return true;
      const hextets = tail.split(':').filter(Boolean);
      if (hextets.length === 1 && /^[0-9a-f]{1,4}$/i.test(hextets[0])) {
        const n = parseInt(hextets[0], 16);
        const a = (n >> 8) & 0xff;
        const b = n & 0xff;
        return v4Private([a, b, 0, 0]);
      }
      if (hextets.length === 2) {
        const a = parseInt(hextets[0], 16);
        const b = parseInt(hextets[1], 16);
        if (!Number.isNaN(a) && !Number.isNaN(b)) return v4Private([(a >> 8) & 0xff, a & 0xff, (b >> 8) & 0xff, b & 0xff]);
      }
      return true;
    }
    const g = expandIpv6(t);
    if (!g) return true;
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
      const a = (g[6] >> 8) & 0xff;
      const b = g[6] & 0xff;
      const c = (g[7] >> 8) & 0xff;
      const d = g[7] & 0xff;
      return v4Private([a, b, c, d]);
    }
    const first = g[0];
    if ((first & 0xffc0) === 0xfe80) return true;
    if ((first & 0xfe00) === 0xfc00) return true;
    if ((first & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

export function normPhrase(s: string): string {
  return normText(s)
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function hasPhrase(body: string, phrases: readonly string[]): boolean {
  const normed = phrases.map(normPhrase).filter(Boolean);
  if (!normed.length) return false;
  const rawNorm = normPhrase(body);
  if (normed.some((p) => rawNorm.includes(p))) return true;
  const $ = cheerio.load(body);
  $('script, style, noscript, template').remove();
  const text = normPhrase($.root().text());
  return normed.some((p) => text.includes(p));
}

const JS_RE = /enable javascript|javascript (?:is )?(?:required|disabled)|requires javascript|please turn on javascript/i;

export function looksJsOnly(body: string): boolean {
  if (JS_RE.test(body)) return true;
  const $ = cheerio.load(body);
  $('script, style, noscript, template').remove();
  return normPhrase($.root().text()).length < 200;
}

export function aliasOk(startHost: string, nextHost: string): boolean {
  if (startHost === nextHost) return true;
  if (startHost === `www.${nextHost}` || nextHost === `www.${startHost}`) return true;
  return false;
}

function spaceKey(host: string): string {
  return host.replace(/^www\./, '');
}

function urlBad(u: URL, startHost: string, hops: number): 'redirect' | 'bad_url' {
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return hops > 0 ? 'redirect' : 'bad_url';
  if (!aliasOk(startHost, u.hostname)) return 'redirect';
  return 'bad_url';
}

type RobotsEntry =
  | { kind: 'allow' }
  | { kind: 'ok'; parser: ReturnType<typeof robotsParser>; delay: number }
  | { kind: 'fail'; outcome: NightOutcome };

export function createNightFetcher(deps: NightDeps): { check(url: string, phrases: readonly string[]): Promise<NightCheck> } {
  const lastAt = new Map<string, number>();
  const crawlDelays = new Map<string, number>();
  const robotsCache = new Map<string, RobotsEntry>();

  async function space(host: string): Promise<void> {
    const key = spaceKey(host);
    const min = Math.max(NIGHT_MIN_SPACING_MS, (crawlDelays.get(key) ?? 0) * 1000);
    const last = lastAt.get(key) ?? 0;
    const wait = Math.max(0, last + min - deps.now());
    if (wait > 0) await deps.sleep(wait);
    lastAt.set(key, deps.now());
  }

  function classifyTransport(r: CurlResult): NightOutcome | 'ok' {
    if (isBlocked(r.status, r.body) || r.status === 451) return 'blocked';
    if (!r.complete || r.truncated || r.status === 0) return 'transient';
    return 'ok';
  }

  async function fetchRobots(hostname: string, pin: { host: string; ip: string }): Promise<RobotsEntry> {
    const cached = robotsCache.get(hostname);
    if (cached) return cached;
    const base = `https://${hostname}/robots.txt`;
    const pinHere = { host: hostname, ip: pin.ip };
    await space(hostname);
    let r = await deps.http({
      method: 'GET',
      url: base,
      headers: { Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8', 'User-Agent': HONEST_UA },
      resolve: pinHere,
    });
    let classified = classifyTransport(r);
    if (classified !== 'ok') {
      const entry: RobotsEntry = { kind: 'fail', outcome: classified };
      robotsCache.set(hostname, entry);
      return entry;
    }
    if (r.status >= 300 && r.status < 400) {
      let loc: URL;
      try {
        loc = new URL(r.location ?? '', base);
      } catch {
        const entry: RobotsEntry = { kind: 'fail', outcome: 'transient' };
        robotsCache.set(hostname, entry);
        return entry;
      }
      if (
        loc.protocol !== 'https:' || loc.port || loc.username || loc.password || loc.pathname !== '/robots.txt'
        || loc.search || !aliasOk(hostname, loc.hostname)
      ) {
        const entry: RobotsEntry = { kind: 'fail', outcome: 'transient' };
        robotsCache.set(hostname, entry);
        return entry;
      }
      let ips2: string[];
      try {
        ips2 = await deps.resolve(loc.hostname);
      } catch {
        const entry: RobotsEntry = { kind: 'fail', outcome: 'transient' };
        robotsCache.set(hostname, entry);
        return entry;
      }
      if (!ips2.length) {
        const entry: RobotsEntry = { kind: 'fail', outcome: 'transient' };
        robotsCache.set(hostname, entry);
        return entry;
      }
      if (ips2.some(isPrivateAddress)) {
        const entry: RobotsEntry = { kind: 'fail', outcome: 'private_ip' };
        robotsCache.set(hostname, entry);
        return entry;
      }
      await space(loc.hostname);
      r = await deps.http({
        method: 'GET',
        url: loc.href,
        headers: { Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8', 'User-Agent': HONEST_UA },
        resolve: { host: loc.hostname, ip: ips2[0] },
      });
      classified = classifyTransport(r);
      if (classified !== 'ok') {
        const entry: RobotsEntry = { kind: 'fail', outcome: classified };
        robotsCache.set(hostname, entry);
        return entry;
      }
      if (r.status >= 300 && r.status < 400) {
        const entry: RobotsEntry = { kind: 'fail', outcome: 'transient' };
        robotsCache.set(hostname, entry);
        return entry;
      }
    }
    if (r.status === 404 || r.status === 410) {
      const entry: RobotsEntry = { kind: 'allow' };
      robotsCache.set(hostname, entry);
      return entry;
    }
    if (r.status >= 500) {
      const entry: RobotsEntry = { kind: 'fail', outcome: 'transient' };
      robotsCache.set(hostname, entry);
      return entry;
    }
    if (r.status < 200 || r.status >= 300) {
      const entry: RobotsEntry = { kind: 'fail', outcome: r.status === 403 ? 'blocked' : 'transient' };
      robotsCache.set(hostname, entry);
      return entry;
    }
    const parser = robotsParser(base, r.body);
    const delay = crawlDelayOf(r.body, parser);
    if (delay > MAX_CRAWL_DELAY_S) {
      const entry: RobotsEntry = { kind: 'fail', outcome: 'crawl_delay' };
      robotsCache.set(hostname, entry);
      return entry;
    }
    const entry: RobotsEntry = { kind: 'ok', parser, delay };
    robotsCache.set(hostname, entry);
    crawlDelays.set(spaceKey(hostname), Math.max(crawlDelays.get(spaceKey(hostname)) ?? 0, delay));
    return entry;
  }

  async function check(url: string, phrases: readonly string[]): Promise<NightCheck> {
    try {
      let start: URL;
      try {
        start = new URL(url);
      } catch {
        throw new Error('bad_url');
      }
      if (start.protocol !== 'https:' || start.port || start.username || start.password) throw new Error('bad_url');
      let cur = start;
      let hops = 0;
      for (;;) {
        let ips: string[];
        try {
          ips = await deps.resolve(cur.hostname);
        } catch {
          return { outcome: 'transient', http: null, hops };
        }
        if (!ips.length) return { outcome: 'transient', http: null, hops };
        if (ips.some(isPrivateAddress)) return { outcome: 'private_ip', http: null, hops };
        const pin = { host: cur.hostname, ip: ips[0] };
        const rb = await fetchRobots(cur.hostname, pin);
        if (rb.kind === 'fail') return { outcome: rb.outcome, http: null, hops };
        if (rb.kind === 'ok') {
          const allowed = rb.parser.isAllowed(cur.href, ROBOTS_TOKEN);
          if (allowed !== true) return { outcome: 'robots', http: null, hops };
          crawlDelays.set(spaceKey(cur.hostname), Math.max(crawlDelays.get(spaceKey(cur.hostname)) ?? 0, rb.delay));
        }
        await space(cur.hostname);
        const r = await deps.http({
          method: 'GET',
          url: cur.href,
          headers: { Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8', 'User-Agent': HONEST_UA },
          resolve: pin,
        });
        if (isBlocked(r.status, r.body) || r.status === 451) return { outcome: 'blocked', http: r.status, hops };
        if (!r.complete || r.truncated || r.status === 0) return { outcome: 'transient', http: r.status || null, hops };
        if (r.status >= 300 && r.status < 400) {
          hops += 1;
          if (hops > NIGHT_MAX_HOPS) return { outcome: 'redirect', http: r.status, hops };
          let next: URL;
          try {
            next = new URL(r.location ?? '', cur);
          } catch {
            return { outcome: 'redirect', http: r.status, hops };
          }
          if (next.protocol !== 'https:' || !aliasOk(start.hostname, next.hostname)) return { outcome: 'redirect', http: r.status, hops };
          if (next.port || next.username || next.password) return { outcome: 'redirect', http: r.status, hops };
          cur = next;
          continue;
        }
        if (r.status === 404 || r.status === 410) return { outcome: 'gone', http: r.status, hops };
        if (r.status >= 500) return { outcome: 'transient', http: r.status, hops };
        if (r.status >= 400) return { outcome: 'http_other', http: r.status, hops };
        if (r.status !== 200) return { outcome: 'http_other', http: r.status, hops };
        if (hasPhrase(r.body, phrases)) return { outcome: 'found', http: r.status, hops };
        if (looksJsOnly(r.body)) return { outcome: 'needs_js', http: r.status, hops };
        return { outcome: 'missing', http: r.status, hops };
      }
    } catch (e) {
      if (e instanceof Error && e.message === 'bad_url') throw e;
      return { outcome: 'transient', http: null, hops: 0 };
    }
  }

  return { check };
}