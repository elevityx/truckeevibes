import { describe, expect, it } from 'vitest';
import { breadcrumbJsonLd, organizationJsonLd, serializeJsonLd } from './structuredData';

// U+2028 LINE SEPARATOR and U+2029 PARAGRAPH SEPARATOR in the payload (AC-R2b-05 / AC-SEO-S1-02).
const LS = '\u2028';
const PS = '\u2029';

describe('AC-SEO-S1-02 serializeJsonLd', () => {
  it('escapes XSS-relevant characters and round-trips via JSON.parse', () => {
    const original = { name: `</script><script>alert(1)</script>&${LS}${PS}` };
    const s = serializeJsonLd(original);
    expect(s).not.toMatch(/[<>]/);
    expect(s).not.toContain('&');
    expect(s).not.toMatch(/[\u2028\u2029]/);
    expect(JSON.parse(s)).toEqual(original);
  });
});

describe('breadcrumbJsonLd', () => {
  it('throws breadcrumb: missing path when a non-final item has no path', () => {
    expect(() => breadcrumbJsonLd([{ name: 'Home' }, { name: 'End', path: '/end/' }])).toThrow(
      /breadcrumb: missing path/,
    );
  });

  it('allows the last item without a path', () => {
    const o = breadcrumbJsonLd([
      { name: 'Home', path: '/' },
      { name: 'Current' },
    ]) as { itemListElement: { item?: string }[] };
    expect(o.itemListElement).toHaveLength(2);
    expect(o.itemListElement[0].item).toBe('https://truckeevibes.com/');
    expect(o.itemListElement[1].item).toBeUndefined();
  });
});

describe('organizationJsonLd', () => {
  it('uses the square apple-touch-icon as logo', () => {
    expect((organizationJsonLd() as { logo: string }).logo).toBe('https://truckeevibes.com/apple-touch-icon.png');
  });
});