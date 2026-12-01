import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyNotices } from '../core/notices';
import type { GrantOut } from '../types';
import { collect, mapSessions, Rec1Fail, runRead, type JsonSource, type MapOut, type Rec1Config } from './rec1';
import { createHonestClient, HONEST_UA, HonestBlock, HonestStop, honestFacts, isHonest } from './honest';
import { curlHttp, drain, manualGrant, recordBlock, sql, submit, SLUG_RE } from './manualDb';
import type { CurlReq, CurlResult } from './manualDb';

export type Rec1ReadDeps = {
  sql: (text: string) => Promise<Record<string, unknown>[]>;
  log: (s: string) => void;
  curlHttp: (jar: boolean, log?: (s: string) => void, maxTime?: number, ua?: string) => (req: CurlReq) => Promise<CurlResult>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  manualGrant: typeof manualGrant;
  submit: typeof submit;
  recordBlock: typeof recordBlock;
  drain: () => Promise<void>;
  /** Where a failed live read keeps its raw answers (`<rawRoot>/<slug dir>/<stamp>/`, mode 700); unset = keep nothing. */
  rawRoot?: string;
};

/** The operator's private folder for failed-read answers: outside the repo, never in the database (V6). */
export const RAW_ROOT = join(homedir(), '.truckeevibes');
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const REAL: Rec1ReadDeps = {
  sql,
  log: (line) => console.log(line),
  curlHttp: (jar, log, maxTime, ua) => {
    const dir = mkdtempSync(join(tmpdir(), 'tv-rec1-'));
    chmodSync(dir, 0o700);
    return curlHttp(dir, jar, log, maxTime, ua);
  },
  now: () => Date.now(),
  sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
  manualGrant,
  submit,
  recordBlock,
  drain: () => drain(() => {}),
  rawRoot: RAW_ROOT,
};

function parseArgv(argv: string[]): { slug: string; requested: boolean; from?: string; extra: string[] } {
  const extra: string[] = [];
  let requested = false;
  let from: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    if (a === '--requested') requested = true;
    else if (a === '--from') { from = argv[++i]; if (!from) extra.push(a); }
    else if (a.startsWith('--')) extra.push(a);
    else positional.push(a);
  }
  return { slug: positional[0] ?? '', requested, from, extra };
}

/** Rec1's JSON endpoints (getTabs, getItems, getActivitySessions) are the `api` method; any other GET (the catalog page) is `html`. */
const API_PATH = /\/catalog\/get[A-Z][A-Za-z]*\//;
function methodAllowed(req: CurlReq, allowed: readonly string[]): boolean {
  let path = '';
  try { path = new URL(req.url).pathname; } catch { return false; }
  if (req.method === 'POST') return allowed.includes('api');
  if (req.method === 'GET') return allowed.includes(API_PATH.test(path) ? 'api' : 'html');
  return false;
}

function hostAllowed(url: string, hosts: readonly string[]): boolean {
  try { return hosts.includes(new URL(url).hostname); } catch { return false; }
}

async function mapFromDir(from: string, cfg: Rec1Config, say: (s: string) => void, tabLabels?: string[]): Promise<number> {
  let have: Set<string>;
  try { have = new Set(readdirSync(from)); } catch { say(`replay: missing dir ${from}`); return 1; }
  const file = (...names: string[]) => {
    const n = names.find((x) => have.has(x));
    if (!n) throw new Rec1Fail('layout_changed');
    return Promise.resolve(readFileSync(join(from, n), 'utf8'));
  };
  const src: JsonSource = {
    left: () => Number.MAX_SAFE_INTEGER,
    tabs: () => file('tabs.json'),
    tab: (t, p) => (p === 1 ? file(`tab-${t}.json`, `items-${t}.json`) : file(`tab-${t}-p${p}.json`, `items-${t}-p${p}.json`)),
    group: (t, g, p) => file(`group-${t}-${g}-p${p}.json`),
  };
  let c;
  try { c = await collect(src, {}, tabLabels); } catch (e) {
    if (e instanceof Rec1Fail) { say(`replay ${e.code}`); return 1; }
    throw e;
  }
  say(`replay status=${c.status} notes=${JSON.stringify(c.notes ?? {})}`);
  if (c.status !== 'ok') return 1;
  const mapped = mapSessions(c.sessions, cfg, new Date());
  const noticed = applyNotices(mapped.items, cfg.tz);
  say(`sessions=${mapped.found} kept=${noticed.items.length} dropped=${JSON.stringify(mapped.dropped)}`);
  return 0;
}

