// AC-NA-57: the local-stack guard refuses anything that is not this repo's loopback stack.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './_testlib.mjs';

const GUARD = join(REPO_ROOT, 'scripts/lib/local-stack-guard.mjs');
const DB = 'postgresql://postgres@127.0.0.1:55422/postgres';
const API = 'http://127.0.0.1:55421';
const WRAP = 'node scripts/lib/local-stack-guard.mjs --exec ';

const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));

function sourceOf(rel) {
  const path = join(REPO_ROOT, rel);
  if (!existsSync(path)) throw new Error(`missing ${rel}`);
  return readFileSync(path, 'utf8');
}

function beforeClient(rel, marker) {
  const text = sourceOf(rel);
  const guardAt = text.indexOf('assertLocalStack(');
  const clientAt = text.indexOf(marker);
  expect(guardAt, `${rel} calls assertLocalStack`).toBeGreaterThanOrEqual(0);
  expect(clientAt, `${rel} contains ${marker}`).toBeGreaterThanOrEqual(0);
  expect(guardAt).toBeLessThan(clientAt);
}

async function loadGuard() {
  if (!existsSync(GUARD)) throw new Error('missing scripts/lib/local-stack-guard.mjs');
  return import('./lib/local-stack-guard.mjs');
}

function reason(fn) {
  try {
    fn();
    return '';
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

describe('AC-NA-57 local stack guard', () => {
  it('AC-NA-57 package scripts dispatch through the guard', () => {
    expect(pkg.scripts['db:reset']).toBe(`${WRAP}supabase db reset`);
    expect(pkg.scripts['db:test']).toBe(`${WRAP}supabase test db supabase/tests/*.test.sql`);
    expect(pkg.scripts['db:test:concurrency']).toBe(`${WRAP}node --test --test-concurrency=1 scripts/db-concurrency.dbtest.mjs scripts/source-stop.dbtest.mjs scripts/newsletter-concurrency.dbtest.mjs scripts/dedupe-busy.dbtest.mjs scripts/takedown-busy.dbtest.mjs`);
    expect(pkg.scripts['db:test:reapply']).toBe(`${WRAP}node --test --test-concurrency=1 scripts/tahoe-donner-reapply.dbtest.mjs scripts/bars-aviation-reapply.dbtest.mjs scripts/newsletter-reapply.dbtest.mjs scripts/categories-main-reapply.dbtest.mjs scripts/food-drink-s2-reapply.dbtest.mjs scripts/regular-nights-reapply.dbtest.mjs`);
    expect(pkg.scripts['db:test:rest']).toBe(`${WRAP}node --test scripts/manifest-rest.dbtest.mjs scripts/api-rest.dbtest.mjs scripts/newsletter-admin-rest.dbtest.mjs`);
  });

  it('AC-NA-57 reapply calls assertLocalStack before new URL(DB_URL)', () => {
    const text = sourceOf('scripts/newsletter-reapply.dbtest.mjs');
    const guardAt = text.indexOf('assertLocalStack(');
    const urlAt = text.indexOf('new URL(DB_URL)');
    expect(guardAt, 'reapply calls assertLocalStack').toBeGreaterThanOrEqual(0);
    expect(urlAt).toBeGreaterThanOrEqual(0);
    expect(guardAt).toBeLessThan(urlAt);
  });

  it('AC-NA-57 concurrency calls assertLocalStack before the first client', () => {
    beforeClient('scripts/newsletter-concurrency.dbtest.mjs', 'mk()');
  });

  it('AC-NA-57 REST calls assertLocalStack before its client and fetch', () => {
    const text = sourceOf('scripts/newsletter-admin-rest.dbtest.mjs');
    const guardAt = text.indexOf('assertLocalStack(');
    const clientAt = text.indexOf('new pg.Client');
    const fetchAt = text.indexOf('fetch(');
    expect(guardAt, 'REST calls assertLocalStack').toBeGreaterThanOrEqual(0);
    expect(clientAt).toBeGreaterThan(guardAt);
    expect(fetchAt).toBeGreaterThan(guardAt);
  });

  it('AC-NA-57 local walk calls assertLocalStack before its client', () => {
    const text = sourceOf('scripts/newsletter-admin-local-walk.mjs');
    const guardAt = text.indexOf('assertLocalStack(');
    const clientAt = Math.min(
      ...['new pg.Client', 'fetch('].map((m) => {
        const at = text.indexOf(m);
        return at < 0 ? Number.POSITIVE_INFINITY : at;
      }),
    );
    expect(guardAt, 'local walk calls assertLocalStack').toBeGreaterThanOrEqual(0);
    expect(guardAt).toBeLessThan(clientAt);
  });

  it('AC-NA-57 accepts loopback postgres URLs and a runtime-assembled password', async () => {
    const { assertLocalStack, pgHost } = await loadGuard();
    expect(() => assertLocalStack({ dbUrl: DB })).not.toThrow();
    expect(() => assertLocalStack({ dbUrl: 'postgresql://postgres@localhost:55422/postgres' })).not.toThrow();
    expect(() => assertLocalStack({ dbUrl: 'postgresql://postgres@[::1]:55422/postgres' })).not.toThrow();
    expect(pgHost('[::1]')).toBe('::1');
    expect(pgHost('127.0.0.1')).toBe('127.0.0.1');
    const pw = ['p', 'o', 's', 't', 'g', 'r', 'e', 's'].join('');
    const user = ['post', 'gres'].join('');
    const scheme = ['postgres', 'ql'].join('');
    expect(() => assertLocalStack({ dbUrl: `${scheme}://${user}:${pw}@127.0.0.1:55422/postgres`, apiUrl: API })).not.toThrow();
  });

  it('AC-NA-57 rejects a database that is not this stack', async () => {
    const { assertLocalStack } = await loadGuard();
    expect(reason(() => assertLocalStack({ dbUrl: 'postgresql://postgres@127.0.0.1:55422/otherdb' }))).toBe('not_local_stack: db_name');
    expect(reason(() => assertLocalStack({ dbUrl: 'postgresql://postgres@127.0.0.1:55422' }))).toBe('not_local_stack: db_name');
    expect(reason(() => assertLocalStack({}))).toBe('not_local_stack: db_url');
    expect(reason(() => assertLocalStack({ dbUrl: 'not a url' }))).toBe('not_local_stack: db_url');
    expect(reason(() => assertLocalStack({ dbUrl: 'postgresql://postgres@db.remote.example.test:55422/postgres' }))).toBe('not_local_stack: db_host');
    expect(reason(() => assertLocalStack({ dbUrl: 'postgresql://postgres@127.0.0.1:54322/postgres' }))).toBe('not_local_stack: db_port');
    expect(reason(() => assertLocalStack({ dbUrl: `${DB}?sslmode=disable` }))).toBe('not_local_stack: db_url');
    expect(reason(() => assertLocalStack({ dbUrl: DB, apiUrl: 'http://127.0.0.1:54321' }))).toBe('not_local_stack: api_port');
    expect(reason(() => assertLocalStack({ dbUrl: DB, apiUrl: 'https://project.example.test' }))).toBe('not_local_stack: api_host');
    const user = ['us', 'er'].join('');
    const secret = ['se', 'cret'].join('');
    expect(reason(() => assertLocalStack({ dbUrl: DB, apiUrl: `http://${user}:${secret}@127.0.0.1:55421` }))).toBe('not_local_stack: api_url');
    expect(reason(() => assertLocalStack({ dbUrl: DB, apiUrl: `${API}/?x=1` }))).toBe('not_local_stack: api_url');
  });

  it('AC-NA-57 aggregate refuses before a child starts', () => {
    if (!existsSync(GUARD)) throw new Error('missing scripts/lib/local-stack-guard.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'nladm-guard-'));
    const spy = join(dir, 'spy');
    const fake = join(dir, 'supabase');
    writeFileSync(fake, '#!/bin/sh\nexit 1\n');
    chmodSync(fake, 0o755);
    const child = [process.execPath, '-e', `require('fs').writeFileSync(process.env.SPY, 'ran')`];
    const run = (extraEnv, script) => {
      if (script) writeFileSync(fake, script);
      chmodSync(fake, 0o755);
      return spawnSync(process.execPath, [GUARD, '--exec', ...child], {
        cwd: REPO_ROOT,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, SPY: spy, ...extraEnv },
        encoding: 'utf8',
      });
    };
    try {
      const down = run({});
      expect(down.status).not.toBe(0);
      expect(down.stderr).toContain('not_local_stack: status');
      expect(down.stderr).not.toContain('SERVICE_ROLE');
      expect(existsSync(spy)).toBe(false);
      const incomplete = run({}, '#!/bin/sh\necho STOPPED=1\n');
      expect(incomplete.stderr).toContain('not_local_stack: status');
      expect(existsSync(spy)).toBe(false);
      const remote = run(
        { DB_URL: 'postgresql://postgres@db.remote.example.test:55422/postgres' },
        '#!/bin/sh\necho DB_URL=postgresql://postgres@127.0.0.1:55422/postgres\necho API_URL=http://127.0.0.1:55421\n',
      );
      expect(remote.stderr).toContain('not_local_stack: db_host');
      expect(existsSync(spy)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AC-NA-57 a healthy status does not start a reset aimed at another target', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nladm-guard-'));
    const spy = join(dir, 'spy');
    const fakeBin = join(dir, 'bin');
    const fake = join(fakeBin, 'supabase');
    mkdirSync(join(dir, 'supabase'), { recursive: true });
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(dir, 'supabase', 'config.toml'), 'project_id = "truckeevibes"\n[api]\nport = 55421\n[db]\nport = 55422\n');
    writeFileSync(fake, '#!/bin/sh\nif [ "$1" = status ]; then echo DB_URL=postgresql://postgres@127.0.0.1:55422/postgres; echo API_URL=http://127.0.0.1:55421; exit 0; fi\necho ran > "$SPY"\nexit 0\n');
    chmodSync(fake, 0o755);
    const env = {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH}`,
      SPY: spy,
      DB_URL: 'postgresql://postgres@127.0.0.1:55422/postgres',
      API_URL: 'http://127.0.0.1:55421',
    };
    try {
      const linked = spawnSync(process.execPath, [GUARD, '--exec', 'supabase', 'db', 'reset', '--linked'], {
        cwd: dir, env, encoding: 'utf8',
      });
      expect(linked.status).not.toBe(0);
      expect(existsSync(spy)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AC-NA-57 refuses a different local project on the same ports across all five entry points and T0 preflight', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nladm-wrongproj-'));
    const spy = join(dir, 'spy');
    const fakeBin = join(dir, 'bin');
    mkdirSync(join(dir, 'supabase'), { recursive: true });
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(dir, 'supabase', 'config.toml'), 'project_id = "otherproject"\n[api]\nport = 55421\n[db]\nport = 55422\n');
    writeFileSync(
      join(fakeBin, 'supabase'),
      '#!/bin/sh\nif [ "$1" = status ]; then echo DB_URL=postgresql://postgres@127.0.0.1:55422/postgres; echo API_URL=http://127.0.0.1:55421; exit 0; fi\necho ran >> "$SPY"\nexit 0\n',
    );
    chmodSync(join(fakeBin, 'supabase'), 0o755);
    writeFileSync(join(fakeBin, 'node-spy'), '#!/bin/sh\necho ran >> "$SPY"\nexit 0\n');
    chmodSync(join(fakeBin, 'node-spy'), 0o755);
    const env = {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH}`,
      SPY: spy,
      DB_URL: 'postgresql://postgres@127.0.0.1:55422/postgres',
      API_URL: 'http://127.0.0.1:55421',
    };
    const commands = [
      ['--aggregate'], // T0 preflight
      ['--exec', 'supabase', 'db', 'reset'],
      ['--exec', 'supabase', 'test', 'db', 'supabase/tests/59_newsletter_admin.test.sql'],
      ['--exec', 'node', '--test', '--test-concurrency=1', 'scripts/newsletter-concurrency.dbtest.mjs'],
      ['--exec', 'node', '--test', '--test-concurrency=1', 'scripts/newsletter-reapply.dbtest.mjs'],
      ['--exec', 'node', '--test', 'scripts/newsletter-admin-rest.dbtest.mjs'],
    ];
    try {
      for (const argv of commands) {
        const res = spawnSync(process.execPath, [GUARD, ...argv], { cwd: dir, env, encoding: 'utf8' });
        expect(res.status, argv.join(' ')).not.toBe(0);
        expect(res.stderr, argv.join(' ')).toContain('not_local_stack: status');
        expect(existsSync(spy), argv.join(' ')).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
