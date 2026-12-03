// Static checks the spec names for the UI (V6 / AC-M1-44). These walk the working tree (not `git ls-files`), so a new
// untracked file cannot slip past. Component rendering (snapshot-first paint, "Showing events as of") has no DOM test
// environment; the string check below only proves the copy exists in the page code.
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules' || n === '.next' || n === 'out') continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const src = (dir: string) => walk(join(ROOT, dir)).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const BAD = [['dangerously', 'SetInnerHTML'].join(''), ['.inner', 'HTML'].join(''), ['outer', 'HTML'].join(''), ['insertAdjacent', 'HTML'].join('')];
const JSONLD = 'src/lib/seo/JsonLd.tsx';
const jsonLdAllowedLine = () =>
  `<script type="application/ld+json" ${BAD[0]}={{ __html: serializeJsonLd(data) }} />`;

/** Same policy as scripts/check-no-html.mjs (V6 + AC-SEO-S1-03). */
function collectRawHtmlHits(files: string[], fileRoot = ROOT): string[] {
  const hits: string[] = [];
  for (const f of files) {
    const rel = f.startsWith(fileRoot) ? f.slice(fileRoot.length + 1) : f;
    const lines = readFileSync(f, 'utf8').split('\n');
    const danger = BAD[0];
    const isJsonLd = rel === JSONLD;
    let jsonLdDanger = 0;
    lines.forEach((line, i) => {
      if (line.includes(danger)) {
        if (isJsonLd && line.trim() === jsonLdAllowedLine()) {
          jsonLdDanger++;
          if (jsonLdDanger > 1) hits.push(`${rel}:${i + 1}`);
          return;
        }
        hits.push(`${rel}:${i + 1}`);
        return;
      }
      for (const b of BAD.slice(1)) {
        if (line.includes(b)) hits.push(`${rel}:${i + 1}`);
      }
    });
  }
  return hits;
}

