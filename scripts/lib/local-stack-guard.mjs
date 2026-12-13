/** Throws Error('not_local_stack: <db_host|db_port|db_name|api_host|api_port|db_url|api_url|status>') unless the URLs name this repo's local stack.
 *  Ports come from supabase/config.toml ([api] port, [db] port: 55421 / 55422). Call before any client is built. */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

function ports() {
  const text = readFileSync(join(ROOT, 'supabase', 'config.toml'), 'utf8');
  let section = '';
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
    if (named && section === '') continue;
    const num = line.match(/^port\s*=\s*(\d+)/);
    if (!num) continue;
    if (section === 'api') api = Number(num[1]);
    if (section === 'db') db = Number(num[1]);
  }
  if (!api || !db) throw new Error('not_local_stack: status');
  return { api, db };
}

function fail(code) {
  throw new Error(`not_local_stack: ${code}`);
}

function hostOf(url) {
  const host = url.hostname.startsWith('[') && url.hostname.endsWith(']')
    ? url.hostname.slice(1, -1)
    : url.hostname;
  return host;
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

function aggregate() {
  const { api, db } = ports();
  const status = spawnSync('supabase', ['status', '-o', 'env'], { cwd: ROOT, encoding: 'utf8' });
  if (status.status !== 0) fail('status');
  const env = parseStatus(status.stdout);
  if (!env.DB_URL || !env.API_URL) fail('status');
  assertLocalStack({ dbUrl: env.DB_URL, apiUrl: env.API_URL });
  const dbUrl = process.env.DB_URL || `postgresql://postgres@127.0.0.1:${db}/postgres`;
  const apiUrl = process.env.API_URL || `http://127.0.0.1:${api}`;
  assertLocalStack({ dbUrl, apiUrl });
}

function main() {
  const args = process.argv.slice(2);
  const execAt = args.indexOf('--exec');
  if (execAt >= 0) {
    aggregate();
    const cmd = args.slice(execAt + 1);
    if (cmd.length === 0) fail('status');
    const child = spawnSync(cmd[0], cmd.slice(1), { cwd: process.cwd(), env: process.env, stdio: 'inherit' });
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
