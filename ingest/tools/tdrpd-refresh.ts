// TDRPD shim (Spec_Coverage_Gaps_B3 A.7): delegates to generalized rec1-read.ts.
import { realpathSync } from 'node:fs';
import { mkPrivateTmp } from './privateTmp';
import { pathToFileURL } from 'node:url';
import { RAW_ROOT, type Rec1ReadDeps } from './rec1-read';
import { curlHttp, drain, manualGrant, recordBlock, sql, submit } from './manualDb';

export type TdrpdDeps = Rec1ReadDeps;

const REAL: TdrpdDeps = {
  sql,
  manualGrant,
  curlHttp: (jar, log, maxTime, ua) => {
    const dir = mkPrivateTmp('tv-tdrpd-');
    return curlHttp(dir, jar, log, maxTime, ua);
  },
  submit,
  recordBlock,
  drain: () => drain(() => {}),
  log: (line) => console.log(line),
  now: () => Date.now(),
  sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
  rawRoot: RAW_ROOT,
};

export async function main(argv: string[], deps: TdrpdDeps = REAL): Promise<number> {
  const { main: rec1Main } = await import('./rec1-read');
  return rec1Main(['tdrpd-rec1', ...argv], deps, 'tdrpd-refresh');
}

const entry = process.argv[1];
if (entry) {
  let self = false;
  try { self = import.meta.url === pathToFileURL(realpathSync(entry)).href; } catch { self = false; }
  if (self) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.log(`tdrpd-refresh: error ${e instanceof Error ? e.constructor.name : 'unknown'}`); process.exit(1); });
}