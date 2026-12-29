import type { FinalizeResult, SubmitResult } from '@/lib/data/submissions';
import type { OrganizerIntakeBody } from '@/lib/submissions/payload';
import type { IntakeHandle, IntakeRetryState } from '@/lib/submissions/intakeHandle';
import { markUploaded, uploadedPathSet } from '@/lib/submissions/intakeHandle';

export type IntakeFlowDeps = {
  submit(body: OrganizerIntakeBody): Promise<SubmitResult>;
  upload(path: string, token: string, file: File): Promise<'ok' | 'fail'>;
  finalize(submissionId: string, finalizeToken: string): Promise<FinalizeResult>;
};

export type IntakeFlowInput = {
  body: OrganizerIntakeBody;
  files: readonly File[];
  retry: IntakeRetryState;
};

export type IntakeFlowSuccess = { ok: true; submissionId: string; retry: IntakeRetryState };
export type IntakeFlowFailure = {
  ok: false;
  /** 'photo': the server refused a photo. 'expired': the upload receipt is too old, so the next try needs a new request. */
  code: 'upload' | 'finalize' | 'photo' | Extract<SubmitResult, { ok: false }>['code'];
  retry: IntakeRetryState;
};
export type IntakeFlowOutcome = IntakeFlowSuccess | IntakeFlowFailure;

function uploadSlotsReady(created: Extract<SubmitResult, { ok: true }>): boolean {
  return Boolean(created.finalizeToken && created.uploads?.length);
}

function handleFromCreate(created: Extract<SubmitResult, { ok: true }>): IntakeHandle | null {
  if (created.status !== 'uploading' || !uploadSlotsReady(created)) return null;
  return {
    submissionId: created.submissionId,
    finalizeToken: created.finalizeToken!,
    uploads: created.uploads!,
  };
}

async function refreshUploadTokens(body: OrganizerIntakeBody, deps: IntakeFlowDeps): Promise<SubmitResult> {
  return deps.submit({ ...body, refresh_uploads: true, turnstile_token: body.turnstile_token ?? '' });
}

/** Resolve create/replay into a handle or a terminal pending result. */
async function resolveCreate(
  body: OrganizerIntakeBody,
  retry: IntakeRetryState,
  deps: IntakeFlowDeps,
): Promise<
  | { kind: 'pending'; submissionId: string; retry: IntakeRetryState }
  | { kind: 'handle'; handle: IntakeHandle; retry: IntakeRetryState }
  | { kind: 'fail'; result: SubmitResult }
> {
  if (retry.handle) {
    return { kind: 'handle', handle: retry.handle, retry };
  }

  let created = await deps.submit(body);
  if (!created.ok) return { kind: 'fail', result: created };

  if (created.status === 'pending') {
    return { kind: 'pending', submissionId: created.submissionId, retry: emptyRetry() };
  }

  if (created.status === 'uploading' && !uploadSlotsReady(created)) {
    const refreshed = await refreshUploadTokens(body, deps);
    if (!refreshed.ok) return { kind: 'fail', result: refreshed };
    created = refreshed;
  }

  if (created.status === 'uploading' && !uploadSlotsReady(created)) {
    return { kind: 'fail', result: { ok: false, code: 'unavailable' } };
  }

  if (created.status === 'pending') {
    return { kind: 'pending', submissionId: created.submissionId, retry: emptyRetry() };
  }

  const handle = handleFromCreate(created);
  if (!handle) return { kind: 'fail', result: { ok: false, code: 'unavailable' } };
  return { kind: 'handle', handle, retry: { handle, uploadedPaths: retry.uploadedPaths } };
}

function emptyRetry(): IntakeRetryState {
  return { handle: null, uploadedPaths: [] };
}

