import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './_testlib.mjs';
import { adminNlIdentityFromDdl, adminNlIdentityFromTexts, finalAdminTabStateFromTexts } from './lib/admin-nl-ddl.mjs';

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

const STATS_DDL = `create or replace function public.admin_nl_stats() returns jsonb language plpgsql as $$ begin return '{}'::jsonb; end $$;`;
const S1_DDL = `
  create or replace function public.admin_nl_overview(p_include_tests boolean default false) returns jsonb language plpgsql as $$ begin return '{}'::jsonb; end $$;
  create or replace function public.admin_nl_subscribers(p_query text default null, p_status text default null, p_include_tests boolean default false, p_cursor text default null, p_limit integer default 25) returns jsonb language plpgsql as $$ begin return '{}'::jsonb; end $$;
  create or replace function public.admin_nl_remove(p_public_id uuid) returns jsonb language plpgsql as $$ begin return '{}'::jsonb; end $$;
  create or replace function public.admin_nl_issues(p_include_tests boolean default false, p_cursor text default null, p_limit integer default 10) returns jsonb language plpgsql as $$ begin return '{}'::jsonb; end $$;
  create or replace function public.admin_nl_issue(p_code text) returns jsonb language plpgsql as $$ begin return '{}'::jsonb; end $$;
  create or replace function public.admin_nl_health() returns jsonb language plpgsql as $$ begin return '{}'::jsonb; end $$;
`;
const RETIRE_DDL = `
  drop function public.admin_nl_overview(boolean);
  drop function public.admin_nl_subscribers(text, text, boolean, text, integer);
  drop function public.admin_nl_remove(uuid);
  drop function public.admin_nl_issues(boolean, text, integer);
  drop function public.admin_nl_issue(text);
  drop function public.admin_nl_health();
`;

describe('admin_nl DDL signatures', () => {
  it('normalizes active repo migrations to type-only identity signatures', () => {
    const sigs = adminNlIdentityFromDdl(join(REPO_ROOT, 'supabase', 'migrations'), FILES);
    expect(sigs).toEqual([
      'admin_nl_health()',
      'admin_nl_issue(text)',
      'admin_nl_issues(boolean, text, integer)',
      'admin_nl_overview(boolean)',
      'admin_nl_remove(uuid)',
      'admin_nl_stats()',
      'admin_nl_subscribers(text, text, boolean, text, integer)',
    ]);
  });

  it('drops all six parameterized S1 signatures on §4.3 type-only retirement while keeping admin_nl_stats()', () => {
    const sigs = adminNlIdentityFromTexts([STATS_DDL, S1_DDL, RETIRE_DDL]);
    expect(sigs).toEqual(['admin_nl_stats()']);
    expect(finalAdminTabStateFromTexts([STATS_DDL, S1_DDL])).toBe('active');
    expect(finalAdminTabStateFromTexts([STATS_DDL, S1_DDL, RETIRE_DDL])).toBe('retired');
  });

  it('ignores SQL line comments, block comments and string literals', () => {
    const commented = `
      -- drop function public.admin_nl_remove(uuid);
      /* drop function public.admin_nl_overview(boolean);
         /* nested drop function public.admin_nl_health(); */
      */
      select 'drop function public.admin_nl_issue(text);';
    `;
    const sigs = adminNlIdentityFromTexts([STATS_DDL, S1_DDL, commented]);
    expect(sigs).toHaveLength(7);
    expect(finalAdminTabStateFromTexts([STATS_DDL, S1_DDL, commented])).toBe('active');
  });

  it('throws on partial retirement (§1.4 requires all 6 or 0)', () => {
    const partial = 'drop function public.admin_nl_remove(uuid);';
    expect(() => finalAdminTabStateFromTexts([STATS_DDL, S1_DDL, partial])).toThrow(/partial/i);
  });
});
