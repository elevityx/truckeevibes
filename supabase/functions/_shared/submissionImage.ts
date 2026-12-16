import jpeg from 'npm:jpeg-js@0.4.4';
import { PNG } from 'npm:pngjs@7.0.0';
import { Buffer } from 'node:buffer';

export const MAX_BYTES = 5_242_880;
export const MAX_DIM = 8192;
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export type VerifiedMime = 'image/jpeg' | 'image/png';

export function magicMime(buf: Uint8Array): VerifiedMime | null {
  if (buf.length >= 3 && JPEG_MAGIC.every((b, i) => buf[i] === b)) return 'image/jpeg';
  if (buf.length >= 8 && PNG_MAGIC.every((b, i) => buf[i] === b)) return 'image/png';
  return null;
}

export interface VerifiedImage {
  mime: VerifiedMime;
  width: number;
  height: number;
  sha256: string;
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

// Inspect declared dimensions before allocating a decoded pixel buffer.
function dimensions(buf: Uint8Array, mime: VerifiedMime): [number, number] | null {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (mime === 'image/png') {
    if (buf.length < 24 || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return null;
    return [view.getUint32(16), view.getUint32(20)];
  }
  let offset = 2;
  while (offset < buf.length && buf[offset++] === 0xff) {
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset + 3 > buf.length) return null;
    const marker = buf[offset++];
    if (marker === 0xda || marker === 0xd9) return null;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > buf.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8) return null;
      return [view.getUint16(offset + 5), view.getUint16(offset + 3)];
    }
    offset += length;
  }
  return null;
}

function decodePixels(buf: Uint8Array, mime: VerifiedMime) {
  const dims = dimensions(buf, mime);
  if (!dims || dims.some(n => n < 1 || n > MAX_DIM) || dims[0] * dims[1] > 16000000) throw new Error('image_bounds');
  return mime === 'image/png' ? PNG.sync.read(Buffer.from(buf), { checkCRC: true })
    : jpeg.decode(buf, { useTArray: true, maxResolutionInMP: 16, maxMemoryUsageInMB: 128 });
}

export async function verifyImage(buf: Uint8Array): Promise<VerifiedImage | 'too_large' | 'bad_magic' | 'bad_image'> {
  if (buf.byteLength > MAX_BYTES) return 'too_large';
  const mime = magicMime(buf);
  if (!mime) return 'bad_magic';
  try {
    const { width, height } = decodePixels(buf, mime);
    const sha256 = hex(await crypto.subtle.digest('SHA-256', new Uint8Array(buf)));
    return { mime, width, height, sha256 };
  } catch {
    return 'bad_image';
  }
}

/** Encode pixels into a new file without copying organizer metadata. */
export function stripMetadata(buf: Uint8Array, mime: VerifiedMime): Uint8Array {
  const { width, height, data } = decodePixels(buf, mime);
  return mime === 'image/png' ? PNG.sync.write({ width, height, data }) : jpeg.encode({ width, height, data }, 85).data;
}

export function publicExt(mime: VerifiedMime): 'jpg' | 'png' {
  return mime === 'image/jpeg' ? 'jpg' : 'png';
}
