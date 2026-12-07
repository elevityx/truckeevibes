// Spec_Food_Drink_S3 AC14 (#192): the executable boundary of `regular-nights.ts verify`. Pattern: source-stop.exec.test.ts.
// Runs the real CLI with a fake `curl` first on PATH (answers from a JSON map, logs argv), SUPABASE_BIN = a fake supabase that logs every
// SQL file, and VITEST=true + TV_NIGHTS_HOSTS as the DNS test hook. Failing-first: the CLI file does not exist yet.
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './regular-nights';

const CLI = join(process.cwd(), 'ingest', 'tools', 'regular-nights.ts');
const UA = 'TruckeeVibesBot/1.0 (+https://truckeevibes.com/bot/)';
const BODY_A = `<html><body>${'<p>Come and eat with us all week long, friends.</p>'.repeat(20)} Taco Tuesday is on.</body></html>`;
const BODY_B = `<html><body>${'<p>Come and drink with us all week long, friends.</p>'.repeat(20)} Nothing special.</body></html>`;
let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'tv-rn-exec-')); chmodSync(dir, 0o700); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function stub(name: string, body: string) {
  const p = join(dir, name);
  writeFileSync(p, `#!/usr/bin/env node\n${body}\n`, { mode: 0o700 });
  return p;
}
async function run(opt: { vitest: boolean }) {
  const curlLog = join(dir, 'curl.log');
  const sqlLog = join(dir, 'sql.log');
  const answers = {
    'https://a.example.test/robots.txt': { status: 404, body: '' },
    'https://b.example.test/robots.txt': { status: 404, body: '' },
    'https://a.example.test/specials': { status: 200, body: BODY_A },
    'https://b.example.test/specials': { status: 200, body: BODY_B },
  };
  writeFileSync(join(dir, 'answers.json'), JSON.stringify(answers));
  writeFileSync(join(dir, 'hosts.json'), JSON.stringify({ 'a.example.test': ['203.0.113.10'], 'b.example.test': ['203.0.113.10'] }));
  stub('curl', `
const fs = require('node:fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(curlLog)}, JSON.stringify(a) + '\\n');
const url = a[a.length - 1];
const o = a[a.indexOf('-o') + 1];
const m = JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, 'answers.json'))}, 'utf8'))[url] || { status: 404, body: 'nf' };
fs.writeFileSync(o, m.body);
process.stdout.write(m.status + ' ');`);
  const supabase = stub('supabase', `
const fs = require('node:fs');
const a = process.argv.slice(2);
const f = a[a.indexOf('-f') + 1];
const q = fs.readFileSync(f, 'utf8');
fs.appendFileSync(${JSON.stringify(sqlLog)}, JSON.stringify(q) + '\\n');
let rows = [];
if (/regular_nights_expire/.test(q)) rows = [{ n: 0 }];
else if (/regular_nights_due/.test(q)) rows = [{ id: 1, url: 'https://a.example.test/specials', phrases: ['Taco Tuesday'] }, { id: 2, url: 'https://b.example.test/specials', phrases: ['Wine Wednesday'] }];
else if (/regular_nights_needs/.test(q)) rows = [];
else if (/regular_night_verdict/.test(q)) rows = [{ r: 'active' }];
process.stdout.write(JSON.stringify(rows));`);
  const outFile = join(dir, 'nights.json');
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}`, SUPABASE_BIN: supabase, TV_NIGHTS_HOSTS: join(dir, 'hosts.json') };
  if (opt.vitest) env.VITEST = 'true'; else delete env.VITEST;
  const { code } = await new Promise<{ code: number }>((resolve) => {
    execFile('npx', ['tsx', CLI, 'verify', '--out', outFile], { env, cwd: process.cwd(), timeout: 120_000 }, (err) => {
      resolve({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0 });
    });
  });
  const lines = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').filter(Boolean) : []);
  return { code, curl: lines(curlLog).map((l) => JSON.parse(l) as string[]), sql: lines(sqlLog).map((l) => JSON.parse(l) as string), outFile };
}

describe('AC14 regular-nights verify at the executable boundary', () => {
  it('every curl carries the honest UA, --proto =https, --resolve to the pinned IP and no -L; robots precedes each page; verdicts reach the database', async () => {
    const before = new Set(readdirSync(tmpdir()).filter((d) => d.startsWith('tv-nights-')));
    const r = await run({ vitest: true });
    const leaked = readdirSync(tmpdir()).filter((d) => d.startsWith('tv-nights-') && !before.has(d));
    expect(leaked).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.curl.length).toBeGreaterThanOrEqual(4);
    for (const a of r.curl) {
      expect(a[a.indexOf('-A') + 1]).toBe(UA);
      expect(a[a.indexOf('--proto') + 1]).toBe('=https');
      expect(a).not.toContain('-L');
      const host = new URL(a[a.length - 1]).hostname;
      expect(a[a.indexOf('--resolve') + 1]).toBe(`${host}:443:203.0.113.10`);
    }
    for (const host of ['a.example.test', 'b.example.test']) {
      const urls = r.curl.map((a) => a[a.length - 1]);
      expect(urls.indexOf(`https://${host}/robots.txt`)).toBeGreaterThanOrEqual(0);
      expect(urls.indexOf(`https://${host}/robots.txt`)).toBeLessThan(urls.indexOf(`https://${host}/specials`));
    }
    const verdicts = r.sql.filter((q) => /regular_night_verdict/.test(q));
    expect(verdicts.some((q) => /regular_night_verdict\(\s*1\s*,\s*'found'/.test(q))).toBe(true);
    expect(verdicts.some((q) => /regular_night_verdict\(\s*2\s*,\s*'missing'/.test(q))).toBe(true);
    expect(existsSync(r.outFile)).toBe(true);
    expect(statSync(r.outFile).mode & 0o777).toBe(0o600);
  }, 150_000);

  it('removes tv-nights-* temp dirs after a thrown error mid-run', async () => {
    const before = new Set(readdirSync(tmpdir()).filter((d) => d.startsWith('tv-nights-')));
    const curlLog = join(dir, 'curl.log');
    const sqlLog = join(dir, 'sql.log');
    writeFileSync(join(dir, 'hosts.json'), JSON.stringify({ 'a.example.test': ['203.0.113.10'] }));
    stub('curl', `
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(curlLog)}, '[]\\n');
process.stdout.write('200 ');`);
    stub('supabase', `
const fs = require('node:fs');
const a = process.argv.slice(2);
const f = a[a.indexOf('-f') + 1];
const q = fs.readFileSync(f, 'utf8');
fs.appendFileSync(${JSON.stringify(sqlLog)}, JSON.stringify(q) + '\\n');
let rows = [];
if (/regular_nights_expire/.test(q)) rows = [{ n: 0 }];
else if (/regular_nights_due/.test(q)) rows = [{ id: 1, url: 'https://a.example.test/specials', phrases: ['Taco Tuesday'] }];
else if (/regular_nights_needs/.test(q)) rows = [];
else if (/regular_night_verdict/.test(q)) rows = [{ r: 'active' }];
process.stdout.write(JSON.stringify(rows));`);
    const outDir = join(dir, 'out-is-dir');
    mkdirSync(outDir, { recursive: true });
    const envSave = { SUPABASE_BIN: process.env.SUPABASE_BIN, VITEST: process.env.VITEST, TV_NIGHTS_HOSTS: process.env.TV_NIGHTS_HOSTS, PATH: process.env.PATH };
    process.env.SUPABASE_BIN = join(dir, 'supabase');
    process.env.VITEST = 'true';
    process.env.TV_NIGHTS_HOSTS = join(dir, 'hosts.json');
    process.env.PATH = `${dir}:${process.env.PATH ?? ''}`;
    const code = await runCli(['verify', '--out', outDir]);
    process.env.SUPABASE_BIN = envSave.SUPABASE_BIN;
    process.env.VITEST = envSave.VITEST;
    process.env.TV_NIGHTS_HOSTS = envSave.TV_NIGHTS_HOSTS;
    process.env.PATH = envSave.PATH;
    const leaked = readdirSync(tmpdir()).filter((d) => d.startsWith('tv-nights-') && !before.has(d));
    expect(leaked).toEqual([]);
    expect(code).toBe(1);
  }, 150_000);

  it('control: TV_NIGHTS_HOSTS without VITEST=true is ignored, resolution fails, both rows are transient', async () => {
    const r = await run({ vitest: false });
    expect(r.code).toBe(0);
    const verdicts = r.sql.filter((q) => /regular_night_verdict/.test(q));
    expect(verdicts).toHaveLength(2);
    for (const q of verdicts) expect(q).toMatch(/'transient'/);
    expect(r.curl).toHaveLength(0);
  }, 150_000);
});
