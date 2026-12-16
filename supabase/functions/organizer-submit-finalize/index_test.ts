import { assertEquals } from '@std/assert';

const PNG = Uint8Array.from(atob(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
), (c) => c.charCodeAt(0));

Deno.test('verifySlots rejects bad magic', async () => {
  const { verifySlots } = await import('./index.ts');
  const r = await verifySlots([{ slot: 1, path: 'x' }], async () => new Uint8Array([0, 1, 2]));
  assertEquals(r, 'bad_upload');
});

Deno.test('verifySlots accepts valid PNG bytes', async () => {
  const { verifySlots } = await import('./index.ts');
  const r = await verifySlots([{ slot: 1, path: 'x' }], async () => PNG);
  assertEquals(r !== 'bad_upload', true);
  if (r === 'bad_upload') return;
  assertEquals(r[0]?.mime, 'image/png');
});