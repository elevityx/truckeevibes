// A2-5 (AC-SEO-S3 fail closed): a missing manifest is the empty manifest; a manifest file that exists but does not parse throws,
// so `next build` stops instead of exporting zero event pages.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { EMPTY_MANIFEST } from '../../../scripts/lib/manifest';
import { readManifest } from './manifestFile';

const dir = mkdtempSync(join(tmpdir(), 'manfile-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('readManifest (A2-5)', () => {
  it('a missing file is the empty manifest', () => {
    expect(readManifest(join(dir, 'nope.json'))).toEqual(EMPTY_MANIFEST);
  });
  it('invalid JSON throws', () => {
    const p = join(dir, 'bad.json');
    writeFileSync(p, '{not json');
    expect(() => readManifest(p)).toThrow();
  });
  it('a valid JSON file with a bad envelope throws', () => {
    const p = join(dir, 'bad-envelope.json');
    writeFileSync(p, JSON.stringify({ v: 1, builtAt: 'x', pages: 'nope' }));
    expect(() => readManifest(p)).toThrow(/manifest/);
  });
  it('a good file with builtAt parses', () => {
    const p = join(dir, 'ok.json');
    writeFileSync(p, JSON.stringify({ v: 1, builtAt: '2026-12-04T18:00:00.000Z', ...EMPTY_MANIFEST }));
    expect(readManifest(p)).toEqual(EMPTY_MANIFEST);
  });
});
