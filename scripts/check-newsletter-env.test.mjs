// Amendment N1d-2 #2: `node scripts/check-newsletter-env.mjs` fails (exit 1) on any NL fixture flag reference in any
// tracked file (package.json scripts, next.config, .env*, workflows, src) and on the flag in its own environment.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeRepo, runScript, REPO_ROOT } from './_testlib.mjs';

const CHECK = join(REPO_ROOT, 'scripts', 'check-newsletter-env.mjs');
const FLAG = ['NEXT_PUBLIC', 'NL', 'FIXTURE'].join('_');
const run = (files) => runScript(CHECK, makeRepo(files));

describe('check-newsletter-env', () => {
  it('passes a clean repository', () => expect(run({ 'src/a.ts': 'export const a = 1;\n' }).status).toBe(0));
  for (const file of ['package.json', 'next.config.ts', '.env.production', '.github/workflows/ci.yml', 'src/lib/x.ts', 'e2e/x.spec.ts']) {
    it(`fails the flag in ${file}`, () => expect(run({ [file]: `{"x": "${FLAG}=1"}\n` }).status).toBe(1));
  }
  it('fails the short NL fixture name too', () => expect(run({ 'scripts/b.mjs': `process.env.${FLAG.replace('NEXT_PUBLIC_', '')}\n` }).status).toBe(1));
  it('fails when the flag is set in the environment', () => {
    const r = spawnSync('node', [CHECK], { cwd: makeRepo({ 'src/a.ts': 'x\n' }), encoding: 'utf8', env: { ...process.env, [FLAG]: '1' } });
    expect(r.status).toBe(1);
  });
  it('passes the real repository', () => expect(runScript(CHECK, REPO_ROOT).status).toBe(0));
});
