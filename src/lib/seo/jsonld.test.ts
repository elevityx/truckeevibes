import { describe, expect, it } from 'vitest';
import { serializeJsonLd } from './jsonld';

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