function sayBatch(batch: Record<string, unknown> | undefined, say: (s: string) => void) {
  const b = batch ?? {};
  say(`batch status=${String(b.status)} new=${Number(b.new ?? 0)} changed=${Number(b.changed ?? 0)} gone=${Number(b.gone ?? 0)} invalid=${Number(b.invalid ?? 0)}`);
}

function logMapSummary(mapped: MapOut, kept: number, noticeDropped: number, honestDrops: Record<string, number>, say: (s: string) => void) {
  const dropMerge = { ...mapped.dropped, ...honestDrops, ...(noticeDropped ? { notice: noticeDropped } : {}) };
  say(`sessions=${mapped.found} kept=${kept} drops=${JSON.stringify(dropMerge)}`);
}

/**
 * R3-6: keeps a failed live read's answers + manifest.json for `--from` (K3 `keepRaw`, generalized). TDRPD keeps its K3 folder
 * (`~/.truckeevibes/tdrpd/<stamp>/`). Never inside the repo. Returns the folder, or undefined when nothing was kept.
 */
export function keepRaw(rawRoot: string | undefined, slug: string, outcome: string, raw: Record<string, string>, say: (s: string) => void): string | undefined {
  if (!rawRoot) return undefined;
  const root = resolve(rawRoot);
  const rel = relative(REPO, root);
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) { say('raw not kept: the raw folder is inside the repo'); return undefined; }
  const dir = join(root, slug === 'tdrpd-rec1' ? 'tdrpd' : slug, new Date().toISOString().replace(/[:.]/g, '-'));
  try {
    const fresh = !existsSync(root);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (fresh) chmodSync(root, 0o700);
    chmodSync(dirname(dir), 0o700);
    chmodSync(dir, 0o700);
    let prior: Record<string, unknown> = {};
    try { prior = raw['manifest.json'] ? (JSON.parse(raw['manifest.json']) as Record<string, unknown>) : {}; } catch { prior = {}; }
    const files = Object.keys(raw).filter((n) => n !== 'manifest.json' && /^[a-z0-9-]+\.json$/.test(n)).sort();
    for (const n of files) writeFileSync(join(dir, n), raw[n], { mode: 0o600 });
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ version: 1, ...prior, slug, outcome, files }), { mode: 0o600 });
  } catch {
    say('raw not kept: could not write the raw folder');
    return undefined;
  }
  say(`raw kept for the mapper fix: ${dir}`);
  return dir;
}

