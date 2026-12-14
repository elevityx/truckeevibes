// AC-NA-52: static guard over newsletter admin sources.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const FILES = [
  'src/components/admin/NewsletterTab.tsx',
  'src/components/admin/NlOverview.tsx',
  'src/components/admin/NlSubscribers.tsx',
  'src/components/admin/NlIssues.tsx',
  'src/components/admin/NlHealth.tsx',
  'src/components/admin/nlAdmin.ts',
  'src/lib/data/adminNewsletter.ts',
];

const FORBIDDEN = [/console\./, /\blocalStorage\b/, /\bsessionStorage\b/, /\bhistory\./, /\blocation\./, /\bURLSearchParams\b/, /navigator\.sendBeacon/];

describe('newsletter admin static guard', () => {
  for (const f of FILES) {
    it(`${f} avoids forbidden browser APIs`, () => {
      const src = readFileSync(join(process.cwd(), f), 'utf8');
      for (const re of FORBIDDEN) {
        expect(src, re.source).not.toMatch(re);
      }
    });
  }
});