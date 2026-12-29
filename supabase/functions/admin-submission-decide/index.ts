// Staff POST: approve / decline / calendar / stop (svc_submission_*).
import { adminSubmissionClient, serviceClient, submissionDb, type SubmissionDb } from '../_shared/db.ts';
import { json, UUID } from '../_shared/http.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { adminPostAllowed, bearerOf, checkAdmin, publishableKey } from '../_shared/submissionAdmin.ts';
import { readCappedText } from '../_shared/readCapped.ts';
import { magicMime, publicExt, stripMetadata, verifyImage, type VerifiedMime } from '../_shared/submissionImage.ts';
import { storageObjectKey } from '../_shared/submissionRpc.ts';
import { allowedOrigins, serveStaff } from '../_shared/submissionOrigin.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.117.3';

const PRIVATE_BUCKET = 'submission-uploads';
const PUBLIC_BUCKET = 'event-media';

type Action = 'approve' | 'decline' | 'queue_calendar' | 'map_calendar_existing' | 'decline_calendar' | 'stop_series' | 'stop_series_remove';

interface DecideBody {
  id: string;
  action: Action;
  summary?: string | null;
  note?: string | null;
  source_slug?: string | null;
  approve_slots?: number[];
  categories?: string[];
}

function parseDecide(raw: string | null): DecideBody | null {
  if (!raw) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const id = typeof o.id === 'string' ? o.id : '';
  const action = o.action;
  if (!UUID.test(id)) return null;
  if (action !== 'approve' && action !== 'decline' && action !== 'queue_calendar' && action !== 'map_calendar_existing'
    && action !== 'decline_calendar' && action !== 'stop_series' && action !== 'stop_series_remove') return null;
  const categories = Array.isArray(o.categories)
    ? o.categories.filter((x) => typeof x === 'string') as string[]
    : undefined;
  return {
    id,
    action,
    summary: typeof o.summary === 'string' ? o.summary : null,
    note: typeof o.note === 'string' ? o.note : null,
    source_slug: typeof o.source_slug === 'string' ? o.source_slug.trim() || null : null,
    approve_slots: Array.isArray(o.approve_slots) ? o.approve_slots.filter((x) => typeof x === 'number') as number[] : undefined,
    categories: categories?.length ? categories : undefined,
  };
}

interface MediaRow { id?: string; path: string; slot?: number; name: string }

export interface DecideDeps {
  fetch: typeof fetch;
  log(code: string): void;
  db: SubmissionDb;
  storage: SupabaseClient['storage'];
  detail(jwt: string, id: string): Promise<{ media: MediaRow[] } | null>;
}

export async function publishDerivatives(
  storage: SupabaseClient['storage'],
  media: MediaRow[],
  slots: number[],
): Promise<{ submission_media_id: string; public_path: string; width: number; height: number; mime: VerifiedMime }[] | 'bad_media'> {
  const pick = new Set(slots);
  if (!pick.size) return [];
  const out: { submission_media_id: string; public_path: string; width: number; height: number; mime: VerifiedMime }[] = [];
  try {
  for (let i = 0; i < media.length; i++) {
    const m = media[i]!;
    const slot = m.slot ?? i + 1;
    if (!pick.has(slot)) continue;
    if (!m.id) throw new Error('bad_media');
    const { data, error } = await storage.from(PRIVATE_BUCKET).download(storageObjectKey(m.path));
    if (error || !data) throw new Error('bad_media');
    const buf = new Uint8Array(await data.arrayBuffer());
    const mime = magicMime(buf);
    if (!mime) throw new Error('bad_media');
    const stripped = stripMetadata(buf, mime);
    const verified = await verifyImage(stripped);
    if (verified === 'too_large' || verified === 'bad_magic' || verified === 'bad_image') throw new Error('bad_media');
    const public_path = `v1/${crypto.randomUUID()}.${publicExt(mime)}`;
    const { error: upErr } = await storage.from(PUBLIC_BUCKET).upload(public_path, stripped, { contentType: mime, upsert: false });
    if (upErr) throw new Error('bad_media');
    out.push({ submission_media_id: m.id, public_path, width: verified.width, height: verified.height, mime });
  }
  } catch {
    if (out.length) await storage.from(PUBLIC_BUCKET).remove(out.map(it => it.public_path));
    return 'bad_media';
  }
  return out;
}

