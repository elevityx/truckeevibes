// Usage: node scripts/organizer-staging/deploy-organizer-staging.mjs /path/to/clean/checkout --deploy
// Load intake NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY and optional ORGANIZER_STAGING_CATALOG_PUBLISHABLE_KEY.
// Target: ~/Library/Application Support/TruckeeVibesStaging/organizer-target.json
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDeployEnv, validateOrganizerTarget } from './validate-target.mjs';

const source = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const checkout = resolve(process.argv[2] || '.');
if (process.argv.length > 4 || (process.argv[3] && process.argv[3] !== '--deploy')) {
  throw Error('Expected a checkout path and optionally --deploy');
}

const config = JSON.parse(readFileSync(join(source, 'workers/organizer-staging/wrangler.example.json')));
const target = validateOrganizerTarget(
  JSON.parse(readFileSync(join(homedir(), 'Library/Application Support/TruckeeVibesStaging/organizer-target.json'))),
);

if (config.name !== 'truckeevibes-staging' || config.routes.length !== 1 ||
    config.routes[0].pattern !== 'staging.truckeevibes.com' || config.workers_dev || config.preview_urls ||
    !config.assets.run_worker_first) {
  throw Error('Invalid organizer staging deployment configuration');
}

validateDeployEnv(target, process.env);

function git(...args) {
  const res = spawnSync('git', ['-C', checkout, ...args], { encoding: 'utf8' });
  if (res.status !== 0) throw Error('Git verification failed');
  return res.stdout.trim();
}

if (git('status', '--porcelain', '--untracked-files=no')) {
  throw Error('Use a clean tracked checkout to deploy organizer staging');
}
const ref = git('rev-parse', 'HEAD');

let snapshotFixture = target.snapshotFixture ? resolve(checkout, target.snapshotFixture) : '';
const snapWork = mkdtempSync(join(tmpdir(), 'tv-org-staging-snap-'));
try {
  if (!snapshotFixture) {
    const catalogKey = process.env.ORGANIZER_STAGING_CATALOG_PUBLISHABLE_KEY ?? '';
    if (!catalogKey) throw Error('Set ORGANIZER_STAGING_CATALOG_PUBLISHABLE_KEY or snapshot_fixture in organizer-target.json');
    snapshotFixture = join(snapWork, 'catalog-snapshot.json');
    const capture = spawnSync(
      process.execPath,
      [join(source, 'scripts/organizer-staging/fetch-catalog-snapshot.mjs'), target.catalogOrigin, snapshotFixture],
      { cwd: source, stdio: 'inherit', env: process.env },
    );
    if (capture.status !== 0) throw Error('Catalog snapshot capture failed');
  } else if (!existsSync(snapshotFixture)) {
    throw Error(`snapshot_fixture missing: ${snapshotFixture}`);
  }

  const catalogManifest = snapshotFixture + '.manifest.json';
  if (!existsSync(catalogManifest)) throw Error('Missing companion catalog .manifest.json');

  const release = spawnSync('npm', ['run', 'build'], {
    cwd: checkout,
    stdio: 'inherit',
    env: {
      ...process.env,
      CF_PAGES: '1',
      NEXT_PUBLIC_SITE_URL: target.stagingSite,
      NEXT_PUBLIC_SUPABASE_URL: target.intakeOrigin,
      SNAPSHOT_FIXTURE: snapshotFixture,
      MANIFEST_FIXTURE: catalogManifest,
    },
  });
  if (release.status !== 0 || git('rev-parse', 'HEAD') !== ref) {
    throw Error('Organizer staging build failed or checkout changed during build');
  }
} finally {
  rmSync(snapWork, { recursive: true, force: true });
}

const build = join(checkout, 'out');
const info = JSON.parse(readFileSync(join(build, 'build-info.json')));
const snap = JSON.parse(readFileSync(join(build, 'data/events.json')));
if (info.eventPages < 1 || !snap.events?.length || !snap.sources?.length || !existsSync(join(build, 'sources/index.html'))) {
  throw Error('Missing complete calendar build');
}
writeFileSync(join(build, 'staging-build.json'), JSON.stringify({
  commit: ref,
  builtAt: info.builtAt,
  mode: 'organizer-intake',
  intakeOrigin: target.intakeOrigin,
}));

const work = mkdtempSync(join(tmpdir(), 'tv-org-staging-'));
try {
  config.main = 'index.mjs';
  config.account_id = target.accountId;
  config.assets.directory = build;
  config.vars = {
    INTAKE_ORIGIN: target.intakeOrigin,
    CATALOG_ORIGIN: target.catalogOrigin,
    STAGING_SITE_URL: target.stagingSite,
    STAGING_USER: target.user,
  };
  cpSync(join(source, 'workers/organizer-staging/index.mjs'), join(work, 'index.mjs'));
  writeFileSync(join(work, 'wrangler.json'), JSON.stringify(config));
  const args = ['--yes', 'wrangler@4.162.0', 'deploy', '--config', join(work, 'wrangler.json')];
  if (process.argv[3] !== '--deploy') args.push('--dry-run', '--outdir', join(work, 'bundle'));
  const deploy = spawnSync('npx', args, { cwd: work, stdio: 'inherit' });
  if (deploy.status !== 0) process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}