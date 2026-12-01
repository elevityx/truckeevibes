import { createHash } from 'node:crypto';
import robotsParser from 'robots-parser';
import { computeAiBotsBlocked, crawlDelayOf, MAX_CRAWL_DELAY_S, ROBOTS_TOKEN, type FetchKind, type FetchOut, type PoliteFetch } from '../core/politeFetch';
import { dropContact, ownHostUrl } from '../core/facts';
import { isBlocked } from './rec1';
import type { CurlReq, CurlResult } from './manualDb';
import type { GrantOut, SourceEvent } from '../types';

export const HONEST_UA = 'TruckeeVibesBot/1.0 (+https://truckeevibes.com/bot/)';
export const HONEST_MIN_SPACING_MS = 6_000;
export type HonestStopCode = 'robots_disallowed' | 'robots_unavailable' | 'crawl_delay_too_long' | 'transport_incomplete'
  | 'layout_changed' | 'page_cap' | 'host_not_allowed' | 'not_https' | 'method_not_allowed';
export class HonestBlock extends Error { constructor(readonly httpStatus: number) { super('site_block'); } }
export class HonestStop extends Error { constructor(readonly code: HonestStopCode) { super(code); } }
export const isHonest = (config: Record<string, unknown>) => config.readMode === 'honest';
export interface HonestDeps { http(req: CurlReq): Promise<CurlResult>; now(): number; sleep(ms: number): Promise<void> }
export interface RobotsMeta { hash?: string; ai_bots_blocked?: boolean }
export interface HonestClient {
  request(req: CurlReq, opts?: { transportZero?: boolean }): Promise<{ status: number; body: string }>;
  requests(): number; robotsRequests(): number; robots(): RobotsMeta | undefined;
}

function classify(reqUrl: string, r: CurlResult, hosts: readonly string[], robots: boolean): void {
  if (isBlocked(r.status, r.body)) throw new HonestBlock(r.status);
  if (!r.complete || r.truncated) throw new HonestStop(robots ? 'robots_unavailable' : 'transport_incomplete');
  if (r.status >= 300 && r.status < 400) {
    let loc: URL;
    try { loc = new URL(r.location ?? '', reqUrl); } catch { throw new HonestBlock(r.status); }
    if (!hosts.includes(loc.hostname)) throw new HonestBlock(r.status);
    throw new HonestStop(robots ? 'robots_unavailable' : 'layout_changed');
  }
}

export function createHonestClient(source: Pick<GrantOut['source'], 'allowed_hosts' | 'page_cap'>, deps: HonestDeps): HonestClient {
  const allowed_hosts = source.allowed_hosts;
  const page_cap = source.page_cap;
  let requests = 0;
  let robotsRequests = 0;
  let robotsMeta: RobotsMeta | undefined;
  const lastByHost: Record<string, number> = {};
  const delayMsByHost: Record<string, number> = {};
  const parsedByHost: Record<string, ReturnType<typeof robotsParser> | null | undefined> = {};

  const space = async (host: string) => {
    const wait = (lastByHost[host] ?? 0) + Math.max(HONEST_MIN_SPACING_MS, delayMsByHost[host] ?? 0) - deps.now();
    if (wait > 0) await deps.sleep(wait);
    lastByHost[host] = deps.now();
  };

  const robotsFor = async (host: string) => {
    if (parsedByHost[host] !== undefined) return;
    await space(host);
    robotsRequests++;
    const url = `https://${host}/robots.txt`;
    const r = await deps.http({ method: 'GET', url, headers: {} });
    classify(url, r, allowed_hosts, true);
    if (r.status === 404 || r.status === 410) {
      parsedByHost[host] = null;
      delayMsByHost[host] = 0;
      robotsMeta = {};
      return;
    }
    if (r.status >= 200 && r.status < 300) {
      const parser = robotsParser(url, r.body);
      const delay = crawlDelayOf(r.body, parser);
      if (delay > MAX_CRAWL_DELAY_S) throw new HonestStop('crawl_delay_too_long');
      parsedByHost[host] = parser;
      delayMsByHost[host] = delay * 1000;
      robotsMeta = { hash: createHash('sha256').update(r.body, 'utf8').digest('hex'), ai_bots_blocked: computeAiBotsBlocked(r.body) };
      return;
    }
    throw new HonestStop('robots_unavailable');
  };

  return {
    async request(req, opts) {
      let u: URL;
      try { u = new URL(req.url); } catch { throw new HonestStop('not_https'); }
      if (u.protocol !== 'https:') throw new HonestStop('not_https');
      if (!allowed_hosts.includes(u.hostname)) throw new HonestStop('host_not_allowed');
      if (requests >= page_cap) throw new HonestStop('page_cap');
      await robotsFor(u.hostname);
      const parser = parsedByHost[u.hostname];
      if (parser?.isAllowed(u.href, ROBOTS_TOKEN) === false) throw new HonestStop('robots_disallowed');
      await space(u.hostname);
      requests++;
      const r = await deps.http(req);
      if (isBlocked(r.status, r.body)) throw new HonestBlock(r.status);
      if (opts?.transportZero && !r.complete && r.status === 0) return { status: 0, body: '' };
      classify(u.href, r, allowed_hosts, false);
      return { status: r.status, body: r.body };
    },
    requests: () => requests,
    robotsRequests: () => robotsRequests,
    robots: () => robotsMeta,
  };
}

export function honestFetch(source: GrantOut['source'], deps: HonestDeps): PoliteFetch & { requests(): number; robotsRequests(): number; robotsMeta(): RobotsMeta | undefined } {
  const client = createHonestClient(source, deps);
  const f = async (url: string, opts: { kind: FetchKind }): Promise<FetchOut> => {
    if (!source.allowed_methods.includes(opts.kind)) throw new HonestStop('method_not_allowed');
    const r = await client.request({ method: 'GET', url, headers: {} });
    return { status: r.status, headers: new Headers(), body: new TextEncoder().encode(r.body), notModified: false, finalUrl: url };
  };
  return Object.assign(f, {
    robotsInfo: () => undefined,
    fetchRobots: async () => {},
    requests: () => client.requests(),
    robotsRequests: () => client.robotsRequests(),
    robotsMeta: () => client.robots(),
  });
}

export function honestFacts(items: SourceEvent[], source: GrantOut['source']): { items: SourceEvent[]; dropped: Record<string, number> } {
  const hosts = source.allowed_hosts;
  const dropped: Record<string, number> = {};
  const drop = (c: string) => { dropped[c] = (dropped[c] ?? 0) + 1; };
  const kept: SourceEvent[] = [];
  for (const item of items) {
    const e = { ...item };
    delete e.priceText;
    delete e.ageText;
    delete e.ticketUrl;
    const url = ownHostUrl(e.url, hosts);
    if (!url) { drop('off_host_link'); continue; }
    e.url = url;
    kept.push(e);
  }
  const { items: clean, dropped: n } = dropContact(kept);
  dropped.contact_in_fact = n;
  return { items: clean, dropped };
}