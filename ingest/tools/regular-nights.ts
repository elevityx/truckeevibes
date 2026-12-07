import { lookup } from 'node:dns/promises';
import { chmodSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { localDate } from '../adapters/common';
import { createNightFetcher, type NightDeps, type NightOutcome } from './nightFetch';
import { HONEST_UA } from './honest';
import { curlHttp, lit, sql } from './manualDb';

const RN_URL = /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(\/[^\s]*)?$/;
const WEEKDAYS = new Set(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
const FILE_KEYS = new Set(['number', 'venue', 'town', 'name', 'weekday', 'start_time', 'end_time', 'host_url', 'quote', 'checked', 'phrases', 'verify_url', 'detail']);
const OVERRIDE_KEYS = new Set([...FILE_KEYS].filter((k) => k !== 'number'));
const WRAPPER_KEYS = new Set(['number', 'set', 'add', 'why']);
const TOWN_AREA: Record<string, string> = {
  Truckee: 'truckee', 'Donner Lake': 'donner_lake', 'Tahoe City': 'tahoe_city_west_shore',
  'Olympic Valley': 'olympic_valley_northstar', Northstar: 'olympic_valley_northstar',
  'Kings Beach': 'kings_beach_north_shore', 'Incline Village': 'incline_crystal_bay', 'Crystal Bay': 'incline_crystal_bay',
};
const OUTCOMES: NightOutcome[] = ['found', 'missing', 'gone', 'transient', 'blocked', 'needs_js', 'robots', 'redirect', 'private_ip', 'http_other', 'crawl_delay'];
const VERIFY_BUDGET_MS = 10 * 60 * 1000;

export interface RegularNightsDeps {
  sql(text: string): Promise<Record<string, unknown>[]>;
  fetcher: { check(url: string, phrases: readonly string[]): Promise<{ outcome: NightOutcome; http: number | null }> };
  today?(): string;
  out(line: string): void;
  err(line: string): void;
  writeFile(path: string, data: string, mode?: number): void;
}

function pacificToday(): string {
  return localDate(new Date(), 'America/Los_Angeles');
}

function argVal(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined;
}

function hasFlag(argv: string[], flag: string): boolean {
  return argv.includes(flag);
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function keysOf(o: Record<string, unknown>): string[] {
  return Object.keys(o);
}

type Entry = Record<string, unknown>;

function parseOwnerKept(s: string | undefined): Set<number> {
  if (s === undefined) return new Set();
  if (s === '') return new Set();
  return new Set(s.split(',').map((x) => Number(x.trim())).filter((n) => Number.isInteger(n)));
}

function validIsoDay(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = Date.UTC(y, mo - 1, d);
  const dt = new Date(t);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function validClock(s: string): boolean {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m) return false;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h >= 0 && h <= 23 && min >= 0 && min <= 59;
}

function validateEntry(e: Entry): string | null {
  const weekday = String(e.weekday ?? '');
  if (!WEEKDAYS.has(weekday)) return 'weekday';
  const label = String(e.name ?? '');
  if (label.length < 2 || label.length > 40) return 'label';
  const venue = String(e.venue ?? '');
  if (venue.length < 2 || venue.length > 80) return 'venue';
  const town = String(e.town ?? '');
  if (!TOWN_AREA[town]) return 'town';
  const host = String(e.host_url ?? '');
  const verify = e.verify_url != null && e.verify_url !== '' ? String(e.verify_url) : null;
  if (!RN_URL.test(host) || host.length > 300) return 'url';
  if (verify && (!RN_URL.test(verify) || verify.length > 300)) return 'url';
  if (e.phrases !== undefined && !Array.isArray(e.phrases)) return 'phrases';
  const st = e.start_time != null && e.start_time !== '' ? String(e.start_time) : null;
  const en = e.end_time != null && e.end_time !== '' ? String(e.end_time) : null;
  if (st && !validClock(st)) return 'time';
  if (en && !validClock(en)) return 'time';
  if (en && !st) return 'time';
  if (st && en && en <= st) return 'time';
  const phrases = (Array.isArray(e.phrases) ? e.phrases : [label]) as unknown[];
  if (phrases.length < 1 || phrases.length > 5) return 'phrases';
  for (const p of phrases) {
    const s = String(p).trim();
    if (s.length < 4 || s.length > 80) return 'phrases';
  }
  const detail = e.detail != null && e.detail !== '' ? String(e.detail) : null;
  if (detail != null && (detail.length < 2 || detail.length > 80)) return 'detail';
  return null;
}

function toPayload(e: Entry, approvedOn: string, ref: string, verifiedOn: string): Record<string, unknown> {
  const phrases = (Array.isArray(e.phrases) ? e.phrases : [e.name]) as string[];
  return {
    candidate_no: e.number,
    venue: e.venue,
    town: e.town,
    area: TOWN_AREA[String(e.town)],
    weekday: e.weekday,
    start_time: e.start_time ?? null,
    end_time: e.end_time ?? null,
    label: e.name,
    detail: e.detail ?? null,
    host_url: e.host_url,
    verify_url: e.verify_url ?? null,
    phrases,
    approved_by_owner: approvedOn,
    approval_ref: ref,
    verified_on: verifiedOn,
  };
}

async function cmdInsert(argv: string[], deps: RegularNightsDeps): Promise<number> {
  const file = argVal(argv, '--file');
  const overridesPath = argVal(argv, '--overrides');
  const ownerKept = parseOwnerKept(argVal(argv, '--owner-kept'));
  const approvalRef = argVal(argv, '--approval-ref');
  const approvedOn = argVal(argv, '--approved-on');
  const dry = hasFlag(argv, '--dry');
  if (!file || !approvalRef || !approvedOn) return 1;
  if (!validIsoDay(approvedOn)) return 1;
  let raw: unknown;
  try { raw = readJson(file); } catch { return 1; }
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) return 1;
  const byNo = new Map<number, Entry>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') return 1;
    const e = item as Entry;
    for (const k of keysOf(e)) if (!FILE_KEYS.has(k)) return 1;
    const no = Number(e.number);
    if (!Number.isInteger(no) || byNo.has(no)) return 1;
    byNo.set(no, { ...e });
  }
  if (overridesPath) {
    let ov: unknown;
    try { ov = readJson(overridesPath); } catch { return 1; }
    if (!Array.isArray(ov)) return 1;
    for (const item of ov) {
      if (!item || typeof item !== 'object') return 1;
      const o = item as Entry;
      for (const k of keysOf(o)) if (!WRAPPER_KEYS.has(k)) return 1;
      const why = String(o.why ?? '');
      if (why.length < 10 || why.length > 400) return 1;
      const hasSet = o.set != null;
      const hasAdd = o.add != null;
      if (hasSet === hasAdd) return 1;
      const no = Number(o.number);
      if (hasSet) {
        const set = o.set;
        if (!set || typeof set !== 'object' || Array.isArray(set)) return 1;
        const setE = set as Entry;
        if (!byNo.has(no)) return 1;
        for (const k of keysOf(setE)) {
          if (k === 'number' || !OVERRIDE_KEYS.has(k)) return 1;
        }
        byNo.set(no, { ...byNo.get(no)!, ...setE });
        deps.out(`night override no=${no} kind=set`);
      } else {
        const add = o.add;
        if (!add || typeof add !== 'object' || Array.isArray(add)) return 1;
        const addE = add as Entry;
        if (byNo.has(no) || !ownerKept.has(no)) return 1;
        for (const k of keysOf(addE)) if (!FILE_KEYS.has(k)) return 1;
        byNo.set(no, { ...addE, number: no });
        deps.out(`night override no=${no} kind=add`);
      }
    }
  }
  const verifiedOn = deps.today?.() ?? pacificToday();
  let ok = true;
  for (const e of [...byNo.values()].sort((a, b) => Number(a.number) - Number(b.number))) {
    const no = Number(e.number);
    const refuse = validateEntry(e);
    if (refuse) {
      deps.out(`night insert no=${no} result=refused reason=${refuse}`);
      ok = false;
      continue;
    }
    const phrases = (Array.isArray(e.phrases) ? e.phrases : [e.name]) as string[];
    const checkUrl = (e.verify_url != null && e.verify_url !== '' ? String(e.verify_url) : String(e.host_url));
    const chk = await deps.fetcher.check(checkUrl, phrases);
    if (chk.outcome !== 'found') {
      deps.out(`night insert no=${no} result=refused reason=${chk.outcome}`);
      ok = false;
      continue;
    }
    if (dry) {
      deps.out(`night insert no=${no} result=dry_found`);
      continue;
    }
    const payload = toPayload(e, approvedOn, approvalRef, verifiedOn);
    try {
      const rows = await deps.sql(`select private.regular_night_insert(${lit(JSON.stringify(payload))}::jsonb) as r`);
      const r = rows[0]?.r as { id?: number; result?: string } | undefined;
      const result = r?.result ?? 'error';
      const id = r?.id ?? 0;
      deps.out(`night insert no=${no} result=${result} id=${id}`);
      if (result !== 'inserted' && result !== 'exists') ok = false;
    } catch {
      ok = false;
      deps.out(`night insert no=${no} result=refused reason=db`);
    }
  }
  return ok ? 0 : 1;
}


async function cmdVerify(argv: string[], deps: RegularNightsDeps): Promise<number> {
  const outPath = argVal(argv, '--out');
  const dry = hasFlag(argv, '--dry');
  if (!outPath) return 1;
  const day = deps.today?.() ?? pacificToday();
  const counts: Record<string, number> = Object.fromEntries(OUTCOMES.map((o) => [o, 0]));
  let expired = 0;
  let checked = 0;
  let needsHumanN = 0;
  let hiddenN = 0;
  const dueIds: number[] = [];
  let needs: unknown[] = [];
  try {
    if (!dry) {
      const ex = await deps.sql(`select private.regular_nights_expire('${day}'::date) as n`);
      expired = Number(ex[0]?.n ?? 0);
    }
    const due = await deps.sql(`select * from private.regular_nights_due('${day}'::date, 50)`);
    if (dry) {
      for (const row of due) {
        const id = Number(row.id);
        if (id > 0) dueIds.push(id);
        deps.out(`night due id=${id}`);
      }
      needs = await deps.sql(
        `select id::int as id, venue, label, host_url, reason, to_char(last_verified_at, 'YYYY-MM-DD') as last_verified_at from private.regular_nights_needs()`,
      );
    } else {
      const start = Date.now();
      for (const row of due) {
        if (Date.now() - start > VERIFY_BUDGET_MS) break;
        const id = Number(row.id);
        if (!Number.isInteger(id) || id <= 0) throw new Error('bad_id');
        const url = String(row.url);
        const phrases = row.phrases as string[];
        const chk = await deps.fetcher.check(url, phrases);
        checked += 1;
        counts[chk.outcome] = (counts[chk.outcome] ?? 0) + 1;
        const vrows = await deps.sql(`select private.regular_night_verdict(${id}, '${chk.outcome}', '${day}'::date) as r`);
        const state = String(vrows[0]?.r ?? '');
        if (state === 'needs_human') needsHumanN += 1;
        if (state === 'hidden') hiddenN += 1;
        const http = chk.http != null ? String(chk.http) : '-';
        deps.out(`night id=${id} outcome=${chk.outcome} state=${state} http=${http}`);
      }
      needs = await deps.sql(
        `select id::int as id, venue, label, host_url, reason, to_char(last_verified_at, 'YYYY-MM-DD') as last_verified_at from private.regular_nights_needs()`,
      );
    }
  } catch {
    deps.err('regular-nights: db_failed');
    return 1;
  }
  const doc = {
    day,
    dry,
    checked,
    expired,
    counts,
    ...(dry ? { due: dueIds } : {}),
    needs,
  };
  deps.writeFile(outPath, `${JSON.stringify(doc)}\n`, 0o600);
  deps.out(`nights checked=${checked} found=${counts.found ?? 0} missing=${counts.missing ?? 0} gone=${counts.gone ?? 0} transient=${counts.transient ?? 0} needs_human=${needsHumanN} hidden=${hiddenN} expired=${expired}`);
  return 0;
}

export async function main(argv: string[], deps: RegularNightsDeps): Promise<number> {
  const d = deps;
  const cmd = argv[0];
  if (cmd === 'insert') return cmdInsert(argv.slice(1), d);
  if (cmd === 'verify') return cmdVerify(argv.slice(1), d);
  return 1;
}

function loadHostMap(): Record<string, string[]> | null {
  if (process.env.VITEST !== 'true' || !process.env.TV_NIGHTS_HOSTS) return null;
  try {
    return JSON.parse(readFileSync(process.env.TV_NIGHTS_HOSTS, 'utf8')) as Record<string, string[]>;
  } catch {
    return null;
  }
}

function defaultDeps(curlDir: string): RegularNightsDeps {
  const hostMap = loadHostMap();
  const resolve: NightDeps['resolve'] = hostMap
    ? async (host) => hostMap[host] ?? []
    : async (host) => (await lookup(host, { all: true, verbatim: true })).map((x) => x.address);
  const curl = curlHttp(curlDir, false, () => {}, 30, HONEST_UA);
  const fetcher = createNightFetcher({
    http: (req) => curl(req),
    resolve,
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  });
  return {
    sql,
    fetcher,
    out: (l) => console.log(l),
    err: (l) => console.error(l),
    writeFile(path, data, mode) {
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, data, { mode: mode ?? 0o600 });
      if (mode != null) chmodSync(tmp, mode);
      renameSync(tmp, path);
    },
  };
}

export async function runCli(argv: string[]): Promise<number> {
  const curlDir = mkdtempSync(join(tmpdir(), 'tv-nights-'));
  chmodSync(curlDir, 0o700);
  try {
    return await main(argv, defaultDeps(curlDir));
  } catch {
    console.error('regular-nights: db_failed');
    return 1;
  } finally {
    rmSync(curlDir, { recursive: true, force: true });
  }
}

const entry = process.argv[1];
if (entry) {
  let self = false;
  try { self = import.meta.url === pathToFileURL(realpathSync(entry)).href; } catch { self = false; }
  if (self) {
    runCli(process.argv.slice(2)).then((c) => { process.exitCode = c; }, () => {
      console.error('regular-nights: db_failed');
      process.exitCode = 1;
    });
  }
}