export async function handle(req: Request, deps: DecideDeps, jwt: string, allowed = allowedOrigins()): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!adminPostAllowed(req, allowed)) { deps.log('admin_decide_origin'); return json(403, { error: 'forbidden' }); }
  const raw = await readCappedText(req, 4096);
  if (raw === null) return json(413, { error: 'too_large' });
  const body = parseDecide(raw);
  if (!body) return json(400, { error: 'bad_body' });

  try {
    if (body.action === 'decline') {
      const r = await deps.db.decline(body.id, body.note ?? null);
      return r.ok === false ? json(409, { error: r.code }) : json(200, { status: r.status ?? 'declined' });
    }
    if (body.action === 'stop_series' || body.action === 'stop_series_remove') {
      const r = await deps.db.stopSeries(body.id, body.action === 'stop_series_remove');
      return r.ok === false ? json(409, { error: r.code }) : json(200, { status: r.status ?? 'stopped' });
    }
    if (body.action === 'queue_calendar') {
      const r = await deps.db.mapCalendar(body.id, 'queued_terms_review', null);
      return r.ok === false ? json(409, { error: r.code }) : json(200, { status: r.status ?? 'mapped' });
    }
    if (body.action === 'map_calendar_existing') {
      if (!body.source_slug) return json(400, { error: 'bad_source' });
      const r = await deps.db.mapCalendar(body.id, 'mapped_existing', body.source_slug);
      return r.ok === false
        ? json(r.code === 'bad_source' ? 400 : 409, { error: r.code })
        : json(200, { status: r.status ?? 'mapped' });
    }
    if (body.action === 'decline_calendar') {
      const r = await deps.db.mapCalendar(body.id, 'declined', null);
      return r.ok === false ? json(409, { error: r.code }) : json(200, { status: r.status ?? 'declined' });
    }

    const summary = body.summary?.trim() ?? '';
    if (summary.length < 10 || summary.length > 600) return json(400, { error: 'bad_summary' });
    const detail = await deps.detail(jwt, body.id);
    if (!detail) return json(404, { error: 'not_found' });
    const published = await publishDerivatives(deps.storage, detail.media, body.approve_slots ?? []);
    if (published === 'bad_media' && detail.media.length) return json(400, { error: 'bad_media' });
    const paths = published === 'bad_media' ? [] : published.map((p) => p.public_path);
    const approveBody = {
      summary,
      categories: body.categories ?? ['community'],
      media: published === 'bad_media' ? [] : published.map((p) => ({
        submission_media_id: p.submission_media_id,
        public_path: p.public_path,
        width: p.width,
        height: p.height,
        social_cleared: false,
      })),
    };
    try {
      const r = await deps.db.approve(body.id, approveBody);
      if (r.ok === false) {
        if (paths.length) await deps.storage.from(PUBLIC_BUCKET).remove(paths);
        return json(409, { error: r.code });
      }
      return json(200, { status: r.status ?? 'approved' });
    } catch (e) {
      if (paths.length) await deps.storage.from(PUBLIC_BUCKET).remove(paths);
      throw e;
    }
  } catch {
    deps.log('admin_decide_rpc');
    return json(503, { error: 'unavailable' });
  }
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
      db: submissionDb(svc),
      storage: svc.storage,
      detail: async (token, id) => {
        const ac = adminSubmissionClient(sbUrl, pub, token);
        const { data, error } = await ac.rpc('admin_submission_detail', { p_id: id });
        if (error || !data || typeof data !== 'object') return null;
        const media = (data as { media?: MediaRow[] }).media;
        return { media: Array.isArray(media) ? media : [] };
      },
    }, jwt);
  });
}