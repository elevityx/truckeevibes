// AC-E1-11: --check fails when a src partial changes without rebuild.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const build = join(repoRoot, 'scripts/build-email.mjs');

test('AC-E1-11 build-email --check passes on committed output', () => {
  const r = spawnSync(process.execPath, [build, '--check'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test('AC-E1-11 editing src without rebuild makes --check exit 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'email-src-'));
  const src = join(dir, 'src');
  const out = join(dir, 'templates.gen.ts');
  cpSync(join(repoRoot, 'supabase/functions/_shared/email/src'), src, { recursive: true });
  let r = spawnSync(process.execPath, [build, '--src', src, '--out', out], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  r = spawnSync(process.execPath, [build, '--src', src, '--out', out, '--check'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(r.status, 0);
  const hero = join(src, 'hero.html');
  writeFileSync(hero, readFileSync(hero, 'utf8') + '\n');
  r = spawnSync(process.execPath, [build, '--src', src, '--out', out, '--check'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(r.status, 1, 'stale templates should fail check');
  rmSync(dir, { recursive: true, force: true });
});