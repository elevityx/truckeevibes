// POST organizer-submit-finalize → media_verify + svc_submission_finalize.
import { type SubmissionDb, serviceClient, submissionDb } from '../_shared/db.ts';
import { json, UUID } from '../_shared/http.ts';
import { log as nlLog } from '../_shared/nlLog.ts';
import { readCappedText } from '../_shared/readCapped.ts';
import { allowedOrigins, intakeCors, originAllowed } from '../_shared/submissionOrigin.ts';
import { verifyImage } from '../_shared/submissionImage.ts';
import { storageObjectKey } from '../_shared/submissionRpc.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.117.3';

export const MAX_BODY = 2048;
const BUCKET = 'submission-uploads';

export interface FinalizeDeps {
  log(code: string): void;
  db: SubmissionDb;
  storage: SupabaseClient['storage'];
  download(key: string): Promise<Uint8Array | null>;
}

function parseBody(raw: string | null): { submission_id: string; finalize_token: string } | null {
  if (!raw) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const submission_id = typeof o.submission_id === 'string' ? o.submission_id : '';
  const finalize_token = typeof o.finalize_token === 'string' ? o.finalize_token : '';
  if (!UUID.test(submission_id) || !finalize_token || !/^[0-9a-f]{32}$/.test(finalize_token)) return null;
  return { submission_id, finalize_token };
}

export interface SlotMeta { slot: number; path: string }

export async function verifySlots(
  slots: SlotMeta[],
  download: (key: string) => Promise<Uint8Array | null>,
): Promise<({ slot: number; mime: string; bytes: number; width: number; height: number; sha256: string })[] | 'bad_upload'> {
  const verified: { slot: number; mime: string; bytes: number; width: number; height: number; sha256: string }[] = [];
  for (const s of slots) {
    const buf = await download(storageObjectKey(s.path));
    if (!buf) return 'bad_upload';
    const vi = await verifyImage(buf);
    if (vi === 'too_large' || vi === 'bad_magic' || vi === 'bad_image') return 'bad_upload';
    verified.push({
      slot: s.slot,
      mime: vi.mime,
      bytes: buf.byteLength,
      width: vi.width,
      height: vi.height,
      sha256: vi.sha256,
    });
  }
  return verified;
}

export async function handle(req: Request, env: { allowed: Set<string> } | null, deps: FinalizeDeps): Promise<Response> {
  const allowed = env?.allowed ?? allowedOrigins();
  if (req.method === 'OPTIONS') {
    const origin = req.headers.get('Origin') ?? '';
    const cors = intakeCors(origin, allowed);
    if (!cors) return new Response(null, { status: 204 });
    return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info' } });
  }
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

  const origin = req.headers.get('Origin') ?? '';
  const cors = intakeCors(origin, allowed);
  const withCors = (r: Response) => {
    if (cors) for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
    r.headers.set('Cache-Control', 'no-store');
    return r;
  };
  if (!originAllowed(origin, allowed)) return withCors(json(403, { error: 'forbidden' }));

  const raw = await readCappedText(req, MAX_BODY);
  if (raw === null) return withCors(json(413, { error: 'too_large' }));
  const parsed = parseBody(raw);
  if (!parsed) return withCors(json(400, { error: 'bad_body' }));

  const slots = await deps.db.uploadSlots(parsed.submission_id, parsed.finalize_token);
  if (!slots?.length) return withCors(json(400, { error: 'bad_upload_receipt' }));
  const checked = await verifySlots(slots, deps.download);
  if (checked === 'bad_upload') return withCors(json(400, { error: 'bad_upload' }));

  for (const row of checked) {
    const ok = await deps.db.mediaVerify(parsed.submission_id, row.slot, row);
    if (!ok) return withCors(json(400, { error: 'bad_upload' }));
  }

  let fin: Awaited<ReturnType<SubmissionDb['finalize']>>;
  try {
    fin = await deps.db.finalize(parsed.submission_id, parsed.finalize_token);
  } catch {
    return withCors(json(503, { error: 'unavailable' }));
  }
  if (!fin.ok) return withCors(json(400, { error: fin.code }));
  deps.log('finalize_ok');
  return withCors(json(200, { submission_id: parsed.submission_id, status: 'pending' }));
}

if (import.meta.main) {
  const sb = serviceClient(Deno.env.get('SUPABASE_URL') ?? '');
  const env = { allowed: allowedOrigins() };
  Deno.serve((req) => {
    if (!sb) return Promise.resolve(json(503, { error: 'unavailable' }));
    const storage = sb.storage;
    return handle(req, env, {
      log: (c) => nlLog(c),
      db: submissionDb(sb),
      storage,
      download: async (key) => {
        const { data, error } = await storage.from(BUCKET).download(key);
        if (error || !data) return null;
        return new Uint8Array(await data.arrayBuffer());
      },
    });
  });
}