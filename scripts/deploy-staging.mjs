// Usage: node scripts/deploy-staging.mjs /path/to/clean/checkout --deploy (omit --deploy for dry-run).
// The normal release build is made in a clean checkout with dependencies installed and public catalog vars loaded.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = dirname(dirname(fileURLToPath(import.meta.url)));
const checkout = resolve(process.argv[2] || '.');
if (process.argv.length > 4 || (process.argv[3] && process.argv[3] !== '--deploy')) throw Error('Expected a checkout and optionally --deploy');
const config = JSON.parse(readFileSync(join(source, 'workers/staging/wrangler.example.json')));
const target = JSON.parse(readFileSync(join(homedir(), 'Library/Application Support/TruckeeVibesStaging/target.json')));
const origin = new URL(target.catalog_origin);
if (!/^[0-9a-f]{32}$/.test(target.account_id) || origin.protocol !== 'https:' ||
    !/^[a-z0-9]+\.supabase\.co$/.test(origin.hostname) || origin.origin !== target.catalog_origin ||
    !/^[a-z][a-z0-9_-]{0,31}$/i.test(target.user)) throw Error('Invalid staging target');
if (config.name !== 'truckeevibes-staging' || config.routes.length !== 1 ||
    config.routes[0].pattern !== 'staging.truckeevibes.com' || config.workers_dev || config.preview_urls ||
    !config.assets.run_worker_first) throw Error('Invalid staging deployment configuration');
function git(...args) {
  const res = spawnSync('git', ['-C', checkout, ...args], { encoding:'utf8' });
  if (res.status !== 0) throw Error('Git verification failed');
  return res.stdout.trim();
}
if (git('status','--porcelain','--untracked-files=no')) throw Error('Use a clean tracked checkout to deploy staging');
const ref = git('rev-parse','HEAD');
if (process.env.NEXT_PUBLIC_SUPABASE_URL !== target.catalog_origin || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.SNAPSHOT_FIXTURE || process.env.MANIFEST_FIXTURE || process.env.NEXT_PUBLIC_FORCE_LIVE_ERROR) {
  throw Error('Load the public catalog URL and publishable key and remove fixture flags before a staging build.');
}
const release = spawnSync('npm',['run','build'],{cwd:checkout,stdio:'inherit',env:{...process.env,CF_PAGES:'1',NEXT_PUBLIC_SITE_URL:'https://staging.truckeevibes.com'}});
if (release.status !== 0 || git('rev-parse','HEAD') !== ref) throw Error('Staging build failed or checkout changed during build');

const build = join(checkout, 'out');
const info = JSON.parse(readFileSync(join(build,'build-info.json')));
const snap = JSON.parse(readFileSync(join(build,'data/events.json')));
if (info.eventPages < 1 || !snap.events?.length || !snap.sources?.length || !existsSync(join(build,'sources/index.html'))) throw Error('Missing complete calendar build');
writeFileSync(join(build,'staging-build.json'),JSON.stringify({commit:ref,builtAt:info.builtAt}));
const work = mkdtempSync(join(tmpdir(),'truckeevibes-staging-'));
try {
  config.main = 'index.mjs'; config.account_id = target.account_id;
  config.assets.directory = build; config.vars = { CATALOG_ORIGIN: target.catalog_origin, STAGING_USER: target.user };
  cpSync(join(source,'workers/staging/index.mjs'),join(work,'index.mjs'));
  writeFileSync(join(work,'wrangler.json'),JSON.stringify(config));
  const args = ['--yes','wrangler@4.162.0','deploy','--config',join(work,'wrangler.json')];
  if (process.argv[3] !== '--deploy') args.push('--dry-run','--outdir',join(work,'bundle'));
  const deploy = spawnSync('npx',args,{cwd:work,stdio:'inherit'});
  if (deploy.status !== 0) process.exitCode = 1;
} finally { rmSync(work,{recursive:true,force:true}); }
