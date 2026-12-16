// Read-only catalog capture for organizer staging builds (production list_* RPCs only).
// Usage: ORGANIZER_STAGING_CATALOG_PUBLISHABLE_KEY=<publishable> node scripts/organizer-staging/fetch-catalog-snapshot.mjs <catalog_origin> <output.json>
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isHttpsSupabaseOrigin } from './validate-target.mjs';

const repo = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const catalogOrigin = process.argv[2];
const out = resolve(process.argv[3] ?? '');
const key = process.env.ORGANIZER_STAGING_CATALOG_PUBLISHABLE_KEY ?? '';

if (process.argv.length !== 4 || !out.endsWith('.json')) throw Error('Expected catalog_origin and output .json path');
if (!isHttpsSupabaseOrigin(catalogOrigin)) throw Error('catalog_origin must be https *.supabase.co');
if (!key) throw Error('Set ORGANIZER_STAGING_CATALOG_PUBLISHABLE_KEY for read-only catalog capture');

const snap = spawnSync('npm', ['run', 'snapshot'], {
  cwd: repo,
  stdio: 'inherit',
  env: {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: catalogOrigin,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key,
    SNAPSHOT_FIXTURE: '',
    MANIFEST_FIXTURE: '',
    CF_PAGES: '',
  },
});
if (snap.status !== 0) process.exit(snap.status ?? 1);

const built = join(repo, 'public/data/events.json');
if (!existsSync(built)) throw Error('Snapshot did not write public/data/events.json');
const data = JSON.parse(readFileSync(built, 'utf8'));
if (!Array.isArray(data.events) || !data.events.length) throw Error('Catalog snapshot has no events');
const manifest = join(repo, '.build/event-pages.json');
const info = JSON.parse(readFileSync(join(repo, 'public/build-info.json'), 'utf8'));
if (!info.eventPages || !data.sources?.length) throw Error('Catalog capture is incomplete');
const catalog = JSON.parse(readFileSync(manifest, 'utf8'));
delete catalog.builtAt; // The snapshot fixture accepts the RPC envelope.
writeFileSync(out + '.manifest.json', JSON.stringify(catalog));
cpSync(built, out);
console.log(`catalog snapshot: events=${data.events.length} sources=${data.sources?.length ?? 0}`);