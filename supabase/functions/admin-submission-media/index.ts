// Staff POST: signed 5-minute preview URLs for private submission uploads (AAL2).
import { adminSubmissionClient, serviceClient } from '../_shared/db.ts';
import { json, UUID } from '../_shared/http.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { adminPostAllowed, bearerOf, checkAdmin, publishableKey } from '../_shared/submissionAdmin.ts';
import { allowedOrigins, serveStaff } from '../_shared/submissionOrigin.ts';
import { storageObjectKey } from '../_shared/submissionRpc.ts';
import { readCappedText } from '../_shared/readCapped.ts';

const BUCKET = 'submission-uploads';
const TTL = 300;

interface MediaRow { path: string; name: string; type: string; size: number }

function parseId(raw: string | null): string | null {
  if (!raw) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const id = (v as Record<string, unknown>).id;
  return typeof id === 'string' && UUID.test(id) ? id : null;
}

export interface MediaDeps {
  fetch: typeof fetch;
  log(code: string): void;
  detail(jwt: string, id: string): Promise<{ media: MediaRow[] } | null>;
  sign(path: string): Promise<string | null>;
}

export async function handle(req: Request, deps: MediaDeps, allowed = allowedOrigins()): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!adminPostAllowed(req, allowed)) {
    deps.log('admin_media_origin');
    return json(403, { error: 'forbidden' });
  }
  const jwt = bearerOf(req);
  if (!jwt) return json(401, { error: 'unauthorized' });

  const raw = await readCappedText(req, 512);
  if (raw === null) return json(413, { error: 'too_large' });
  const id = parseId(raw);
  if (!id) return json(400, { error: 'bad_body' });

  const detail = await deps.detail(jwt, id);
  if (!detail) return json(404, { error: 'not_found' });

  const urls: { name: string; url: string; path: string }[] = [];
  for (const m of detail.media) {
    const url = await deps.sign(m.path);
    if (!url) return json(503, { error: 'unavailable' });
    urls.push({ name: m.name, url, path: m.path });
  }
  deps.log('admin_media_ok');
  return json(200, { urls });
}

if (import.meta.main) {
  const sbUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const pub = publishableKey();
  const svc = serviceClient(sbUrl);
  serveStaff(async (req) => {
    if (!svc || !pub) return json(503, { error: 'unavailable' });
    const jwt = bearerOf(req);
    if (!jwt) return json(401, { error: 'unauthorized' });
    const who = await checkAdmin(jwt, fetch);
    if (who === 'unauthorized') return json(401, { error: 'unauthorized' });
    if (who === 'forbidden') return json(403, { error: 'forbidden' });
    if (who !== 'admin') return json(503, { error: 'unavailable' });
    return handle(req, {
      fetch,
      log: (c) => nlLog(c),
      detail: async (jwt, id) => {
        const ac = adminSubmissionClient(sbUrl, pub, jwt);
        const { data, error } = await ac.rpc('admin_submission_detail', { p_id: id });
        if (error || !data || typeof data !== 'object') return null;
        const media = (data as { media?: MediaRow[] }).media;
        return Array.isArray(media) ? { media } : { media: [] };
      },
      sign: async (path) => {
        const { data, error } = await svc.storage.from(BUCKET).createSignedUrl(storageObjectKey(path), TTL);
        return error || !data?.signedUrl ? null : data.signedUrl;
      },
    });
  });
}