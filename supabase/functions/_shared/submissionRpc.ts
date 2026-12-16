export function ipKeyHex(ip: Uint8Array): string {
  return [...ip].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Object key inside bucket `submission-uploads` (SQL stores `submission-uploads/<id>/<slot>`). */
export function storageObjectKey(storagePath: string): string {
  const p = storagePath.replace(/^\/+/, '');
  return p.startsWith('submission-uploads/') ? p.slice('submission-uploads/'.length) : p;
}