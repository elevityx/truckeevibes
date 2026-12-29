import { assertEquals } from '@std/assert';
import jpeg from 'npm:jpeg-js@0.4.4';
import { jpegOrientation, magicMime, stripMetadata, verifyImage } from './submissionImage.ts';

// 1×1 PNG
const PNG_1X1 = Uint8Array.from(atob(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
), (c) => c.charCodeAt(0));

Deno.test('magicMime accepts PNG and rejects garbage', () => {
  assertEquals(magicMime(PNG_1X1), 'image/png');
  assertEquals(magicMime(new Uint8Array([1, 2, 3])), null);
});

Deno.test('verifyImage accepts minimal PNG', async () => {
  const v = await verifyImage(PNG_1X1);
  if (v === 'too_large' || v === 'bad_magic' || v === 'bad_image') throw new Error(v);
  assertEquals(v.mime, 'image/png');
  assertEquals(v.width, 1);
  assertEquals(v.height, 1);
});

/** A synthetic 32x16 JPEG, red left half and blue right half, with an EXIF block: orientation plus a GPS pointer tag. */
function taggedJpeg(orientation: number): Uint8Array {
  const data = new Uint8Array(32 * 16 * 4);
  for (let i = 0; i < 32 * 16; i++) data.set(i % 32 < 16 ? [255, 0, 0, 255] : [0, 0, 255, 255], i * 4);
  const plain = jpeg.encode({ width: 32, height: 16, data }, 95).data;
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 2, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0];
  const app1 = [0xff, 0xe1, 0, 8 + tiff.length, 0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  return new Uint8Array([0xff, 0xd8, ...app1, ...plain.slice(2)]);
}

Deno.test('a published copy is upright and carries no metadata, for every EXIF orientation', () => {
  // Where the red half ends up once the photo is shown the right way round.
  const red: Record<number, string> = { 1: 'left', 2: 'right', 3: 'right', 4: 'left', 5: 'top', 6: 'top', 7: 'bottom', 8: 'bottom' };
  for (let o = 1; o <= 8; o++) {
    const src = taggedJpeg(o);
    assertEquals(jpegOrientation(src), o);
    const out = stripMetadata(src, 'image/jpeg');
    assertEquals(new TextDecoder('latin1').decode(out).includes('Exif'), false);
    const { width, height, data } = jpeg.decode(out, { useTArray: true });
    assertEquals([width, height], o > 4 ? [16, 32] : [32, 16]);
    const isRed = (x: number, y: number) => data[(y * width + x) * 4]! > 128;
    const side = width > height ? (isRed(3, 8) ? 'left' : 'right') : (isRed(8, 3) ? 'top' : 'bottom');
    assertEquals(side, red[o], `orientation ${o}`);
  }
});

Deno.test('malformed metadata never throws', () => {
  assertEquals(jpegOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff])), 1);
  assertEquals(jpegOrientation(taggedJpeg(6).slice(0, 24)), 1);
});
