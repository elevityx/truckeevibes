import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeSessionExclusive } from './newsletter-admin-local-walk.mjs';

describe('local walk session file', () => {
  it('creates the session at mode 0600 and refuses an existing path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nladm-walk-'));
    const path = join(dir, 'session.json');
    try {
      writeSessionExclusive(path, '{"access_token":"x"}');
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(() => writeSessionExclusive(path, '{"access_token":"y"}')).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