export async function main(argv: string[], deps: Rec1ReadDeps = REAL, prefix?: string): Promise<number> {
  const { slug, requested, from, extra } = parseArgv(argv);
  const say = (s: string) => deps.log(`${prefix ?? `rec1-read ${slug}`}: ${s}`);
  if (!SLUG_RE.test(slug) || extra.length) { say('usage: rec1-read.ts <slug> [--requested] [--from <dir>]'); return 1; }

  const rows = await deps.sql(`select config, page_cap, family, (enabled and manual_only) as ok from public.sources where slug = '${slug.replaceAll("'", "''")}'`);
  const row = rows[0] as { config?: Rec1Config; page_cap?: number; family?: string; ok?: boolean } | undefined;
  if (!row || row.family !== 'rec1_catalog') { say('not a rec1_catalog source'); return 1; }
  if (from) {
    // offline replay: no grant, no network, no database write; the stored row only maps the saved answers
    const pre = (row.config ?? {}) as Rec1Config;
    return mapFromDir(from, pre, say, pre.tabs);
  }

  if (!row.ok) { say('grant refused (disabled or not manual-only): nothing read'); return 3; }

  const { grant, source: grantRow, refused } = await deps.manualGrant<GrantOut['source']>(slug, { requested });
  if (refused === 'withdrawn') { say('request withdrawn: nothing read'); return 3; }
  if (refused || !grant || !grantRow) { say('grant refused (read in the last 24 h, disabled, or not manual-only): nothing read'); return 3; }

  // R3-4: from here on the granted row is the only authority (config, honest mode, hosts, methods, page_cap); nothing falls back to
  // the pre-grant read or to a default.
  const config = (grantRow.config ?? {}) as unknown as Rec1Config;
  const tabLabels = config.tabs;
  const honest = isHonest(grantRow.config ?? {});
  const parser = honest ? 'rec1_catalog.3-h' : 'rec1_catalog.2-c5';
  const budget = typeof grantRow.page_cap === 'number' && grantRow.page_cap > 0 ? grantRow.page_cap : 0;
  const allowed_hosts = Array.isArray(grantRow.allowed_hosts) ? grantRow.allowed_hosts : [];
  const allowed_methods = Array.isArray(grantRow.allowed_methods) ? grantRow.allowed_methods : [];
  const maxTime = honest || slug === 'tdrpd-rec1' ? 60 : 30;

  const startedAt = new Date(Date.now() - 2000).toISOString();
  if (budget <= 0 || !allowed_hosts.length || !allowed_methods.length) {
    await deps.submit(grant, startedAt, 'parse_error', [], { error_code: 'grant_incomplete' }, parser);
    say('stopped: grant_incomplete (the granted row has no page_cap, hosts or methods); a zero-item non-ok run was recorded');
    return 1;
  }
  const dir = mkdtempSync(join(tmpdir(), 'tv-rec1-'));
  chmodSync(dir, 0o700);
  const curl = deps.curlHttp(true, say, maxTime, honest ? HONEST_UA : undefined);
  const policy = { allowed_hosts, page_cap: budget };

  let contentRequests = 0;
  let robotsN = 0;
  let honestClient: ReturnType<typeof createHonestClient> | undefined;
  let clientRobots: (() => Record<string, unknown> | undefined) | undefined;
  const guard = (req: CurlReq) => {
    if (contentRequests >= budget) throw new HonestStop('page_cap');
    if (!hostAllowed(req.url, allowed_hosts)) throw new HonestBlock(403);
    if (!methodAllowed(req, allowed_methods)) throw new HonestStop('method_not_allowed');
    contentRequests++;
    return curl(req);
  };

  const reqHttp = honest
    ? (() => {
        const client = createHonestClient(policy, { http: guard, now: deps.now, sleep: deps.sleep });
        honestClient = client;
        clientRobots = () => client.robots() as Record<string, unknown> | undefined;
        return (req: { method: 'GET' | 'POST'; url: string; headers: Record<string, string>; form?: Record<string, string> }) =>
          client.request(req as CurlReq, { transportZero: true }).then((r) => ({ status: r.status, body: r.body }));
      })()
    : async (req: { method: 'GET' | 'POST'; url: string; headers: Record<string, string>; form?: Record<string, string> }) => {
        const r = await guard(req as CurlReq);
        return { status: r.status, body: r.body };
      };

  const raw: Record<string, string> = {};
  const keep = (outcome: string) => keepRaw(deps.rawRoot, slug, outcome, raw, say);
  let read;
  try {
    read = await runRead(config, {
      http: reqHttp,
      now: deps.now,
      sleep: deps.sleep,
      budget,
      tabs: tabLabels,
      raw,
    });
  } catch (e) {
    // R3-7: the stop and block receipts carry the same counts line as a finished read
    // requests = content requests actually sent (the guard counts robots.txt too, and a refused request is never sent)
    const counted = (status: string, http?: number) => {
      const robots = honestClient ? honestClient.robotsRequests() : 0;
      say(`read status=${status} requests=${contentRequests - robots} robots=${robots} http=${http ?? '-'} notes={}`);
    };
    if (e instanceof HonestBlock) {
      counted('site_block', e.httpStatus);
      say(`refused slug=${slug} http=${e.httpStatus ?? '-'}`);
      try {
        await deps.recordBlock(grant, startedAt, slug, parser, e.httpStatus);
        say(`BLOCKED (http ${e.httpStatus}): run recorded as site_block and ${slug} disabled. Do not retry.`);
      } catch {
        say(`BLOCKED (http ${e.httpStatus}): recording the block failed; disable ${slug} in /admin (Sources, Disable). Do not retry.`);
      }
      rmSync(dir, { recursive: true, force: true });
      return 2;
    }
    if (e instanceof HonestStop) {
      counted(e.code);
      keep(e.code);
      const batch = await deps.submit(grant, startedAt, 'parse_error', [], { error_code: e.code, ...(clientRobots ? { robots: clientRobots() ?? {} } : {}) }, parser);
      say(`stopped: ${e.code}; a zero-item non-ok run was recorded`);
      sayBatch(batch, say);
      rmSync(dir, { recursive: true, force: true });
      return 1;
    }
    // an unexpected error after the grant still records a zero-item non-ok run (K3 PR review P1-2) and keeps what was read
    keep('incomplete');
    await deps.submit(grant, startedAt, 'parse_error', [], { error_code: 'incomplete' }, parser);
    say(`stopped: ${e instanceof Error ? e.constructor.name : 'unknown'}; a zero-item non-ok run was recorded`);
    rmSync(dir, { recursive: true, force: true });
    return 1;
  }

  if (honestClient) robotsN = honestClient.robotsRequests();
  say(`read status=${read.status} requests=${read.requests} robots=${robotsN} http=${read.httpStatus ?? '-'} notes=${JSON.stringify(read.notes ?? {})}`);

  if (read.status === 'site_block') {
    say(`refused slug=${slug} http=${read.httpStatus ?? '-'}`);
    try {
      await deps.recordBlock(grant, startedAt, slug, parser, read.httpStatus);
      say(`BLOCKED (http ${read.httpStatus}): run recorded as site_block and ${slug} disabled. Do not retry.`);
    } catch {
      say(`BLOCKED (http ${read.httpStatus}): recording the block failed; disable ${slug} in /admin (Sources, Disable). Do not retry.`);
    }
    rmSync(dir, { recursive: true, force: true });
    return 2;
  }

  if (read.status !== 'ok') {
    const code = read.status;
    keep(code);
    const batch = await deps.submit(grant, startedAt, 'parse_error', [], { error_code: code, ...(clientRobots ? { robots: clientRobots() ?? {} } : {}) }, parser);
    say(`stopped: ${code}; a zero-item non-ok run was recorded`);
    sayBatch(batch, say);
    rmSync(dir, { recursive: true, force: true });
    return 1;
  }

  let mapped;
  try { mapped = mapSessions(read.sessions, config, new Date()); } catch {
    keep('layout_changed');
    await deps.submit(grant, startedAt, 'parse_error', [], { error_code: 'layout_changed' }, parser);
    rmSync(dir, { recursive: true, force: true });
    return 1;
  }
  const noticed = applyNotices(mapped.items, config.tz);
  let items = noticed.items;
  let honestDrops: Record<string, number> = {};
  if (honest) {
    const f = honestFacts(items, grantRow as never);
    items = f.items;
    honestDrops = f.dropped;
  }
  logMapSummary(mapped, items.length, noticed.dropped, honestDrops, say);

  const hash = createHash('sha256').update(Object.values(read.raw ?? {}).join('\n')).digest('hex');
  const batch = await deps.submit(grant, startedAt, 'ok', items, {
    http_status: 200,
    content_hash: hash,
    ...(clientRobots ? { robots: clientRobots() ?? {} } : {}),
  }, parser);
  sayBatch(batch, say);
  rmSync(dir, { recursive: true, force: true });
  await deps.drain();
  return 0;
}

const entry = process.argv[1];
if (entry) {
  let self = false;
  try { self = import.meta.url === pathToFileURL(realpathSync(entry)).href; } catch { self = false; }
  if (self) main(process.argv.slice(2)).then((c) => process.exit(c));
}