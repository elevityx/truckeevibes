import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SUBMISSION_TERMS_VERSION } from './wording';

const read = (p: string) => readFileSync(join(import.meta.dirname, '../../..', p), 'utf8');

// F7: the id shown on /privacy/, the id the function sends and the id the database expects and stores are one id. If they drift,
// every submission is refused as `terms_stale`.
describe('submission wording id', () => {
  it('is the same on the page, in the function and in the database', () => {
    expect(read('supabase/functions/_shared/submissionRpc.ts')).toContain(`SUBMISSION_TERMS_VERSION = '${SUBMISSION_TERMS_VERSION}'`);
    const sql = read('supabase/migrations/20261216000100_organizer_submissions.sql');
    expect([...sql.matchAll(/submission_terms_version (?:text not null |set )?default '([^']+)'/g)].map((m) => m[1])).toEqual([
      SUBMISSION_TERMS_VERSION, SUBMISSION_TERMS_VERSION,
    ]);
  });
});
