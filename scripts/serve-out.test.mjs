import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './_testlib.mjs';
import { createOutServer, headersFor, parseHeaders } from './serve-out.mjs';

describe('AC-SEO-S2-07 build-info.json headers and gitignore', () => {
  it('after npm run build, GET /build-info.json has cache-control no-store', async () => {
    expect(existsSync(join(REPO_ROOT, 'out/build-info.json'))).toBe(true);
    const rules = parseHeaders(readFileSync(join(REPO_ROOT, 'public', '_headers'), 'utf8'));
    expect(headersFor(rules, '/build-info.json').get('cache-control')).toBe('no-store');
    const root = join(REPO_ROOT, 'out');
    const server = createOutServer(root);
    const port = await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (!addr || typeof addr === 'string') reject(new Error('bad address'));
        else resolve(addr.port);
      });
    });
    try {
      const res = await fetch(`http://127.0.0.1:${port}/build-info.json`);
      expect(res.headers.get('cache-control')).toBe('no-store');
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('git check-ignore public/build-info.json succeeds', () => {
    const out = execFileSync('git', ['check-ignore', '-v', 'public/build-info.json'], { cwd: REPO_ROOT, encoding: 'utf8' });
    expect(out).toContain('public/build-info.json');
  });
});