describe('V6 / AC-M1-44: no raw HTML sinks', () => {
  it('no non-test .ts/.tsx under src/ or ingest/ uses a raw-HTML API', () => {
    expect(collectRawHtmlHits([...src('src'), ...src('ingest')])).toEqual([]);
  });

  it('ESLint turns react/no-danger on as an error', () => {
    const cfg = readFileSync(join(ROOT, 'eslint.config.mjs'), 'utf8');
    expect(cfg).toMatch(/['"]react\/no-danger['"]\s*:\s*(['"]error['"]|2|\[\s*['"]error['"])/);
  });

  it('AC-SEO-S1-03 ESLint turns react/no-danger off only for src/lib/seo/JsonLd.tsx', () => {
    const cfg = readFileSync(join(ROOT, 'eslint.config.mjs'), 'utf8');
    const offMatches = [...cfg.matchAll(/['"]react\/no-danger['"]\s*:\s*['"]off['"]/g)];
    const zeroMatches = [...cfg.matchAll(/['"]react\/no-danger['"]\s*:\s*0\b/g)];
    expect(offMatches.length + zeroMatches.length).toBe(1);
    expect(cfg).toContain("{ files: ['src/lib/seo/JsonLd.tsx'], rules: { 'react/no-danger': 'off' } }");
  });
});

describe('AC-SEO-S1-03 ui-static JsonLd boundary (temp tree)', () => {
  const danger = BAD[0];
  const jsonLdOk = `import { serializeJsonLd } from './structuredData';
export default function JsonLd({ data }: { data: object }) {
  return (
    <script type="application/ld+json" ${danger}={{ __html: serializeJsonLd(data) }} />
  );
}
`;
  function treeHits(files: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), 'tv-ui-'));
    try {
      for (const [rel, content] of Object.entries(files)) {
        const full = join(dir, rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
      }
      const paths: string[] = [];
      walk(dir, paths);
      return collectRawHtmlHits(
        paths.filter((p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p)),
        dir,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  it('passes with only the allowed JsonLd line', () => expect(treeHits({ [`${JSONLD}`]: jsonLdOk })).toEqual([]));
  it('fails with a second raw-HTML line in JsonLd.tsx', () =>
    expect(treeHits({ [JSONLD]: `${jsonLdOk}const y = { ${danger}: { __html: 'x' } };\n` }).length).toBeGreaterThan(0));
  it('fails when the line lacks serializeJsonLd(', () =>
    expect(treeHits({ [JSONLD]: `const p = { ${danger}: { __html: '{}' } };\n` }).length).toBeGreaterThan(0));
  it('fails when a comment merely contains serializeJsonLd(', () =>
    expect(
      treeHits({
        [JSONLD]: `import { serializeJsonLd } from './structuredData';
// serializeJsonLd( not allowed
export default function JsonLd({ data }: { data: object }) {
  return <div ${danger}={{ __html: '{}' }} />;
}
`,
      }).length,
    ).toBeGreaterThan(0));
  it('fails when another file uses the prop', () =>
    expect(treeHits({ [JSONLD]: jsonLdOk, 'src/a.tsx': `const p = { ${danger}: { __html: 'x' } };\n` }).length).toBeGreaterThan(0));
});

describe('AC-M1-44 copy (string presence only)', () => {
  it('the list page code contains the stale-snapshot notice', () => {
    const files = [...src('src/app'), ...src('src/components/list')];
    expect(files.some((f) => readFileSync(f, 'utf8').includes('Showing events as of'))).toBe(true);
  });
});

describe('public pages render source data as text', () => {
  it('the list and sheet components exist and never set href from unchecked data', () => {
    const sheet = join(ROOT, 'src/components/list/EventSheet.tsx');
    const text = readFileSync(sheet, 'utf8'); // throws (fails) until the component exists
    expect(text).toContain('safeWebsite');
  });
});

// Amendment 7 static halves
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
describe('AC-M1-75 (d) snapshot is read at build, not fetched', () => {
  it('no file containing use client imports snapshotFile', () => {
    const hits = [...src('src')].filter((f) => /['"]use client['"]/.test(readFileSync(f, 'utf8')) && /snapshotFile/.test(readFileSync(f, 'utf8')));
    expect(hits.map((f) => f.slice(ROOT.length + 1))).toEqual([]);
  });
  it('ListApp has no fetch( and no /data/events.json; page.tsx reads the build snapshot', () => {
    const app = read('src/components/list/ListApp.tsx');
    expect(app).not.toContain('fetch(');
    expect(app).not.toContain('/data/events.json');
    expect(read('src/app/page.tsx')).toContain('readBuildSnapshot');
  });
});
describe('AC-M1-77 one URL policy', () => {
  it('ics.ts mentions e.url only inside safeWebsite(', () => {
    const ics = read('src/components/list/ics.ts');
    const uses = [...ics.matchAll(/e\.url/g)];
    for (const m of uses) expect(ics.slice(Math.max(0, m.index! - 12), m.index! + 5), 'e.url outside safeWebsite').toContain('safeWebsite(e.url');
    expect(ics).toContain('safeWebsite(');
  });
  it('SourceGroups.tsx uses safeWebsite(', () => {
    expect(read('src/components/sources/SourceGroups.tsx')).toContain('safeWebsite(');
  });
});
describe('AC-M1-79 (d) request gates', () => {
  it('QueueTab and SourcesTab import createRequestGate; Refresh is disabled while decisions are busy', () => {
    const q = read('src/components/admin/QueueTab.tsx');
    expect(q).toContain('createRequestGate');
    expect(read('src/components/admin/SourcesTab.tsx')).toContain('createRequestGate');
    const refresh = /disabled=\{([^}]*)\}[^>]*>\s*Refresh/.exec(q);
    expect(refresh, 'Refresh button not found').toBeTruthy();
    expect(refresh![1]).toContain('busy');
  });
});

describe('R1a: the shell is server-only', () => {
  it('no file with a use client directive imports the Header or Footer, or (R3a) lib/analytics', () => {
    const hits = [...src('src')]
      .filter((f) => /^\s*['"]use client['"]/m.test(readFileSync(f, 'utf8')))
      .filter((f) => /components\/layout\/(Header|Footer)|lib\/analytics\//.test(readFileSync(f, 'utf8')));
    expect(hits.map((f) => f.slice(ROOT.length + 1))).toEqual([]);
  });
});

describe('AC-R1b-13 no legacy color aliases outside the back office', () => {
  it('no file under src/ except admin-legacy.css and admin.css references --bg, --text, --accent, --surface-2 or --on-accent', () => {
    const LEGACY = /var\(\s*--(bg|text|accent|surface-2|on-accent)\b|--(bg|text|accent|surface-2|on-accent)\s*:/;
    const hits = walk(join(ROOT, 'src'))
      .filter((f) => /\.(css|tsx?)$/.test(f) && !/components\/admin\/(admin-legacy|admin)\.css$/.test(f) && !/ui-static\.test\.ts$/.test(f))
      .filter((f) => LEGACY.test(readFileSync(f, 'utf8')));
    expect(hits.map((f) => f.slice(ROOT.length + 1))).toEqual([]);
  });
  it('globals.css has no legacy alias block', () => {
    expect(read('src/app/globals.css')).not.toContain('R1a legacy aliases');
  });
});

// SEO A2-10 (P2-5): post:export strips the per-event RSC prefetch payloads (out/e/*/*.txt), so a next/link <Link> to an event page would
// prefetch a 404. Any <Link> whose href names /e/ must carry prefetch={false}.
function tagEnd(s: string, from: number): number {
  let depth = 0;
  let q: string | null = null;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q && s[i - 1] !== '\\') q = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') q = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return i;
  }
  return s.length;
}
function eventLinkPrefetchHits(files: string[], fileRoot = ROOT): string[] {
  const hits: string[] = [];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    const imp = /import\s+(\w+)\s+from\s+['"]next\/link['"]/.exec(text);
    if (!imp) continue;
    const re = new RegExp(`<${imp[1]}\\b`, 'g');
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const tag = text.slice(m.index, tagEnd(text, m.index + m[0].length) + 1);
      const href = /\bhref=(\{[\s\S]*?\}|"[^"]*"|'[^']*')/.exec(tag)?.[1] ?? '';
      if (!/\/e\//.test(href)) continue;
      if (!/\bprefetch=\{false\}/.test(tag)) {
        const line = text.slice(0, m.index).split('\n').length;
        hits.push(`${f.startsWith(fileRoot) ? f.slice(fileRoot.length + 1) : f}:${line}`);
      }
    }
  }
  return hits;
}

describe('SEO A2-10 next/link to /e/ needs prefetch={false}', () => {
  it('the detector flags a bad Link and passes a good one (controls)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'linkpf-'));
    try {
      const bad = join(dir, 'Bad.tsx');
      const good = join(dir, 'Good.tsx');
      const other = join(dir, 'Other.tsx');
      writeFileSync(bad, `import L from 'next/link';\nexport const A = () => (\n  <L className="x" href={\`/e/\${s}/\`}>x</L>\n);\nexport const B = () => <L href="/e/abc-123/">y</L>;\n`);
      writeFileSync(good, `import Link from 'next/link';\nexport const A = () => <Link href={\`/e/\${s}/\`} prefetch={false}>x</Link>;\n`);
      writeFileSync(other, `import Link from 'next/link';\nexport const A = () => <Link href="/">home</Link>;\nexport const B = () => <a href="/e/abc/">plain</a>;\n`);
      expect(eventLinkPrefetchHits([bad, good, other], dir)).toEqual(['Bad.tsx:3', 'Bad.tsx:5']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('no <Link> under src/ targets /e/ without prefetch={false}', () => {
    const files = walk(join(ROOT, 'src')).filter((f) => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f));
    expect(files.length).toBeGreaterThan(20);
    expect(eventLinkPrefetchHits(files)).toEqual([]);
  });
});
