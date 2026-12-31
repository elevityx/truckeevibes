import { describe, expect, it } from 'vitest';
import { fitWithin, isJpegOrPng, photoName } from './photo';

// Decoding, turning and metadata removal need a real browser: e2e/submit.spec.ts.
describe('photo preparation', () => {
  it('fits a 48-megapixel photo within 1600 pixels and never enlarges', () => {
    expect(fitWithin(8064, 6048)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(6048, 8064)).toEqual({ width: 1200, height: 1600 });
    expect(fitWithin(640, 480)).toEqual({ width: 640, height: 480 });
    expect(fitWithin(20000, 5)).toEqual({ width: 1600, height: 1 });
  });
  it('gives the file a short plain name', () => {
    expect(photoName('IMG_0042.HEIC.jpeg')).toBe('IMG_0042 HEIC.jpg');
    expect(photoName(`${'x'.repeat(300)}.png`)).toHaveLength(64);
    expect(photoName('.png')).toBe('photo.jpg');
  });
  it('reads the file type from its bytes', () => {
    expect(isJpegOrPng(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(isJpegOrPng(new TextEncoder().encode('<svg xmlns'))).toBe(false);
  });
});
