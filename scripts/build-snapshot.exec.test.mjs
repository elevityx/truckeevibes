import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './_testlib.mjs';

const TSX = join(REPO_ROOT, 'node_modules/.bin/tsx');
const SCRIPT = join(REPO_ROOT, 'scripts/build-snapshot.ts');
const SNAP = join(REPO_ROOT, 'scripts/fixtures/snapshot-seo.json');
const MAN = join(REPO_ROOT, 'scripts/fixtures/event-pages-seo.json');

function run(env, cwd) {
  return spawnSync(TSX, ['--tsconfig', join(REPO_ROOT, 'tsconfig.json'), SCRIPT], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
}

describe('AC-SEO-S2-06 build-snapshot executable boundary', () => {
  it('CF_PAGES=1, refused Supabase → exit 1, sentinel unchanged', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'snap-exec-'));
  mkdirSync(join(cwd, 'public/data'), { recursive: true });
    writeFileSync(join(cwd, 'public/data/events.json'), '{"sentinel":true}\n');
    const r = run(
      {
        CF_PAGES: '1',
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:9',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'dummy',
      },
      cwd,
    );
    expect(r.status).toBe(1);
    expect(`${r.stdout}${r.stderr}`).toContain('snapshot: FAIL list_events failed');
    expect(readFileSync(join(cwd, 'public/data/events.json'), 'utf8')).toBe('{"sentinel":true}\n');
  });

  it('fixtures → exit 0 and build-info.json matches', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'snap-exec-ok-'));
    const r = run(
      {
        CF_PAGES: '1',
        SNAPSHOT_FIXTURE: SNAP,
        MANIFEST_FIXTURE: MAN,
      },
      cwd,
    );
    expect(r.status).toBe(0);
    const info = JSON.parse(readFileSync(join(cwd, 'public/build-info.json'), 'utf8'));
    expect(Object.keys(info).sort()).toEqual(['builtAt', 'eventPages', 'redirects']);
    expect(info.builtAt).toBe('2026-12-04T18:00:00.000Z');
    expect(info.redirects).toBe(1);
    expect(info.eventPages).toBe(24);
  });
});