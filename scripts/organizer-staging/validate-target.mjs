// Shared validation for organizer intake staging deploy (no secrets on disk).
export const PRODUCTION_SITE_URL = 'https://truckeevibes.com';
export const DEFAULT_STAGING_SITE_URL = 'https://staging.truckeevibes.com';

export function isHttpsSupabaseOrigin(origin) {
  if (typeof origin !== 'string' || !origin) return false;
  try {
    const u = new URL(origin);
    return u.protocol === 'https:' && /^[a-z0-9]+\.supabase\.co$/.test(u.hostname) && u.origin === origin;
  } catch {
    return false;
  }
}

/** @param {unknown} target */
export function validateOrganizerTarget(target) {
  if (!target || typeof target !== 'object') throw Error('Invalid organizer staging target');
  const t = /** @type {Record<string, unknown>} */ (target);
  const accountId = t.account_id;
  const user = t.user;
  const stagingSite = t.staging_site_url ?? DEFAULT_STAGING_SITE_URL;
  const intake = t.intake_origin;
  const catalog = t.catalog_origin;
  if (typeof accountId !== 'string' || !/^[0-9a-f]{32}$/.test(accountId)) throw Error('Invalid account_id');
  if (typeof user !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/i.test(user)) throw Error('Invalid staging user');
  if (typeof stagingSite !== 'string') throw Error('Invalid staging_site_url');
  const stagingUrl = new URL(stagingSite);
  if (stagingUrl.protocol !== 'https:' || stagingUrl.origin !== stagingSite.replace(/\/+$/, '')) {
    throw Error('staging_site_url must be an exact https origin');
  }
  if (stagingUrl.origin === PRODUCTION_SITE_URL) throw Error('staging_site_url must not be production');
  if (!isHttpsSupabaseOrigin(intake)) throw Error('Invalid intake_origin');
  if (!isHttpsSupabaseOrigin(catalog)) throw Error('Invalid catalog_origin');
  if (intake === catalog) throw Error('intake_origin must differ from catalog_origin (no prod backend for runtime)');
  if (t.snapshot_fixture != null && (typeof t.snapshot_fixture !== 'string' || !t.snapshot_fixture)) {
    throw Error('snapshot_fixture must be a non-empty path when set');
  }
  return {
    accountId,
    user,
    stagingSite: stagingUrl.origin,
    intakeOrigin: intake,
    catalogOrigin: catalog,
    snapshotFixture: typeof t.snapshot_fixture === 'string' ? t.snapshot_fixture : '',
  };
}

/**
 * @param {ReturnType<typeof validateOrganizerTarget>} target
 * @param {Record<string, string | undefined>} env
 */
export function validateDeployEnv(target, env) {
  const intakeUrl = env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const intakeKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '';
  if (intakeUrl !== target.intakeOrigin || !intakeKey) {
    throw Error('Load intake NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY before deploy.');
  }
  if (env.NEXT_PUBLIC_SITE_URL !== target.stagingSite) {
    throw Error(`NEXT_PUBLIC_SITE_URL must be ${target.stagingSite} for organizer staging.`);
  }
  if (env.SNAPSHOT_FIXTURE || env.MANIFEST_FIXTURE || env.NEXT_PUBLIC_FORCE_LIVE_ERROR) {
    throw Error('Remove fixture and force-live flags unless deploy sets SNAPSHOT_FIXTURE after catalog capture.');
  }
}