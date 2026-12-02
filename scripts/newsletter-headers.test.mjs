// AC-N1-42 / Amendment N1d-1 #8: /newsletter/* headers from public/_headers
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './_testlib.mjs';
import { headersFor, parseHeaders } from './serve-out.mjs';

const rules = parseHeaders(readFileSync(join(REPO_ROOT, 'public', '_headers'), 'utf8'));

describe('AC-N1-42 newsletter path headers', () => {
  for (const path of ['/newsletter/confirm/', '/newsletter/manage/', '/newsletter/unsubscribed/']) {
    it(`${path} has no-store, noindex, and Referrer-Policy exactly no-referrer`, () => {
      const h = headersFor(rules, path);
      expect(h.get('cache-control')).toBe('no-store');
      expect(h.get('x-robots-tag')).toBe('noindex');
      expect(h.get('referrer-policy')).toBe('no-referrer');
    });
  }
});