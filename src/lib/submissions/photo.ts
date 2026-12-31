// Every photo is drawn upright onto a small canvas before upload. That makes phone photos of any size fit the server limits, keeps
// portrait photos upright, and leaves the camera's hidden data (location included) on the organizer's device.

export const MAX_IMAGES = 3;
export const PHOTO_MAX_EDGE = 1600;
/** A 48-megapixel phone photo is 10 to 25 MB; this only stops files a phone could not open anyway. */
const MAX_PICK_BYTES = 60 * 1024 * 1024;
const JPEG_QUALITY = 0.85;

export type PreparedPhoto = { ok: true; file: File } | { ok: false; message: string };

export function fitWithin(width: number, height: number, max = PHOTO_MAX_EDGE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** A short, plain name for the staff screen. */
export function photoName(original: string): string {
  const base = original.replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim().slice(0, 60).trim();
  return `${base || 'photo'}.jpg`;
}

export function isJpegOrPng(b: Uint8Array): boolean {
  const starts = (sig: number[]) => b.length >= sig.length && sig.every((v, i) => b[i] === v);
  return starts([0xff, 0xd8, 0xff]) || starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
}

export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  const refuse = (why: string): PreparedPhoto => ({ ok: false, message: `“${file.name.slice(0, 60)}” ${why}` });
  if (file.size > MAX_PICK_BYTES) return refuse('is larger than 60 MB. Choose a smaller photo.');
  const url = URL.createObjectURL(file);
  try {
    if (!isJpegOrPng(new Uint8Array(await file.slice(0, 8).arrayBuffer()))) return refuse('is not a JPEG or PNG image.');
    const img = new Image();
    img.src = url;
    await img.decode();
    // naturalWidth, naturalHeight and drawImage already follow the photo's orientation tag.
    const { width, height } = fitWithin(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return refuse('could not be opened on this device.');
    ctx.fillStyle = '#fff'; // JPEG has no transparency
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', JPEG_QUALITY));
    canvas.width = 0; // frees the pixels at once on iOS
    if (!blob || blob.type !== 'image/jpeg') return refuse('could not be opened on this device.');
    return { ok: true, file: new File([blob], photoName(file.name), { type: 'image/jpeg' }) };
  } catch {
    return refuse('could not be opened. It may be damaged; choose another photo.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
