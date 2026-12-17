export type IntakeUploadSlot = { path: string; token: string };

/** Server-issued upload receipt kept across retries (finalize token + signed URLs). */
export type IntakeHandle = {
  submissionId: string;
  finalizeToken: string;
  uploads: IntakeUploadSlot[];
};

export type IntakeRetryState = {
  handle: IntakeHandle | null;
  uploadedPaths: string[];
};

export function emptyRetryState(): IntakeRetryState {
  return { handle: null, uploadedPaths: [] };
}

export function uploadedPathSet(state: IntakeRetryState): Set<string> {
  return new Set(state.uploadedPaths);
}

export function markUploaded(state: IntakeRetryState, path: string): IntakeRetryState {
  if (state.uploadedPaths.includes(path)) return state;
  return { ...state, uploadedPaths: [...state.uploadedPaths, path] };
}