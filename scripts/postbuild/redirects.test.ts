import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, afterEach } from 'vitest';
import { writeRedirects } from './redirects';

describe('Takedown #216 gone redirects in writeRedirects', () => {
  let root = '';
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = '';
  });

  it('writes gone rules before merge redirects and requires /removed/', () => {
    root = mkdtempSync(join(tmpdir(), 'redir-'));
    mkdirSync(join(root, 'e', 'survivor-slug-aa0001'), { recursive: true });
    writeFileSync(join(root, 'e', 'survivor-slug-aa0001', 'index.html'), '<!doctype html>');
    mkdirSync(join(root, 'removed'), { recursive: true });
    writeFileSync(join(root, 'removed', 'index.html'), '<!doctype html>');

    writeRedirects(
      { merge: [{ from: 'loser-slug-aa0002', to: 'survivor-slug-aa0001' }], gone: ['gone-event-aa0301'] },
      root,
    );
    const text = readFileSync(join(root, '_redirects'), 'utf8');
    expect(text).toContain('/e/gone-event-aa0301/ /removed/ 302\n');
    expect(text).toContain('/e/gone-event-aa0301 /removed/ 302\n');
    expect(text).toContain('/e/loser-slug-aa0002/ /e/survivor-slug-aa0001/ 301\n');
    expect(text.indexOf('/e/gone-event-aa0301/')).toBeLessThan(text.indexOf('/e/loser-slug-aa0002/'));
  });

  it('exits when /removed/index.html is missing', () => {
    root = mkdtempSync(join(tmpdir(), 'redir-'));
    const code = jestLikeExit(() => writeRedirects({ merge: [], gone: ['gone-event-aa0301'] }, root));
    expect(code).toBe(1);
  });

  it('exits when a gone slug still has out/e/<slug>/index.html', () => {
    root = mkdtempSync(join(tmpdir(), 'redir-'));
    mkdirSync(join(root, 'removed'), { recursive: true });
    writeFileSync(join(root, 'removed', 'index.html'), '<!doctype html>');
    mkdirSync(join(root, 'e', 'gone-event-aa0301'), { recursive: true });
    writeFileSync(join(root, 'e', 'gone-event-aa0301', 'index.html'), '<!doctype html>');
    const code = jestLikeExit(() => writeRedirects({ merge: [], gone: ['gone-event-aa0301'] }, root));
    expect(code).toBe(1);
  });

  it('throws on junk gone slugs', () => {
    root = mkdtempSync(join(tmpdir(), 'redir-'));
    mkdirSync(join(root, 'removed'), { recursive: true });
    writeFileSync(join(root, 'removed', 'index.html'), '<!doctype html>');
    expect(() => writeRedirects({ merge: [], gone: ['bad\nslug'] }, root)).toThrow(/bad gone slug at index 0/);
  });

  it('exits when redirect rules exceed the 2000 cap', () => {
    root = mkdtempSync(join(tmpdir(), 'redir-'));
    mkdirSync(join(root, 'removed'), { recursive: true });
    writeFileSync(join(root, 'removed', 'index.html'), '<!doctype html>');
    const gone = Array.from({ length: 1001 }, (_, i) => `gone-${String(i).padStart(4, '0')}-aa0001`);
    const code = jestLikeExit(() => writeRedirects({ merge: [], gone }, root));
    expect(code).toBe(1);
  });
});

function jestLikeExit(fn: () => void): number | undefined {
  const prev = process.exitCode;
  const prevExit = process.exit;
  let code: number | undefined;
  process.exit = ((c?: number) => {
    code = c ?? 1;
    throw new Error('exit');
  }) as typeof process.exit;
  process.exitCode = undefined;
  try {
    fn();
  } catch (e) {
    if (!(e instanceof Error && e.message === 'exit')) throw e;
  }
  process.exit = prevExit;
  process.exitCode = prev;
  return code;
}