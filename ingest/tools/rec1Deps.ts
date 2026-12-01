// Typed bridge from ManualReadDeps to Rec1ReadDeps (B3a R1 item 3): no casts at the dispatch site.
import { chmodSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ManualReadDeps } from './manual-read';
import type { Rec1ReadDeps } from './rec1-read';

export function toRec1ReadDeps(deps: ManualReadDeps): Rec1ReadDeps {
  let dir: string | undefined;
  return {
    sql: deps.sql,
    log: deps.log,
    manualGrant: deps.manualGrant,
    submit: deps.submit,
    recordBlock: deps.recordBlock,
    drain: () => deps.drain(deps.log),
    rawRoot: deps.rawRoot,
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    curlHttp: (jar, log, maxTime, ua) => {
      if (!dir) {
        dir = mkdtempSync(join(tmpdir(), 'tv-rec1-'));
        chmodSync(dir, 0o700);
      }
      return deps.curlHttp(dir, jar, log ?? deps.log, maxTime, ua);
    },
  };
}