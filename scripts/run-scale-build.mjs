import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const t0 = performance.now();
const r = spawnSync('npm', ['run', 'build'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    SNAPSHOT_FIXTURE: '.build/fixture/snapshot-3000.json',
    MANIFEST_FIXTURE: '.build/fixture/event-pages-3000.json',
  },
});
if (r.status !== 0) process.exit(r.status ?? 1);
process.env.SCALE_BUILD_MS = String(Math.round(performance.now() - t0));
const t = spawnSync('node', ['--test', 'scripts/out-files.budget.mjs'], {
  stdio: 'inherit',
  env: process.env,
});
process.exit(t.status ?? 1);