/** Throws Error('not_local_stack: <db_host|db_port|db_name|api_host|api_port|db_url|api_url|status>') unless the URLs name this repo's local stack.
 *  Ports come from supabase/config.toml ([api] port, [db] port: 55421 / 55422). Call before any client is built. */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

function readConfig(rootDir = ROOT) {
  let text;
  try {
    text = readFileSync(join(rootDir, 'supabase', 'config.toml'), 'utf8');
  } catch {
    fail('status');
  }
  let section = '';
  let projectId = '';
  let api = 0;
  let db = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const sec = line.match(/^\[([^\]]+)\]/);
    if (sec) {
      section = sec[1];
      continue;
    }
    const named = line.match(/^project_id\s*=\s*"([^"]+)"/);
    if (named && section === '') {
      projectId = named[1];
      continue;
    }
    const num = line.match(/^port\s*=\s*(\d+)/);
    if (!num) continue;
    if (section === 'api') api = Number(num[1]);
    if (section === 'db') db = Number(num[1]);
  }
  if (!projectId || !api || !db) fail('status');
  return { projectId, api, db };
}

function ports() {
  const { api, db } = readConfig(ROOT);
  return { api, db };
}

function fail(code) {
  throw new Error(`not_local_stack: ${code}`);
}

export function pgHost(hostname) {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

function hostOf(url) {
  const host = url.hostname.startsWith('[') && url.hostname.endsWith(']')
    ? url.hostname.slice(1, -1)
    : url.hostname;
  return pgHost(host);
}

export function assertLocalStack({ dbUrl, apiUrl } = {}) {
  const { api, db } = ports();
  if (!dbUrl) fail('db_url');
  let dbParsed;
  try {
    dbParsed = new URL(dbUrl);
  } catch {
    fail('db_url');
  }
  if (dbParsed.protocol !== 'postgresql:' && dbParsed.protocol !== 'postgres:') fail('db_url');
  if (dbParsed.search || dbParsed.hash) fail('db_url');
  const dbHost = hostOf(dbParsed);
  if (!LOOPBACK.has(dbHost)) fail('db_host');
  if (Number(dbParsed.port) !== db) fail('db_port');
  if (dbParsed.pathname !== '/postgres') fail('db_name');
  if (apiUrl == null || apiUrl === '') return;
  let apiParsed;
  try {
    apiParsed = new URL(apiUrl);
  } catch {
    fail('api_url');
  }
  if (apiParsed.username || apiParsed.password || apiParsed.search || apiParsed.hash) fail('api_url');
  const apiHost = hostOf(apiParsed);
  if (!LOOPBACK.has(apiHost)) fail('api_host');
  if (apiParsed.protocol !== 'http:') fail('api_url');
  if (Number(apiParsed.port) !== api) fail('api_port');
  if (apiParsed.pathname !== '' && apiParsed.pathname !== '/') fail('api_url');
}

function parseStatus(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) {
      let value = m[2];
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
      out[m[1]] = value;
    }
  }
  return out;
}

const CONCURRENCY = ['node', '--test', '--test-concurrency=1', 'scripts/db-concurrency.dbtest.mjs', 'scripts/source-stop.dbtest.mjs', 'scripts/newsletter-concurrency.dbtest.mjs', 'scripts/dedupe-busy.dbtest.mjs', 'scripts/takedown-busy.dbtest.mjs'];
const REAPPLY = ['node', '--test', '--test-concurrency=1', 'scripts/tahoe-donner-reapply.dbtest.mjs', 'scripts/bars-aviation-reapply.dbtest.mjs', 'scripts/newsletter-reapply.dbtest.mjs', 'scripts/categories-main-reapply.dbtest.mjs', 'scripts/food-drink-s2-reapply.dbtest.mjs', 'scripts/regular-nights-reapply.dbtest.mjs'];
const REST = ['node', '--test', 'scripts/manifest-rest.dbtest.mjs', 'scripts/api-rest.dbtest.mjs', 'scripts/newsletter-admin-rest.dbtest.mjs'];

function sameArgs(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** The five package scripts, with the db:test glob already expanded to test files. No --linked or --db-url. */
const KNOWN_NODE_TESTS = new Set([...CONCURRENCY.slice(3), ...REAPPLY.slice(3), ...REST.slice(2)]);

export function childArgvAllowed(cmd) {
  if (sameArgs(cmd, ['supabase', 'db', 'reset'])) return true;
  if (sameArgs(cmd, CONCURRENCY) || sameArgs(cmd, REAPPLY) || sameArgs(cmd, REST)) return true;
  if (cmd[0] === 'node' && cmd[1] === '--test') {
    const files = cmd[2] === '--test-concurrency=1' ? cmd.slice(3) : cmd.slice(2);
    return files.length > 0 && files.every((p) => KNOWN_NODE_TESTS.has(p));
  }
  if (cmd[0] === 'supabase' && cmd[1] === 'test' && cmd[2] === 'db' && cmd.length > 3) {
    return cmd.slice(3).every((p) => /^supabase\/tests\/[A-Za-z0-9_.-]+\.test\.sql$/.test(p));
  }
  return false;
}

function aggregate() {
  const workdir = process.cwd();
  const expected = readConfig(ROOT);
  const target = readConfig(workdir);
  if (target.projectId !== expected.projectId || target.api !== expected.api || target.db !== expected.db) {
    fail('status');
  }
  const status = spawnSync('supabase', ['status', '-o', 'env'], { cwd: workdir, encoding: 'utf8' });
  if (status.status !== 0) fail('status');
  const env = parseStatus(status.stdout);
  if (!env.DB_URL || !env.API_URL) fail('status');
  if (env.PROJECT_ID && env.PROJECT_ID !== expected.projectId) fail('status');
  assertLocalStack({ dbUrl: env.DB_URL, apiUrl: env.API_URL });
  if (process.env.DB_URL || process.env.API_URL) {
    assertLocalStack({ dbUrl: process.env.DB_URL || env.DB_URL, apiUrl: process.env.API_URL || env.API_URL });
  }
  if (process.env.DB_URL && process.env.DB_URL !== env.DB_URL) fail('db_url');
  if (process.env.API_URL && process.env.API_URL !== env.API_URL) fail('api_url');
  return { workdir, DB_URL: env.DB_URL, API_URL: env.API_URL };
}

function main() {
  const args = process.argv.slice(2);
  const execAt = args.indexOf('--exec');
  if (execAt >= 0) {
    const checked = aggregate();
    const cmd = args.slice(execAt + 1);
    if (!childArgvAllowed(cmd)) fail('exec');
    const child = spawnSync(cmd[0], cmd.slice(1), {
      cwd: checked.workdir,
      env: { ...process.env, DB_URL: checked.DB_URL, API_URL: checked.API_URL },
      stdio: 'inherit',
    });
    process.exit(child.status === null ? 1 : child.status);
  }
  if (args.includes('--aggregate')) {
    aggregate();
    return;
  }
  assertLocalStack({ dbUrl: process.env.DB_URL, apiUrl: process.env.API_URL });
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'not_local_stack: status');
    process.exit(1);
  }
}
