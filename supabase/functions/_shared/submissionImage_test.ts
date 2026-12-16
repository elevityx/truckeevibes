import { assertEquals } from '@std/assert';
import { magicMime, verifyImage } from './submissionImage.ts';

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