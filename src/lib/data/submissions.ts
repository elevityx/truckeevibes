import { publicEnv, supabaseConfigured } from '@/config/public-env';
import type { OrganizerIntakeBody } from '@/lib/submissions/payload';
import { storageObjectKey } from '@/lib/submissions/storageKey';
import { getSupabase } from '@/lib/supabase/client';

export type SubmitResult =
  | {
      ok: true;
      submissionId: string;
      status: 'pending' | 'uploading';
      replay?: boolean;
      finalizeToken?: string;
      uploads?: { path: string; token: string }[];
    }
  | { ok: false; code: 'network' | 'forbidden' | 'unavailable' | 'rate_limited' | 'invalid' | 'config' };

export type FinalizeResult =
  | { ok: true; status: 'pending' }
  | { ok: false; code: 'network' | 'forbidden' | 'unavailable' | 'bad_token' | 'config' };

function fnUrl(name: string): string {
  const base = publicEnv.supabaseUrl.replace(/\/$/, '');
  return `${base}/functions/v1/${name}`;
}

function intakeHeaders(): HeadersInit {
  const key = publicEnv.supabaseKey;
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
}

export async function organizerSubmit(body: OrganizerIntakeBody): Promise<SubmitResult> {
  if (!supabaseConfigured()) return { ok: false, code: 'config' };
  try {
    const res = await fetch(fnUrl('organizer-submit'), {
      method: 'POST',
      headers: intakeHeaders(),
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    if (res.status === 403) return { ok: false, code: 'forbidden' };
    if (res.status === 429) return { ok: false, code: 'rate_limited' };
    if (res.status === 503) return { ok: false, code: 'unavailable' };
    if (res.status === 400) return { ok: false, code: 'invalid' };
    if (!res.ok) return { ok: false, code: 'unavailable' };
    const raw = (await res.json()) as Record<string, unknown>;
    const submissionId = typeof raw.submission_id === 'string' ? raw.submission_id : '';
    const status = raw.status;
    if (status !== 'uploading' && status !== 'pending') return { ok: false, code: 'invalid' };
    if (!submissionId) return { ok: false, code: 'unavailable' };
    const out: Extract<SubmitResult, { ok: true }> = { ok: true, submissionId, status };
    if (raw.replay === true) out.replay = true;
    if (typeof raw.finalize_token === 'string') out.finalizeToken = raw.finalize_token;
    if (Array.isArray(raw.uploads)) {
      out.uploads = raw.uploads
        .map((u) => {
          if (!u || typeof u !== 'object') return null;
          const row = u as Record<string, unknown>;
          const path = typeof row.path === 'string' ? row.path : '';
          const token = typeof row.token === 'string' ? row.token : '';
          return path && token ? { path, token } : null;
        })
        .filter(Boolean) as { path: string; token: string }[];
    }
    return out;
  } catch {
    return { ok: false, code: 'network' };
  }
}

export async function uploadSubmissionMedia(
  path: string,
  token: string,
  file: File,
): Promise<'ok' | 'fail'> {
  if (!supabaseConfigured()) return 'fail';
  try {
    const key = storageObjectKey(path);
    const { error } = await getSupabase().storage.from('submission-uploads').uploadToSignedUrl(key, token, file, {
      contentType: file.type || 'application/octet-stream',
      upsert: false,
    });
    return error ? 'fail' : 'ok';
  } catch {
    return 'fail';
  }
}

export async function organizerFinalize(submissionId: string, finalizeToken: string): Promise<FinalizeResult> {
  if (!supabaseConfigured()) return { ok: false, code: 'config' };
  try {
    const res = await fetch(fnUrl('organizer-submit-finalize'), {
      method: 'POST',
      headers: intakeHeaders(),
      body: JSON.stringify({ submission_id: submissionId, finalize_token: finalizeToken }),
      cache: 'no-store',
    });
    if (res.status === 403) return { ok: false, code: 'forbidden' };
    if (res.status === 400) {
      try {
        const raw = (await res.json()) as Record<string, unknown>;
        if (raw.error === 'bad_upload_receipt') return { ok: false, code: 'bad_token' };
      } catch {
        /* fall through */
      }
      return { ok: false, code: 'unavailable' };
    }
    if (res.status === 503) return { ok: false, code: 'unavailable' };
    if (!res.ok) return { ok: false, code: 'unavailable' };
    try {
      const raw = (await res.json()) as Record<string, unknown>;
      if (raw.status === 'pending') return { ok: true, status: 'pending' };
    } catch {
      return { ok: false, code: 'unavailable' };
    }
    return { ok: false, code: 'unavailable' };
  } catch {
    return { ok: false, code: 'network' };
  }
}

export type SubmitErrorCode = Extract<SubmitResult, { ok: false }>['code'];

export function submitUserMessage(code: SubmitErrorCode): string {
  switch (code) {
    case 'rate_limited':
      return 'Too many submissions right now. Please wait a bit and try again.';
    case 'forbidden':
      return 'This form can only be used from the TruckeeVibes site.';
    case 'network':
      return "Can't reach the server. Check your connection and try again.";
    case 'invalid':
      return 'Something in the form could not be accepted. Check the fields and try again.';
    case 'config':
      return 'Submissions are not available in this build.';
    default:
      return 'Something went wrong. Try again in a moment.';
  }
}
