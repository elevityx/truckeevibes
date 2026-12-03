// A2-5 (AC-SEO-S3 fail closed, executable boundary): run the real post:export script on a temp out/ and check its exit code.
// post:export exits 1 when out/e has fewer event pages than public/build-info.json `eventPages`, when the placeholder page was
// emitted although eventPages > 0, or when build-info.json is missing.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './_testlib.mjs';

const TSX = join(REPO_ROOT, 'node_modules/.bin/tsx');
const SCRIPT = join(REPO_ROOT, 'scripts/postbuild/index.ts');
const SNAP = join(REPO_ROOT, 'scripts/fixtures/snapshot-seo.json');
const MAN = join(REPO_ROOT, 'scripts/fixtures/event-pages-seo.json');
const EMPTY_SNAP = join(REPO_ROOT, 'scripts/fixtures/snapshot-empty.json');
const EMPTY_MAN = JSON.stringify({ v: 1, pageTotal: 0, redirectTotal: 0, pageCapHit: false, redirectCapHit: false, pages: [], redirects: [] });

function setup({ pages, eventPages, empty = false, buildInfo = true }) {
  const cwd = mkdtempSync(join(tmpdir(), 'postexport-'));
  mkdirSync(join(cwd, 'public/data'), { recursive: true });
  mkdirSync(join(cwd, '.build'), { recursive: true });
  copyFileSync(empty ? EMPTY_SNAP : SNAP, join(cwd, 'public/data/events.json'));
  if (empty) writeFileSync(join(cwd, '.build/event-pages.json'), EMPTY_MAN);
  else copyFileSync(MAN, join(cwd, '.build/event-pages.json'));
  if (buildInfo) writeFileSync(join(cwd, 'public/build-info.json'), JSON.stringify({ builtAt: null, eventPages, redirects: 0 }));
  mkdirSync(join(cwd, 'out'), { recursive: true });
  writeFileSync(join(cwd, 'out/index.html'), '<!doctype html>');
  for (const slug of pages) {
    mkdirSync(join(cwd, 'out/e', slug), { recursive: true });
    writeFileSync(join(cwd, 'out/e', slug, 'index.html'), '<!doctype html>');
  }
  return cwd;
}

function run(cwd) {
  const r = spawnSync(TSX, ['--tsconfig', join(REPO_ROOT, 'tsconfig.json'), SCRIPT], { cwd, encoding: 'utf8', timeout: 60_000 });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const TWO = ['example-free-show-aa0001', 'example-paid-night-aa0002'];

describe('A2-5 post:export fails closed on a short route table', () => {
  it('control: as many pages as build-info says → exit 0 and the counts line', () => {
    const r = run(setup({ pages: TWO, eventPages: 2 }));
    expect(r.out).toContain('post:export: upcomingMissing 1 badSlug 0 redirectDropped 1');
    expect(r.status).toBe(0);
  });
  it('fewer out/e pages than eventPages → exit 1', () => {
    const r = run(setup({ pages: TWO, eventPages: 3 }));
    expect(r.out).toMatch(/post:export: 2 event pages in out\/e, build-info says 3/);
    expect(r.status).toBe(1);
  });
  it('the placeholder does not count as an event page', () => {
    const r = run(setup({ pages: [TWO[0], 'none-000000'], eventPages: 2 }));
    expect(r.status).toBe(1);
  });
  it('placeholder emitted while eventPages > 0 → exit 1', () => {
    const r = run(setup({ pages: [...TWO, 'none-000000'], eventPages: 2 }));
    expect(r.out).toMatch(/placeholder/);
    expect(r.status).toBe(1);
  });
  it('build-info.json missing → exit 1', () => {
    const r = run(setup({ pages: TWO, eventPages: 2, buildInfo: false }));
    expect(r.out).toMatch(/build-info/);
    expect(r.status).toBe(1);
  });
  it('control: an empty database build (eventPages 0, placeholder only) → exit 0', () => {
    const r = run(setup({ pages: ['none-000000'], eventPages: 0, empty: true }));
    expect(r.out).toContain('post:export: upcomingMissing 0 badSlug 0 redirectDropped 0');
    expect(r.status).toBe(0);
  });
});
