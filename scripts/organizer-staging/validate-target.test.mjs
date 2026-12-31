import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  DEFAULT_STAGING_SITE_URL,
  PRODUCTION_SITE_URL,
  validateDeployEnv,
  validateOrganizerTarget,
} from './validate-target.mjs';

const good = {
  account_id: '0123456789abcdef0123456789abcdef',
  user: 'staging',
  staging_site_url: DEFAULT_STAGING_SITE_URL,
  intake_origin: 'https://aaaabbbbcccc.supabase.co',
  catalog_origin: 'https://ddddccccbbbb.supabase.co',
};

test('validateOrganizerTarget accepts separated intake and catalog', () => {
  const t = validateOrganizerTarget(good);
  assert.equal(t.intakeOrigin, good.intake_origin);
  assert.equal(t.catalogOrigin, good.catalog_origin);
});

test('validateOrganizerTarget rejects prod site, equal origins, and bad ids', () => {
  assert.throws(() => validateOrganizerTarget({ ...good, staging_site_url: PRODUCTION_SITE_URL }));
  assert.throws(() => validateOrganizerTarget({ ...good, intake_origin: good.catalog_origin }));
  assert.throws(() => validateOrganizerTarget({ ...good, account_id: 'short' }));
});

test('validateDeployEnv requires intake env on staging site URL', () => {
  const t = validateOrganizerTarget(good);
  validateDeployEnv(t, {
    NEXT_PUBLIC_SUPABASE_URL: good.intake_origin,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'synthetic-publishable',
    NEXT_PUBLIC_SITE_URL: DEFAULT_STAGING_SITE_URL,
  });
  assert.throws(() => validateDeployEnv(t, {
    NEXT_PUBLIC_SUPABASE_URL: good.catalog_origin,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'k',
    NEXT_PUBLIC_SITE_URL: DEFAULT_STAGING_SITE_URL,
  }));
  assert.throws(() => validateDeployEnv(t, {
    NEXT_PUBLIC_SUPABASE_URL: good.intake_origin,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'k',
    NEXT_PUBLIC_SITE_URL: PRODUCTION_SITE_URL,
    SNAPSHOT_FIXTURE: 'x',
  }));
});