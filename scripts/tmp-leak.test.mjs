// Test temp dirs must not outlive the process that made them (the leak that filled the Mac mini's disk).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const here = new URL('.', import.meta.url).pathname;

describe('tracked test temp dirs', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'tv-leakprobe-'));
  afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

  it('a child that uses makeRepo, initRepo and mkTmp leaves its own TMPDIR empty', () => {
    const script = `
      import { makeRepo, initRepo } from ${JSON.stringify(join(here, '_testlib.mjs'))};
      import { mkTmp } from ${JSON.stringify(join(here, '_tmp.mjs'))};
      import { readdirSync } from 'node:fs';
      import { tmpdir } from 'node:os';
      makeRepo({ 'a.txt': 'x' }); initRepo(); mkTmp('tv-probe-');
      if (readdirSync(tmpdir()).length !== 3) { console.error('expected 3 live dirs'); process.exit(3); }
    `;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TMPDIR: sandbox }, encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(readdirSync(sandbox)).toEqual([]);
  });
});
