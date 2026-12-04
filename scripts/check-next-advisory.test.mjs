// #151 Next.js advisory guard: scripts/check-next-advisory.mjs (AC-12..AC-19, AC-26, AC-27).
// Most cases use --from-json with variants derived in-test from the two real npm audit files; AC-18/19/27 put a
// fake `npm` first on PATH to exercise the real spawn path.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { REPO_ROOT } from './_testlib.mjs';

const SCRIPT = join(REPO_ROOT, 'scripts', 'check-next-advisory.mjs');
const FIX = join(REPO_ROOT, 'scripts', 'fixtures', 'next-advisory');
const ADV = JSON.parse(readFileSync(join(FIX, 'audit-next-16.4.3.json'), 'utf8'));
const CLEAN_PATH = join(FIX, 'audit-clean-0d7183c.json');
const ADV_PATH = join(FIX, 'audit-next-16.4.3.json');
const OK_LINE = 'check-next-advisory: ok (no Next.js advisories in npm audit)';
const clone = (o) => JSON.parse(JSON.stringify(o));

const tmp = mkdtempSync(join(tmpdir(), 'tv-adv-'));
let seq = 0;
const writeJson = (v) => {
  const f = join(tmp, `v${seq++}.json`);
  writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v));
  return f;
};

function cli(args, env = {}) {
  expect(existsSync(SCRIPT), 'scripts/check-next-advisory.mjs is missing (implement phase)').toBe(true);
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60000, env: { ...process.env, ...env } });
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '', out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
const fromJson = (v) => cli(['--from-json', typeof v === 'string' && existsSync(v) ? v : writeJson(v)]);

/** Rename the `next` entry (key and every name) to another package. */
function renamed(to) {
  const r = clone(ADV);
  const e = r.vulnerabilities.next;
  delete r.vulnerabilities.next;
  e.name = to;
  e.via = e.via.map((v) => ({ ...v, name: to, dependency: to }));
  r.vulnerabilities[to] = e;
  return r;
}

