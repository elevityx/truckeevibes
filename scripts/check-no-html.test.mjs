// S0.2 / V6. Contract: `node scripts/check-no-html.mjs` in cwd fails (exit 1) when any tracked
// .ts/.tsx under src/ or ingest/ contains dangerouslySetInnerHTML or .innerHTML.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { makeRepo, runScript, REPO_ROOT } from './_testlib.mjs';

const CHECK = join(REPO_ROOT, 'scripts', 'check-no-html.mjs');
const run = (files) => runScript(CHECK, makeRepo(files));
const bad1 = 'dangerously' + 'SetInnerHTML';
const bad2 = '.inner' + 'HTML';

describe('check-no-html (V6)', () => {
  it('passes clean sources', () => expect(run({ 'src/a.tsx': 'export const A = () => null;\n' }).status).toBe(0));
  it('fails dangerouslySetInnerHTML in src/', () =>
    expect(run({ 'src/a.tsx': `const p = { ${bad1}: { __html: 'x' } };\n` }).status).toBe(1));
  it('fails .innerHTML in ingest/', () =>
    expect(run({ 'ingest/a.ts': `el${bad2} = 'x';\n` }).status).toBe(1));
  it('ignores files outside src/ and ingest/', () =>
    expect(run({ 'scripts/a.ts': `el${bad2} = 'x';\n` }).status).toBe(0));
  it('passes the real repository', () => expect(runScript(CHECK, REPO_ROOT).status).toBe(0));

  const jsonLdOk = `import { serializeJsonLd } from './structuredData';
export default function JsonLd({ data }: { data: object }) {
  return (
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }} />
  );
}
`;
  it('AC-SEO-S1-03 allows the single JsonLd dangerouslySetInnerHTML line with serializeJsonLd', () =>
    expect(run({ 'src/lib/seo/JsonLd.tsx': jsonLdOk }).status).toBe(0));
  it('AC-SEO-S1-03 fails a second raw-HTML line in JsonLd.tsx', () =>
    expect(
      run({
        'src/lib/seo/JsonLd.tsx': `${jsonLdOk}const y = { ${bad1}: { __html: 'x' } };\n`,
      }).status,
    ).toBe(1));
  it('AC-SEO-S1-03 fails JsonLd without serializeJsonLd on the line', () =>
    expect(run({ 'src/lib/seo/JsonLd.tsx': `const p = { ${bad1}: { __html: '{}' } };\n` }).status).toBe(1));
  it('AC-SEO-S1-03 fails when a comment merely contains serializeJsonLd(', () =>
    expect(
      run({
        'src/lib/seo/JsonLd.tsx': `import { serializeJsonLd } from './structuredData';
// serializeJsonLd( not allowed
export default function JsonLd() {
  return <div ${bad1}={{ __html: '{}' }} />;
}
`,
      }).status,
    ).toBe(1));
  it('AC-SEO-S1-03 fails raw HTML in any other file', () =>
    expect(run({ 'src/lib/seo/JsonLd.tsx': jsonLdOk, 'src/other.tsx': `const p = { ${bad1}: { __html: 'x' } };\n` }).status).toBe(
      1,
    ));
});
