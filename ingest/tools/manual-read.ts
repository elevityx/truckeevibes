// "read manual" (Spec_Manual_Sources M1): reads one manual-only source with plain curl and submits it over the linked Supabase CLI.
import { mkdtempSync, chmodSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { calendarWindow, pageFailure, unreadableRows } from '../adapters/calendarWindow';
import { localDate, tzOf } from '../adapters/common';
import type { GrantOut } from '../types';
import { curlFetch, ManualBlock, ManualLayout, ManualRefused, manualAdapter, postProcess } from './manual';
import { ConfigMindbodyInvalid } from './manualMindbody';
import { curlHttp, drain, manualGrant, pendingRequests, recordBlock, sql, submit, SLUG_RE } from './manualDb';
import { formatRequests } from './requests';
import { HONEST_UA, HonestBlock, HonestStop, honestFacts, honestFetch, isHonest } from './honest';
import { main as rec1Main, RAW_ROOT } from './rec1-read';
import { toRec1ReadDeps } from './rec1Deps';

export interface ManualReadDeps {
  sql: typeof sql; manualGrant: typeof manualGrant; pendingRequests: typeof pendingRequests;
  curlHttp: typeof curlHttp; submit: typeof submit; recordBlock: typeof recordBlock; drain: typeof drain; log: (line: string) => void;
  /** Rec1 failed-read raw folder (R3-6); unset = keep nothing. */
  rawRoot?: string;
  /** Test hooks for honest spacing (defaults to real time). */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}
const REAL: ManualReadDeps = { sql, manualGrant, pendingRequests, curlHttp, submit, recordBlock, drain, log: (line) => console.log(line), rawRoot: RAW_ROOT };

export async function main(argv: string[], deps: ManualReadDeps = REAL): Promise<number> {
  const { sql, manualGrant, pendingRequests, curlHttp, submit, recordBlock, drain } = deps;
  if (argv[0] === '--list') {
    const rows = await sql<{ slug: string }>(`select slug from public.sources where enabled and manual_only order by slug`);
    for (const r of rows) if (SLUG_RE.test(r.slug)) deps.log(r.slug);
    return 0;
  }
  if (argv[0] === '--requests') {
    const rows = await pendingRequests();
    const lines = argv[1] === '--slugs' ? rows.map((r) => r.slug) : formatRequests(rows, Date.now());
    for (const l of lines) deps.log(l);
    return 0;
  }
  const requested = argv[0] === '--requested';
  const slug = (requested ? argv[1] : argv[0]) ?? '';
  const say = (s: string) => deps.log(`manual-read ${slug}: ${s}`);
  if (!SLUG_RE.test(slug)) { say('usage: manual-read.ts <slug>'); return 1; }

  const familyRows = await sql<{ family: string }>(`select family from public.sources where slug = '${slug.replaceAll("'", "''")}'`);
  if (familyRows[0]?.family === 'rec1_catalog') {
    const prefix = slug === 'tdrpd-rec1' ? 'tdrpd-refresh' : `manual-read ${slug}`;
    if (slug === 'tdrpd-rec1') {
      const { main: tdrpdMain } = await import('./tdrpd-refresh');
      return tdrpdMain(requested ? ['--requested'] : [], toRec1ReadDeps(deps));
    }
    return rec1Main([slug, ...(requested ? ['--requested'] : [])], toRec1ReadDeps(deps), prefix);
  }

  const { grant, source, refused } = await manualGrant<GrantOut['source']>(slug, requested ? { requested: true } : {});
  if (refused === 'withdrawn') { say('request withdrawn: skipped (nothing read)'); return 3; }
  if (!grant || !source) { say('grant refused (read in the last 24 h, disabled, or not manual-only): nothing read'); return 3; }
  const startedAt = new Date(Date.now() - 2000).toISOString();
  const windowed = ['mindbody_widget', 'tribe'].includes(source.family);
  const supportsCoverage = typeof source.last_calendar_sweep_failed === 'boolean';
  if (windowed && !supportsCoverage) {
    await submit(grant, startedAt, 'skipped', [], { error_code: 'calendar_schema_pending' }, 'manual.1');
    say('Skipped: database coverage migration pending.');
    return 3;
  }
  let adapter;
  try { adapter = manualAdapter(source); } catch { await submit(grant, startedAt, 'parse_error', [], { error_code: 'no_adapter' }, 'manual.1'); say('no manual adapter'); return 1; }
  const honest = isHonest(source.config);
  const version = `${adapter.version}-c6${honest ? '-h' : ''}`;
  const dir = mkdtempSync(join(tmpdir(), 'tv-manual-'));
  chmodSync(dir, 0o700);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? (() => Date.now());
  const http = curlHttp(dir, false, say, 30, honest ? HONEST_UA : undefined);
  const shim = { http: (url: string) => http({ method: 'GET', url, headers: {} }), now, sleep };
  const fetch = honest
    ? honestFetch(source, { http: (req) => http(req), now: shim.now, sleep: shim.sleep })
    : curlFetch(source, shim);
  const readDate = new Date();
  const attempt = windowed ? { calendar_sweep: calendarWindow(readDate, tzOf(source.config), source).sweep } : {};
  let res;
  try {
    res = await adapter.fetch({ source, fetch, now: readDate });
  } catch (e) {
    if (e instanceof ManualBlock || e instanceof HonestBlock) {
      const httpStatus = e.httpStatus;
      say(`refused slug=${slug} http=${httpStatus ?? '-'}`);
      try {
        await recordBlock(grant, startedAt, slug, version, httpStatus);
        say(`BLOCKED (http ${httpStatus}): run recorded as site_block and ${slug} disabled. Do not retry.`);
      } catch {
        say(`BLOCKED (http ${httpStatus}): recording the block failed; disable ${slug} in /admin (Sources, Disable). Do not retry.`);
      }
      rmSync(dir, { recursive: true, force: true });
      return 2;
    }
    if (e instanceof HonestStop) {
      await submit(grant, startedAt, 'parse_error', [], {
        ...attempt, error_code: e.code,
        ...(honest && 'robotsMeta' in fetch && typeof (fetch as { robotsMeta(): unknown }).robotsMeta === 'function'
          ? { robots: (fetch as { robotsMeta(): unknown }).robotsMeta() ?? {} }
          : {}),
      }, version);
      say(`stopped: ${e.code} (${e.constructor.name}); a zero-item non-ok run was recorded`);
      rmSync(dir, { recursive: true, force: true });
      return 1;
    }
    const transport = pageFailure(e);
    const code = transport ? transport.errorCode : e instanceof ConfigMindbodyInvalid ? e.code
      : e instanceof ManualLayout ? 'layout_changed'
      : e instanceof ManualRefused && /^[a-z_]{1,40}$/.test(e.message) ? e.message : 'parse_error';
    await submit(grant, startedAt, transport?.status ?? 'parse_error', [], { ...attempt, error_code: code }, version);
    say(`stopped: ${code} (${e instanceof Error ? e.constructor.name : 'unknown'}); a zero-item non-ok run was recorded`);
    rmSync(dir, { recursive: true, force: true });
    return 1;
  }
  const robotsN = honest && 'robotsRequests' in fetch ? (fetch as { robotsRequests(): number }).robotsRequests() : 0;
  say(`fetch status=${res.status} http=${res.httpStatus ?? '-'} requests=${fetch.requests()} robots=${robotsN}`);
  const sweep = res.calendarSweep ? { calendar_sweep: res.calendarSweep } : attempt;
  if (res.status !== 'ok') {
    say(`stopped: ${res.errorCode ?? res.status}`);
    await submit(grant, startedAt, res.status === 'http_error' ? 'http_error' : 'parse_error', [], { ...sweep, error_code: res.errorCode ?? res.status, ...(res.httpStatus ? { http_status: res.httpStatus } : {}) }, version);
    rmSync(dir, { recursive: true, force: true });
    return 1;
  }
  const pp = postProcess(res.items, source);
  if ('error' in pp) {
    await submit(grant, startedAt, 'parse_error', [], { ...sweep, error_code: pp.error }, version);
    say(`stopped: ${pp.error}; a zero-item non-ok run was recorded`);
    rmSync(dir, { recursive: true, force: true });
    return 1;
  }
  let items = pp.items;
  let invalid = pp.invalid;
  const resDrops = (res as { dropped?: Record<string, number> }).dropped;
  let dropMerge = { ...(res.filteredBy ?? {}), ...(resDrops ?? {}) };
  if (honest) {
    const f = honestFacts(pp.items, source);
    invalid += items.length - f.items.length;
    items = f.items;
    dropMerge = { ...dropMerge, ...f.dropped };
  }
  const geo = items.filter((i) => typeof i.lat === 'number').length;
  say(`found=${res.items.length} kept=${items.length} with_coords=${geo} invalid=${pp.invalid} notices=${pp.noticeDropped}/${pp.cancelled} drops=${JSON.stringify(dropMerge)}`);
  if ((invalid || res.coveredFrom || res.errorCode === 'partial_calendar') && !supportsCoverage) {
    await submit(grant, startedAt, 'skipped', [], { error_code: 'calendar_schema_pending' }, version);
    say('Skipped: database coverage migration pending.');
    rmSync(dir, { recursive: true, force: true });
    return 3;
  }
  if (invalid) res = { ...res, ...unreadableRows(res, localDate(readDate, tzOf(source.config))) };
  const batch = await submit(grant, startedAt, 'ok', items, {
    ...sweep,
    ...(res.inventoryComplete ? { inventory_complete: true } : {}),
    ...(res.inventorySeriesComplete ? { inventory_series_complete: true } : {}),
    ...(res.httpStatus ? { http_status: res.httpStatus } : {}),
    ...(res.errorCode ? { error_code: res.errorCode, error_detail: res.errorDetail } : {}),
    ...(res.coveredFrom !== undefined ? { covered_from: res.coveredFrom, covered_until: res.coveredUntil } : {}),
    ...(res.contentHash ? { content_hash: res.contentHash } : {}),
    ...(honest && 'robotsMeta' in fetch ? { robots: (fetch as { robotsMeta(): unknown }).robotsMeta() ?? {} } : {}),
  }, version);
  say(`batch status=${String(batch.status)} new=${Number(batch.new ?? 0)} changed=${Number(batch.changed ?? 0)} gone=${Number(batch.gone ?? 0)} invalid=${Number(batch.invalid ?? 0)}`);
  rmSync(dir, { recursive: true, force: true });
  await drain(say);
  if (batch.status === 'anomaly') { say('Anomaly: batch held for review.'); return 1; }
  if (res.errorCode === 'partial_calendar' || batch.status === 'partial') {
    say(`Partial read: ${res.errorDetail ?? 'invalid_event'}; verified events submitted.`); return 1;
  }
  return 0;
}

const entry = process.argv[1];
if (entry) {
  let self = false;
  try { self = import.meta.url === pathToFileURL(realpathSync(entry)).href; } catch { self = false; }
  if (self) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.log(`manual-read: error ${e instanceof Error ? e.constructor.name : 'unknown'}`); process.exit(1); });
}