const POSTCSS = {
  name: 'postcss', severity: 'moderate', isDirect: false, effects: [], range: '<8.4.31', nodes: ['node_modules/postcss'], fixAvailable: true,
  via: [{ source: 1, name: 'postcss', dependency: 'postcss', title: 'x', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', severity: 'moderate', range: '<8.4.31' }],
};

describe('check-next-advisory --from-json (AC-12..AC-17)', () => {
  it('AC-12: the 16.4.3 report fails with every GHSA url, severity, fix and the upgrade line', () => {
    const r = cli(['--from-json', ADV_PATH]);
    expect(r.status).toBe(1);
    const urls = [...new Set(ADV.vulnerabilities.next.via.map((v) => v.url))];
    expect(urls).toHaveLength(7);
    for (const u of urls) expect(r.stderr).toContain(u);
    expect(r.stderr).toContain('7 Next.js security advisory(ies) affect the locked version');
    expect(r.stderr).toContain('[moderate]');
    expect(r.stderr).toContain('fix: next@16.5.0');
    expect(r.stderr).toContain('Upgrade Next.js within a day: bump next and eslint-config-next to the fixed version, npm install, open a PR (#151).');
  });

  it('AC-13: the clean report passes with the ok line', () => {
    const r = cli(['--from-json', CLEAN_PATH]);
    expect(r.status).toBe(0);
    expect(r.out).toContain(OK_LINE);
  });

  it('AC-14: an @next/env advisory fails and names @next/env', () => {
    const r = fromJson(renamed('@next/env'));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('@next/env');
  });

  it('AC-15: an advisory on a non-Next package only passes', () => {
    const r = fromJson(renamed('postcss'));
    expect(r.status).toBe(0);
    expect(r.out).toContain(OK_LINE);
  });

  it('AC-16: next affected only through a dependency (string via) passes with a note', () => {
    const rep = clone(ADV);
    rep.vulnerabilities.next.via = ['postcss'];
    const r = fromJson(rep);
    expect(r.status).toBe(0);
    expect(r.out).toContain('note:');
  });

  for (const [label, input] of [
    ['npm error JSON', '{"error":{"code":"ENOAUDIT","summary":"x"}}'],
    ['garbage', 'not json'],
  ]) {
    it(`AC-17: ${label} fails closed with exit 2`, () => {
      const r = fromJson(input);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('failing closed');
    });
  }
  it('AC-17: a missing file fails closed with exit 2', () => {
    const r = cli(['--from-json', join(tmp, 'does-not-exist.json')]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('failing closed');
  });
});

describe('check-next-advisory fake npm (AC-18, AC-19, AC-27)', () => {
  /** A fake `npm`: records argv one per line, prints a file, exits with a status or kills itself. */
  function fakeNpm({ print, status = 0, selfTerm = false }) {
    const dir = mkdtempSync(join(tmpdir(), 'tv-fakenpm-'));
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    const argsFile = join(dir, 'args.txt');
    const body = ['#!/bin/sh', `for a in "$@"; do echo "$a"; done > "${argsFile}"`];
    if (print) body.push(`cat "${print}"`);
    if (selfTerm) body.push('kill -TERM $$', 'sleep 5');
    body.push(`exit ${status}`);
    writeFileSync(join(bin, 'npm'), `${body.join('\n')}\n`);
    chmodSync(join(bin, 'npm'), 0o755);
    const run = () => cli([], { PATH: `${bin}${delimiter}${process.env.PATH}` });
    return { run, args: () => (existsSync(argsFile) ? readFileSync(argsFile, 'utf8').trim().split('\n') : null) };
  }

  it('AC-18: npm printing the 16.4.3 JSON with exit 1 -> exit 1, argv is exactly the audit command', () => {
    const f = fakeNpm({ print: ADV_PATH, status: 1 });
    const r = f.run();
    expect(f.args()).toEqual(['audit', '--package-lock-only', '--omit=dev', '--json']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('GHSA-');
  });

  it('AC-19: npm printing nothing with exit 1 -> exit 2', () => {
    const f = fakeNpm({ status: 1 });
    const r = f.run();
    expect(f.args()).toEqual(['audit', '--package-lock-only', '--omit=dev', '--json']);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('failing closed');
  });

  it('AC-27: clean JSON with npm exit 2 -> exit 2 naming "npm exited 2"', () => {
    const r = fakeNpm({ print: CLEAN_PATH, status: 2 }).run();
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('npm exited 2');
    expect(r.stderr).toContain('failing closed');
  });

  it('AC-27: clean JSON with npm exit 0 -> exit 0', () => {
    const r = fakeNpm({ print: CLEAN_PATH, status: 0 }).run();
    expect(r.status).toBe(0);
    expect(r.out).toContain(OK_LINE);
  });

  it('AC-27: clean JSON then npm killed by SIGTERM -> exit 2 naming "npm killed by SIGTERM"', () => {
    const r = fakeNpm({ print: CLEAN_PATH, selfTerm: true }).run();
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('npm killed by SIGTERM');
  });
});

describe('check-next-advisory malformed nested data (AC-26)', () => {
  const next = (r) => r.vulnerabilities.next;
  const variants = {
    'a: a via object without name': (r) => { delete next(r).via[0].name; },
    'b: a via object without url and source': (r) => { delete next(r).via[0].url; delete next(r).via[0].source; },
    'c: via is an object, not an array': (r) => { next(r).via = { name: 'next' }; },
    'd: a via item that is the number 5': (r) => { next(r).via.push(5); },
    'e: vulnerabilities.next is null': (r) => { r.vulnerabilities.next = null; },
    'f: vulnerabilities.next.name deleted': (r) => { delete next(r).name; },
    'g: a via object without name on an added non-Next entry': (r) => { const p = clone(POSTCSS); delete p.via[0].name; r.vulnerabilities.postcss = p; },
    'h: a via name with a trailing space': (r) => { next(r).via[0].name = 'next '; },
    'i: entry name differs from its key': (r) => { next(r).name = 'nextjs'; },
  };
  for (const [label, mutate] of Object.entries(variants)) {
    it(`${label} -> exit 2 failing closed, assess() invalid`, async () => {
      const rep = clone(ADV);
      mutate(rep);
      const r = fromJson(rep);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('failing closed');
      const { assess } = await import(SCRIPT);
      const a = assess(rep);
      expect(a.status).toBe('invalid');
      expect(typeof a.reason).toBe('string');
      expect(a.reason.length).toBeGreaterThan(0);
    });
  }
});

describe('check-next-advisory assess() (spec step 3)', () => {
  it('the 16.4.3 report is status advisory with 7 deduped advisories carrying fix next@16.5.0', async () => {
    const { assess } = await import(SCRIPT);
    const a = assess(clone(ADV));
    expect(a.status).toBe('advisory');
    expect(a.advisories).toHaveLength(7);
    expect(a.advisories[0]).toMatchObject({ name: 'next', severity: 'moderate', fix: 'next@16.5.0' });
    expect(Object.keys(a.advisories[0]).sort()).toEqual(['fix', 'name', 'range', 'severity', 'title', 'url']);
  });
  it('a duplicated advisory is deduped by url', async () => {
    const { assess } = await import(SCRIPT);
    const rep = clone(ADV);
    rep.vulnerabilities.next.via.push(clone(rep.vulnerabilities.next.via[0]));
    expect(assess(rep).advisories).toHaveLength(7);
  });
  it('fixAvailable true and false give the documented fix text', async () => {
    const { assess } = await import(SCRIPT);
    const t = clone(ADV);
    t.vulnerabilities.next.fixAvailable = true;
    expect(assess(t).advisories[0].fix).toBe('npm audit fix');
    const f = clone(ADV);
    f.vulnerabilities.next.fixAvailable = false;
    expect(assess(f).advisories[0].fix).toBe('no fixed version published yet');
  });
  it('the clean report is ok; an error report and a wrong auditReportVersion are invalid', async () => {
    const { assess } = await import(SCRIPT);
    expect(assess(JSON.parse(readFileSync(CLEAN_PATH, 'utf8'))).status).toBe('ok');
    expect(assess({ error: { code: 'x' } }).status).toBe('invalid');
    expect(assess({ ...clone(ADV), auditReportVersion: 1 }).status).toBe('invalid');
    expect(assess([]).status).toBe('invalid');
    expect(assess(null).status).toBe('invalid');
  });
  it('a low severity advisory still counts', async () => {
    const { assess } = await import(SCRIPT);
    const rep = clone(ADV);
    for (const v of rep.vulnerabilities.next.via) v.severity = 'low';
    rep.vulnerabilities.next.severity = 'low';
    const a = assess(rep);
    expect(a.status).toBe('advisory');
    expect(a.advisories[0].severity).toBe('low');
  });
});
