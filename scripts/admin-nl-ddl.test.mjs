import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './_testlib.mjs';
import { adminNlIdentityFromDdl } from './lib/admin-nl-ddl.mjs';

const FILES = [
  '20261202000100_newsletter.sql',
  '20261202000200_newsletter_issues.sql',
  '20261202000300_newsletter_send.sql',
  '20261207000400_categories_main.sql',
  '20261210000100_newsletter_public_picks.sql',
  '20261211000100_newsletter_view_free.sql',
  '20261211000300_newsletter_confirm_again.sql',
  '20261211000500_newsletter_admin.sql',
];

describe('admin_nl DDL signatures', () => {
  it('keeps admin_nl_stats() and the six staff signatures, including argument types', () => {
    const sigs = adminNlIdentityFromDdl(join(REPO_ROOT, 'supabase', 'migrations'), FILES);
    expect(sigs).toContain('admin_nl_stats()');
    expect(sigs).toContain('admin_nl_subscribers(p_query text, p_status text, p_include_tests boolean, p_cursor text, p_limit integer)');
    expect(sigs).toContain('admin_nl_remove(p_public_id uuid)');
    expect(sigs).toContain('admin_nl_health()');
    expect(sigs).toHaveLength(7);
  });
});
