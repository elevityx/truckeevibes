import { describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';
import { join } from 'node:path';

const danger = 'dangerously' + 'SetInnerHTML';
const snippet = `export default function X() {
  return <div ${danger}={{ __html: 'x' }} />;
}
`;

describe('AC-SEO-S1-04 eslint react/no-danger override', () => {
  it('errors in arbitrary components but not JsonLd.tsx', async () => {
    const cwd = process.cwd();
    const eslint = new ESLint({ cwd });
    const bad = await eslint.lintText(snippet, { filePath: join(cwd, 'src/components/Bad.tsx') });
    const ok = await eslint.lintText(
      `import { serializeJsonLd } from './structuredData';
export default function JsonLd({ data }: { data: object }) {
  return (
    <script type="application/ld+json" ${danger}={{ __html: serializeJsonLd(data) }} />
  );
}
`,
      { filePath: join(cwd, 'src/lib/seo/JsonLd.tsx') },
    );
    expect(bad[0]?.messages.some((m) => m.ruleId === 'react/no-danger')).toBe(true);
    expect(ok[0]?.messages.some((m) => m.ruleId === 'react/no-danger')).toBe(false);
  });
});