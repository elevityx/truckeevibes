import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import worker from '../../workers/organizer-staging/index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const host = 'https://staging.example.test';
const intake = 'https://intakeabcdef.supabase.co';
const catalog = 'https://catalogfedcba.supabase.co';

const env = {
  STAGING_USER: 'tester',
  STAGING_PASSWORD: 'synthetic-test-password',
  INTAKE_ORIGIN: intake,
  CATALOG_ORIGIN: catalog,
  STAGING_SITE_URL: 'https://staging.example.test',
  ASSETS: {
    fetch(req) {
      assert.equal(req.headers.has('Authorization'), false);
      assert.equal(req.headers.has('Cookie'), false);
      return new Response('page', {
        headers: { 'Cache-Control': 'public, max-age=99', 'Content-Security-Policy': "script-src 'self'" },
      });
    },
  },
};

function req(path, credentials, method = 'GET') {
  const headers = { Cookie: 'synthetic=local-only' };
  if (credentials) headers.Authorization = 'Basic ' + btoa(credentials);
  return new Request(host + path, { method, headers });
}

test('wrangler example matches organizer staging contract', () => {
  const config = JSON.parse(readFileSync(join(here, '../../workers/organizer-staging/wrangler.example.json')));
  assert.equal(config.name, 'truckeevibes-staging');
  assert.equal(config.routes.length, 1);
  assert.equal(config.routes[0].pattern, 'staging.truckeevibes.com');
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.assets.run_worker_first, true);
  assert.ok(config.vars.INTAKE_ORIGIN.includes('supabase.co'));
  assert.ok(config.vars.CATALOG_ORIGIN.includes('supabase.co'));
  assert.notEqual(config.vars.INTAKE_ORIGIN, config.vars.CATALOG_ORIGIN);
});

test('every path fails closed without valid Basic auth', async () => {
  const paths = ['/', '/admin/', '/submit/', '/_next/static/app.js', '/robots.txt', '/api/v1/events', '/missing'];
  for (const path of paths) {
    for (const [request, vars] of [
      [req(path), env],
      [req(path, 'tester:wrong'), env],
      [req(path, 'tester:synthetic-test-password'), { ...env, STAGING_PASSWORD: '' }],
    ]) {
      const res = await worker.fetch(request, vars);
      assert.equal(res.status, 401);
      assert.match(res.headers.get('www-authenticate'), /Basic/);
      assert.match(res.headers.get('x-robots-tag'), /noindex/);
    }
  }
});

test('authorized pages allow admin and submit; CSP points at intake only with Turnstile', async () => {
  const credentials = 'tester:synthetic-test-password';
  for (const path of ['/admin/', '/submit/']) {
    const res = await worker.fetch(req(path, credentials), env);
    assert.equal(await res.text(), 'page');
    assert.match(res.headers.get('cache-control'), /no-store/);
    const csp = res.headers.get('content-security-policy');
    for (const api of ['storage', 'functions', 'rest', 'auth']) {
      assert.ok(csp.split(/[ ;]/).includes(intake + '/' + api + '/v1/'));
    }
    assert.match(csp, new RegExp(intake.replace(/\./g, '\\.') + '/functions/v1'));
    assert.match(csp, /challenges\.cloudflare\.com/);
    assert.doesNotMatch(csp, new RegExp(catalog.replace(/\./g, '\\.')));
    assert.doesNotMatch(csp, /list_events/);
  }
});

test('mutations on the staging host and prod-shaped API paths stay unavailable', async () => {
  const credentials = 'tester:synthetic-test-password';
  for (const path of ['/api/admin/dispatch', '/functions/v1/organizer-submit', '/auth/v1/token', '/rest/v1/rpc/list_events']) {
    assert.equal((await worker.fetch(req(path, credentials, 'POST'), env)).status, 405);
    assert.equal((await worker.fetch(req(path, credentials), env)).status, 404);
  }
  assert.equal((await worker.fetch(req('/sitemap.xml', credentials), env)).status, 404);
});

test('misconfigured intake or matching catalog/intake returns 503', async () => {
  const credentials = 'tester:synthetic-test-password';
  assert.equal((await worker.fetch(req('/', credentials), { ...env, INTAKE_ORIGIN: 'http://bad' })).status, 503);
  assert.equal(
    (await worker.fetch(req('/', credentials), { ...env, CATALOG_ORIGIN: env.INTAKE_ORIGIN })).status,
    503,
  );
});