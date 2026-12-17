// Amendment N1d-2 #2: the fixture build points NEXT_PUBLIC_SUPABASE_URL at serve-out's local stub (`/__sb/`), so the real
// enroll RPC call stays in the bundle and Playwright mocks it with page.route; unmocked, the stub answers like a quiet backend.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from './_testlib.mjs';
import { createOutServer } from './serve-out.mjs';
import { mkTmp } from './_tmp.mjs';

const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
let server;
let base;
const snap = {
  builtAt: '2026-10-15T13:04:00Z',
  events: [{ id: 'e1', slug: 's', title: 'T', startsAt: '2026-10-16T00:00:00.000Z', allDay: false, ticketUrl: null, priceKind: 'free' }],
  sources: [{ name: 'Example Source A', homepageUrl: 'https://example.org/', status: 'active' }],
};

beforeAll(async () => {
  const root = mkTmp('sb-stub-');
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'events.json'), JSON.stringify(snap));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>x</title>');
  server = createOutServer(root).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

const rpc = (name, body = {}) =>
  fetch(`${base}/__sb/rest/v1/rpc/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('build:fixture env', () => {
  it('sets a dummy local Supabase URL and key, and no fixture flag', () => {
    const s = pkg.scripts['build:fixture'];
    expect(s).toContain('NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:4173/__sb');
    expect(s).toMatch(/NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=\S+/);
    expect(s).not.toMatch(new RegExp(['NL', 'FIXTURE'].join('_')));
  });
});

describe('serve-out /__sb/ stub', () => {
  it('public_nl_enroll_open → true', async () => {
    const r = await rpc('public_nl_enroll_open');
    expect(r.status).toBe(200);
    expect(await r.json()).toBe(true);
  });
  it('public_nl_next_sends → nulls', async () => {
    expect(await (await rpc('public_nl_next_sends')).json()).toEqual({ weekly: null, monthly: null });
  });
  it('list_events → the snapshot rows in RPC (snake_case) shape', async () => {
    const rows = await (await rpc('list_events', { p_days: 120 })).json();
    expect(rows).toEqual([{ id: 'e1', slug: 's', title: 'T', starts_at: '2026-10-16T00:00:00.000Z', all_day: false, ticket_url: null, price_kind: 'free' }]);
  });
  it('list_sources_public → the snapshot sources', async () => {
    expect(await (await rpc('list_sources_public')).json()).toEqual([{ name: 'Example Source A', homepage_url: 'https://example.org/', status: 'active' }]);
  });
  it('list_regular_nights → [] by default (Spec_Food_Drink_S3 AC21: build:fixture pages and pixel baselines are unchanged)', async () => {
    const r = await rpc('list_regular_nights');
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual([]);
  });
  it('public_event_media → empty envelope (organizer detail RPC; no console 404 on home-sheet)', async () => {
    const r = await rpc('public_event_media', { p_event_id: '00000000-0000-4000-8000-000000000005' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ v: 1, items: [] });
  });
  it('anything else → 404 JSON', async () => {
    const r = await rpc('admin_whoami');
    expect(r.status).toBe(404);
  });
  it('static files are still served', async () => {
    expect((await fetch(`${base}/`)).status).toBe(200);
  });
});
