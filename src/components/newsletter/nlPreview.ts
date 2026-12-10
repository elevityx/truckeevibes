/** §16.23: exact `?nl=preview` on the current page (client-only). */
export function isNlPreviewQuery(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('nl') === 'preview';
}

let previewAutoOpened = false;

/** Returns true the first time per full page load when preview mode is active. */
export function consumePreviewAutoOpen(): boolean {
  if (!isNlPreviewQuery()) return false;
  if (previewAutoOpened) return false;
  previewAutoOpened = true;
  return true;
}

/** @internal vitest only */
export function resetNlPreviewSession(): void {
  previewAutoOpened = false;
}