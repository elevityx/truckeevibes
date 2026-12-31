// Test-only stand-in for Supabase behind serve-out (Amendment N1d-2 #2). `npm run build:fixture` points
// NEXT_PUBLIC_SUPABASE_URL at http://127.0.0.1:4173/__sb, so the bundle keeps its real Supabase calls (the enroll RPC
// included) and Playwright mocks them with page.route. Unmocked, this answers like a quiet backend that matches the
// fixture snapshot (out/data/events.json), so the list, Sources and the visual checks see the same rows as first paint.
// Production builds never point here: the Pages build has the real URL, and this file is only loaded by serve-out.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const STUB_PREFIX = '/__sb/';

const snake = (k) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const toRow = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [snake(k), v]));

function snapshot(root) {
  const f = join(root, 'data', 'events.json');
  if (!existsSync(f)) return { events: [], sources: [] };
  const s = JSON.parse(readFileSync(f, 'utf8'));
  return { events: Array.isArray(s.events) ? s.events : [], sources: Array.isArray(s.sources) ? s.sources : [] };
}

/** The RPC answers by name; undefined = not stubbed. */
export function stubRpc(root, name) {
  switch (name) {
    case 'public_nl_enroll_open':
      return true;
    case 'public_nl_next_sends':
      return { weekly: null, monthly: null };
    case 'public_nl_latest_picks':
      return null;
    case 'list_events':
      return snapshot(root).events.map(toRow);
    case 'list_sources_public':
      return snapshot(root).sources.map(toRow);
    case 'list_regular_nights':
      return [];
    case 'public_event_media':
      return { v: 1, items: [] };
    default:
      return undefined;
  }
}

/** Handles a request under /__sb/ and returns true, or returns false for any other path. */
export function handleSupabaseStub(root, req, res, pathname) {
  if (!pathname.startsWith(STUB_PREFIX)) return false;
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  req.resume(); // drain any body; the stub answers by path only
  const m = /^\/__sb\/rest\/v1\/rpc\/([a-z0-9_]+)$/.exec(pathname);
  const out = m ? stubRpc(root, m[1]) : undefined;
  if (out === undefined) send(404, { message: 'not in the fixture stub' });
  else send(200, out);
  return true;
}