async function confirmPendingAfterAmbiguousFinalize(
  body: OrganizerIntakeBody,
  submissionId: string,
  deps: IntakeFlowDeps,
): Promise<boolean> {
  const replay = await deps.submit(body);
  return replay.ok && replay.status === 'pending' && replay.submissionId === submissionId;
}

async function rotateFinalizeToken(
  body: OrganizerIntakeBody,
  submissionId: string,
  deps: IntakeFlowDeps,
): Promise<IntakeHandle | 'pending' | 'expired' | null> {
  const refreshed = await refreshUploadTokens(body, deps);
  if (refreshed.ok && refreshed.status === 'pending' && refreshed.submissionId === submissionId) return 'pending';
  if (!refreshed.ok && refreshed.code === 'expired') return 'expired';
  if (!refreshed.ok || refreshed.status !== 'uploading' || !uploadSlotsReady(refreshed)) return null;
  if (refreshed.submissionId !== submissionId) return null;
  return handleFromCreate(refreshed);
}

async function finalizeWithRecovery(
  body: OrganizerIntakeBody,
  handle: IntakeHandle,
  deps: IntakeFlowDeps,
): Promise<'ok' | { fail: 'finalize' | 'photo' | 'expired'; handle: IntakeHandle }> {
  const attempt = async (h: IntakeHandle) => deps.finalize(h.submissionId, h.finalizeToken);

  let active = handle;
  let fin = await attempt(active);
  if (fin.ok && fin.status === 'pending') return 'ok';

  if (fin.ok === false && (fin.code === 'network' || fin.code === 'unavailable')) {
    fin = await attempt(active);
    if (fin.ok && fin.status === 'pending') return 'ok';
    if (await confirmPendingAfterAmbiguousFinalize(body, active.submissionId, deps)) return 'ok';
  }

  if (fin.ok === false && fin.code === 'bad_token') {
    const next = await rotateFinalizeToken(body, active.submissionId, deps);
    if (next === 'pending') return 'ok';
    if (next === 'expired') return { fail: 'expired', handle: active };
    if (next) {
      active = next;
      fin = await attempt(active);
      if (fin.ok && fin.status === 'pending') return 'ok';
      if (await confirmPendingAfterAmbiguousFinalize(body, active.submissionId, deps)) return 'ok';
    }
  }

  return { fail: fin.ok === false && fin.code === 'bad_upload' ? 'photo' : 'finalize', handle: active };
}

export async function runOrganizerIntakeFlow(input: IntakeFlowInput, deps: IntakeFlowDeps): Promise<IntakeFlowOutcome> {
  const resolved = await resolveCreate(input.body, input.retry, deps);
  if (resolved.kind === 'fail') {
    return { ok: false, code: resolved.result.ok ? 'unavailable' : resolved.result.code, retry: input.retry };
  }
  if (resolved.kind === 'pending') {
    return { ok: true, submissionId: resolved.submissionId, retry: emptyRetry() };
  }

  const handle = resolved.handle;
  let retry: IntakeRetryState = { handle, uploadedPaths: resolved.retry.uploadedPaths };
  const donePaths = uploadedPathSet(retry);

  for (let i = 0; i < handle.uploads.length; i++) {
    const up = handle.uploads[i]!;
    if (donePaths.has(up.path)) continue;
    const file = input.files[i];
    if (!file) {
      return { ok: false, code: 'upload', retry };
    }
    if ((await deps.upload(up.path, up.token, file)) !== 'ok') {
      return { ok: false, code: 'upload', retry };
    }
    retry = markUploaded(retry, up.path);
    donePaths.add(up.path);
  }

  retry = { handle, uploadedPaths: retry.uploadedPaths };

  const finOk = await finalizeWithRecovery(input.body, handle, deps);
  if (finOk !== 'ok') {
    retry = { handle: finOk.handle, uploadedPaths: retry.uploadedPaths };
    return { ok: false, code: finOk.fail, retry };
  }

  return { ok: true, submissionId: handle.submissionId, retry: emptyRetry() };
}