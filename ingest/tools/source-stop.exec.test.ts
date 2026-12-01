// Amendment R3 item 3 (rereview finding 2): the executable boundary. Runs scripts/source-stop.sh itself with a fake `supabase`
// (SUPABASE_BIN) and a fake `gh` (first on PATH), and the site origin pointed at a local HTTP server (SOURCE_STOP_ORIGIN, accepted
// only for http://127.0.0.1:<port>). Asserts exit codes, the printed receipts and what each fake received. No network, no project.
import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = join(process.cwd(), 'scripts', 'source-stop.sh');
const HIDDEN = [{ id: '0b9c7a54-0000-4000-a000-000000000001', slug: 'sample-hidden-event', day: '2027-02-01' }];

type Api = (url: URL) => { status: number; body: unknown };
interface Run { code: number; stdout: string; stderr: string; sql: string[]; gh: string[][]; http: string[] }

let dir = '';
let server: Server | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tv-source-stop-exec-'));
  chmodSync(dir, 0o700);
});
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function writeStub(name: string, body: string) {
  const p = join(dir, name);
  writeFileSync(p, `#!/usr/bin/env node\n${body}\n`, { mode: 0o700 });
  return p;
}

async function runStop(args: string[], opt: { ghExit?: number; sqlFail?: boolean; api?: Api; origin?: (port: number) => string } = {}): Promise<Run> {
  const http: string[] = [];
  const api: Api = opt.api ?? (() => ({ status: 200, body: { events: [], nextCursor: null } }));
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    http.push(`${req.method} ${url.pathname}${url.search}`);
    let status = 200;
    let body: string;
    if (url.pathname === '/data/events.json') body = JSON.stringify({ builtAt: new Date().toISOString(), events: [{ id: 'other', slug: 'other' }] });
    else if (url.pathname === '/') body = '<html><body>events</body></html>';
    else if (url.pathname === '/api/v1/events') { const r = api(url); status = r.status; body = JSON.stringify(r.body); }
    else { status = 404; body = 'nope'; }
    res.writeHead(status, { 'content-type': url.pathname === '/' ? 'text/html' : 'application/json' });
    res.end(body);
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;

  const sqlLog = join(dir, 'sql.log');
  const ghLog = join(dir, 'gh.log');
  // The fake database: the clock reads 400 s ago (so the 360 s API wait is already over), the hidden read returns HIDDEN.
  const supabase = writeStub('supabase', `
const fs = require('node:fs');
const a = process.argv.slice(2);
const f = a[a.indexOf('-f') + 1];
const q = fs.readFileSync(f, 'utf8');
fs.appendFileSync(${JSON.stringify(sqlLog)}, JSON.stringify({ args: a.filter((x) => x !== f), q }) + '\\n');
if (${opt.sqlFail ? 'true' : 'false'}) { process.stderr.write('connection refused\\n'); process.exit(1); }
let rows = [];
if (/select now\\(\\)/i.test(q)) rows = [{ t: new Date(Date.now() - 400000).toISOString() }];
else if (/owner_takedown/.test(q) && /^select id, slug/.test(q)) rows = ${JSON.stringify(HIDDEN)};
process.stdout.write(JSON.stringify(rows));`);
  writeStub('gh', `
require('node:fs').appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');
process.exit(${opt.ghExit ?? 0});`);

  const env = {
    ...process.env,
    PATH: `${dir}:${process.env.PATH ?? ''}`,
    SUPABASE_BIN: supabase,
    SOURCE_STOP_ORIGIN: (opt.origin ?? ((p) => `http://127.0.0.1:${p}`))(port),
  };
  const { code, stdout, stderr } = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile('bash', [SCRIPT, ...args], { env, timeout: 60_000 }, (err, so, se) => {
      const c = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0;
      resolve({ code: c, stdout: String(so), stderr: String(se) });
    });
  });
  const lines = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').filter(Boolean) : []);
  return {
    code, stdout, stderr,
    sql: lines(sqlLog).map((l) => (JSON.parse(l) as { args: string[]; q: string }).q),
    gh: lines(ghLog).map((l) => JSON.parse(l) as string[]),
    http,
  };
}

describe('R3-3 scripts/source-stop.sh at the executable boundary', () => {
  it('complete takedown: exit 0, receipts, the fakes saw the takedown, the rebuild and every check', async () => {
    const r = await runStop(['palisades-tahoe', 'C&D test 2027-01-05']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('hidden=1\n');
    expect(r.stdout).toContain(`${HIDDEN[0].id} ${HIDDEN[0].slug}\n`);
    expect(r.stdout).toContain('takedown complete: 1 events hidden, palisades-tahoe disabled');
    expect(r.sql).toHaveLength(3);
    expect(r.sql[0]).toMatch(/^do \$tk\$/);
    expect(r.sql[0]).toContain("x.slug = 'palisades-tahoe' for no key update");
    expect(r.sql[0]).toContain("'C&D test 2027-01-05'");
    expect(r.sql[1]).toMatch(/select now\(\)/);
    expect(r.gh).toEqual([['workflow', 'run', 'rebuild.yml', '-R', 'elevityx/truckeevibes']]);
    expect(r.http).toEqual([
      'GET /data/events.json',
      'GET /',
      'GET /api/v1/events?from=2027-02-01&to=2027-02-01&limit=500',
    ]);
  }, 90_000);

  it('the supabase CLI fails: exit 1, takedown incomplete: sql, nothing else runs', async () => {
    const r = await runStop(['palisades-tahoe', 'C&D test'], { sqlFail: true });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('takedown incomplete: sql');
    expect(r.stdout).not.toContain('takedown complete');
    expect(r.gh).toEqual([]);
    expect(r.http).toEqual([]);
  }, 90_000);

  it('gh fails: exit 1, takedown incomplete: rebuild, no site checks', async () => {
    const r = await runStop(['palisades-tahoe', 'C&D test'], { ghExit: 1 });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('takedown incomplete: rebuild');
    expect(r.http).toEqual([]);
  }, 90_000);

  it('the API still lists the hidden event: exit 1, takedown incomplete: verify_api', async () => {
    const r = await runStop(['palisades-tahoe', 'C&D test'], { api: () => ({ status: 200, body: { events: [{ id: 'x', slug: HIDDEN[0].slug }], nextCursor: null } }) });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('takedown incomplete: verify_api');
    expect(r.stdout).not.toContain('takedown complete');
  }, 90_000);

  it('an API page without nextCursor: exit 1, takedown incomplete: verify_api', async () => {
    const r = await runStop(['palisades-tahoe', 'C&D test'], { api: () => ({ status: 200, body: { events: [] } }) });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('takedown incomplete: verify_api');
  }, 90_000);

  it('bad slug: exit 64 before any database call', async () => {
    const r = await runStop(['Bad Slug!', 'C&D test']);
    expect(r.code).toBe(64);
    expect(r.sql).toEqual([]);
    expect(r.gh).toEqual([]);
  }, 90_000);

  it('an origin override that is not loopback http is refused (exit 64, no calls)', async () => {
    const r = await runStop(['palisades-tahoe', 'C&D test'], { origin: () => 'https://evil.example.test' });
    expect(r.code).toBe(64);
    expect(r.sql).toEqual([]);
    expect(r.gh).toEqual([]);
    expect(r.http).toEqual([]);
  }, 90_000);
});
