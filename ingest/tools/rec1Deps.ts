// Typed bridge from ManualReadDeps to Rec1ReadDeps (B3a R1 item 3): no casts at the dispatch site.
import { mkPrivateTmp } from './privateTmp';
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
        dir = mkPrivateTmp('tv-rec1-');
      }
      return deps.curlHttp(dir, jar, log ?? deps.log, maxTime, ua);
    },
  };
}