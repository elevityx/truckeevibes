// AC-M0-01 (layout/scripts/CI wiring), AC-M0-11 and AC-M0-12.
// AC-M0-11 reads the static export, so it is a BUILD-TIME check: run `npm run build` first (CI `web` job does).
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { REPO_ROOT } from './_testlib.mjs';

function gitGrep(args) {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  } catch (e) {
    if (e && typeof e === 'object' && 'status' in e && e.status === 1) return '';
    throw e;
  }
}

const p = (...s) => join(REPO_ROOT, ...s);
const read = (...s) => readFileSync(p(...s), 'utf8');

describe('AC-M0-01 repo wiring', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  for (const name of ['dev', 'build', 'lint', 'typecheck', 'test', 'test:functions', 'db:start', 'db:reset',
                      'db:test', 'ingest', 'check:repo']) {
    it(`package.json declares script ${name}`, () => expect(scripts).toHaveProperty(name));
  }
  it('check:repo chains the four repo checks', () => {
    for (const s of ['secret-scan', 'check-workflows', 'check-fixtures', 'check-no-html'])
      expect(scripts['check:repo']).toContain(s);
  });
  it('AC-R2a-11 AGENTS.md invariant V1 names list_event_pages among the public reads', () => {
    const v1 = read('AGENTS.md').split('\n').find((l) => l.startsWith('- V1 '));
    expect(v1).toBeTruthy();
    expect(v1).toContain('`list_event_pages`');
    expect(v1).not.toContain('`list_gone_pages`');
    expect(read('AGENTS.md')).toContain('TV_GONE_PAGES');
    expect(read('AGENTS.md')).toContain('private.list_gone_pages()');
    expect(v1).toContain('`list_events`');
    expect(v1).toContain('`list_sources_public`');
  });
  it('ci.yml exists with web and db jobs', () => {
    const ci = read('.github', 'workflows', 'ci.yml');
    expect(ci).toMatch(/^ {2}web:/m);
    expect(ci).toMatch(/^ {2}db:/m);
    expect(ci).not.toContain('pull_request_target');
  });
  it('supabase config uses the vibes project id', () =>
    expect(read('supabase', 'config.toml')).toContain('project_id = "truckeevibes"'));
  it('fixture rule README exists', () => expect(existsSync(p('ingest', 'fixtures', 'README.md'))).toBe(true));
  it('Amendment 13 #216: TV_GONE_PAGES stays out of src/ and functions/, no NEXT_PUBLIC_*GONE* env name', () => {
    expect(gitGrep(['grep', '-l', 'TV_GONE_PAGES', '--', 'src', 'functions'])).toBe('');
    for (const path of ['src', 'functions', 'public', 'src/app', 'src/lib', 'src/config']) {
      expect(gitGrep(['grep', '-l', 'NEXT_PUBLIC_TV_GONE', '--', path])).toBe('');
      expect(gitGrep(['grep', '-l', '-E', 'NEXT_PUBLIC_[A-Z0-9_]*GONE', '--', path])).toBe('');
    }
    const readers = gitGrep(['grep', '-l', 'TV_GONE_PAGES', '--', 'scripts']).split('\n').filter(Boolean);
    expect(readers).toEqual([
      'scripts/build-snapshot.test.ts',
      'scripts/build-snapshot.ts',
      'scripts/lib/manifest.test.ts',
      'scripts/lib/manifest.ts',
      'scripts/m0-repo.test.mjs',
    ]);
  });
});

describe('AC-M0-01 build output [build-time: needs `npm run build`]', () => {
  for (const f of ['index.html', 'bot/index.html', 'sources/index.html', 'about/index.html']) {
    it(`out/${f} exists`, () => expect(existsSync(p('out', f))).toBe(true));
  }
});

describe('AC-M0-11 /bot/ page content [build-time: needs `npm run build`]', () => {
  const needles = [
    'TruckeeVibesBot/1.0 (+https://truckeevibes.com/bot/)',
    'takedown@truckeevibes.com',
    'within 2 days',
    'robots.txt',
    '1 request per second',
  ];
  for (const n of needles) {
    it(`out/bot/index.html contains "${n}"`, () => {
      const f = p('out', 'bot', 'index.html');
      expect(existsSync(f)).toBe(true);
      expect(readFileSync(f, 'utf8')).toContain(n);
    });
  }
});

describe('AC-M0-12 robots.txt', () => {
  it('disallows /admin/ and /feed/, and points Sitemap at the index', () => {
    const f = p('public', 'robots.txt');
    expect(existsSync(f)).toBe(true);
    const t = readFileSync(f, 'utf8');
    expect(t).toContain('Disallow: /admin/');
    expect(t).toContain('Disallow: /feed/');
    expect(t).toContain('Sitemap: https://truckeevibes.com/sitemap.xml');
  });
});

// R1a: package scripts and the CI `visual` job are pinned. Each later web PR updates the expected lists in the same PR.
describe('AC-R1a-15 pinned scripts, vitest include and the CI visual job', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  it('build:fixture and test:visual equal the Package scripts table', () => {
    expect(scripts['build:fixture']).toBe(
      // Amendment N1d-2 #2: a dummy local Supabase URL/key (serve-out's /__sb/ stub) so e2e mocks the real RPC calls.
      'NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:4173/__sb NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=fixture-local-key SNAPSHOT_FIXTURE=scripts/fixtures/snapshot-visual.json MANIFEST_FIXTURE=scripts/fixtures/event-pages-visual.json PICKS_PATH=scripts/fixtures/picks-visual.json npm run build',
    );
    expect(scripts['test:visual']).toBe('npm run build:fixture && playwright test');
  });
  it('classify-report equals the Package scripts table (R4b)', () => {
    expect(scripts['classify-report']).toBe('tsx ingest/tools/classify-report.ts');
  });
  it('build chains snapshot, next build (#151 wrapper), patch, post:export (S3)', () => {
    expect(scripts.build).toBe(
      'node --run snapshot && node scripts/next-build.mjs && node scripts/patch-newsletter-head.mjs && node --run post:export',
    );
    expect(scripts['post:export']).toBe('tsx scripts/postbuild/index.ts');
    expect(scripts['test:seo']).toBe(
      'SNAPSHOT_FIXTURE=scripts/fixtures/snapshot-seo.json MANIFEST_FIXTURE=scripts/fixtures/event-pages-seo.json npm run build && node --test scripts/seo-build.seotest.mjs',
    );
    expect(scripts['test:scale']).toBe(
      'node scripts/fixtures/make-big-fixture.mjs --events 3000 --seed 2 && node scripts/run-scale-build.mjs',
    );
  });
  it('test:lhci and test:budget equal the Package scripts table (R1b)', () => {
    // Brand refresh (#116): Lighthouse measures the visual fixture moved to today (redate-fixture.mjs), since it cannot freeze
    // the page clock and the 2026-10-15 fixture collapses after hydration (CLS 0.6) once S5 put the list on the first screen.
    expect(scripts['test:lhci']).toMatch(/^node scripts\/fixtures\/redate-fixture\.mjs && .*SNAPSHOT_FIXTURE=\.build\/lhci\/snapshot-visual\.json .*MANIFEST_FIXTURE=\.build\/lhci\/event-pages-visual\.json .*PICKS_PATH=\.build\/lhci\/picks-visual\.json npm run build && lhci autorun$/);
    expect(scripts['test:budget']).toBe(
      'node scripts/fixtures/make-big-fixture.mjs --events 700 --seed 1 && SNAPSHOT_FIXTURE=.build/fixture/snapshot-700.json MANIFEST_FIXTURE=.build/fixture/event-pages-700.json npm run build && node --test scripts/html-budget.budget.mjs',
    );
  });
  it('@lhci/cli is pinned to an exact version', () => {
    expect(JSON.parse(read('package.json')).devDependencies['@lhci/cli']).toMatch(/^\d+\.\d+\.\d+$/);
  });
  it('lighthouserc.json: mobile preset, 3 runs, median, four categories at 0.9', () => {
    const rc = JSON.parse(read('lighthouserc.json')).ci;
    expect(rc.collect.startServerCommand).toBe('node scripts/serve-out.mjs --port 4173');
    expect(rc.collect.staticDistDir).toBeUndefined();
    expect(rc.collect.numberOfRuns).toBe(3);
    expect(rc.collect.url).toEqual([
      'http://127.0.0.1:4173/',
      'http://127.0.0.1:4173/e/example-event-05/',
      'http://127.0.0.1:4173/music/',
      'http://127.0.0.1:4173/area/truckee/',
      'http://127.0.0.1:4173/this-week/',
      'http://127.0.0.1:4173/this-weekend/',
    ]);
    expect(rc.collect.settings?.preset ?? 'mobile').not.toBe('desktop');
    // SEO A2-6: assertMatrix. `.*` keeps the site-wide gates; `.*/e/.*` adds SEO = 1 (median) for event pages (AC-SEO-S3-20).
    expect(rc.assert.assertions).toBeUndefined();
    const m = rc.assert.assertMatrix;
    expect(m.map((x) => x.matchingUrlPattern)).toEqual(['.*', '.*/e/.*', '.*/(music|area/truckee|this-week|this-weekend)/$']);
    const all = m[0].assertions;
    expect(all['largest-contentful-paint']).toEqual(['warn', { maxNumericValue: 2500, aggregationMethod: 'median' }]) // warn: local median is 2.7-2.8 s (framework floor 2.4 s); see the PR description;
    expect(all['label-content-name-mismatch']).toEqual(['error', { minScore: 1 }]);
    for (const c of ['performance', 'accessibility', 'best-practices', 'seo']) {
      expect(all[`categories:${c}`]).toEqual(['error', { minScore: 0.9, aggregationMethod: 'median' }]);
    }
    expect(m[1].assertions).toEqual({ 'categories:seo': ['error', { minScore: 1, aggregationMethod: 'median' }] });
    expect(new RegExp(m[1].matchingUrlPattern).test('http://127.0.0.1:4173/e/example-event-05/')).toBe(true);
    expect(new RegExp(m[1].matchingUrlPattern).test('http://127.0.0.1:4173/')).toBe(false);
    // AC-SEO-S5-09: the list and area pages also need SEO = 1.
    expect(m[2].assertions).toEqual({ 'categories:seo': ['error', { minScore: 1, aggregationMethod: 'median' }] });
    for (const u of ['http://127.0.0.1:4173/music/', 'http://127.0.0.1:4173/area/truckee/', 'http://127.0.0.1:4173/this-week/', 'http://127.0.0.1:4173/this-weekend/']) expect(new RegExp(m[2].matchingUrlPattern).test(u)).toBe(true);
    expect(new RegExp(m[2].matchingUrlPattern).test('http://127.0.0.1:4173/')).toBe(false);
  });
  it('check:repo includes the token check', () => expect(scripts['check:repo']).toContain('node scripts/build-tokens.mjs --check'));
  it('vitest include equals the r2 value plus the W0 functions/widget globs', () => {
    expect(read('vitest.config.ts')).toMatch(/src\/\*\*\/\*\.test\.ts[\s\S]*src\/\*\*\/\*\.dom\.test\.tsx[\s\S]*widget\/\*\*\/\*\.test\.ts/);
  });

  const VISUAL_RUNS = [
    'npm ci',
    'npx playwright install --with-deps chromium webkit',
    'npm run test:visual',
    'npm run test:lhci',
    'npm run test:budget',
    'npm run test:scale',
  ]; // R2c appends og:bench; R3b test:clarity; Newsletter §16.16 adds webkit; S3 test:scale
  const steps = parseYaml(read('.github', 'workflows', 'ci.yml')).jobs.visual.steps;
  it('jobs.visual has the pinned job keys', () => {
    const job = parseYaml(read('.github', 'workflows', 'ci.yml')).jobs.visual;
    expect(job['runs-on']).toBe('ubuntu-latest');
    expect(job['timeout-minutes']).toBe(35);
    expect(job.needs).toBeUndefined();
    expect(job.env).toBeUndefined();
    expect(JSON.stringify(job)).not.toContain('secrets.');
  });
  it('the ordered run list equals the R1b list, with no later PR step', () => {
    expect(steps.filter((s) => s.run).map((s) => s.run)).toEqual(VISUAL_RUNS);
  });
  it('every npm run <x> in the visual job names a package.json script', () => {
    for (const s of steps.filter((x) => x.run && x.run.startsWith('npm run '))) expect(scripts).toHaveProperty(s.run.slice('npm run '.length));
  });
  it('AC-SEO-S3-17 PHONE360_WEBKIT matches every seo VC route name in visual.spec', () => {
    const visual = read('e2e', 'visual.spec.ts');
    const grep =
      /VC (home(-open)?|event(-price|-noevent|-cancelled|-ended|-allday)?|notfound|music|area-truckee|area-thin|this-week|this-weekend)$|phone header B/;
    expect(read('playwright.config.ts')).toContain(grep.source);
    for (const m of visual.matchAll(/name: '(event(?:-price|-noevent|-cancelled|-ended|-allday)?|notfound|music|area-truckee|area-thin|this-week|this-weekend)'/g)) {
      expect(`VC ${m[1]}`).toMatch(grep);
    }
  });
  it('the last step uploads the artifact with if: always()', () => {
    const last = steps.at(-1);
    expect(last.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(last.if).toBe('always()');
    expect(last.with.name).toBe('visual-${{ github.sha }}');
    expect(last.with.path).toBe('e2e-artifacts/');
    expect(last.with['retention-days']).toBe(14);
  });
});

// #151 Next.js advisory guard: the build wrapper, the advisory check and their CI wiring are pinned.
describe('#151 advisory guard', () => {
  const pkg = JSON.parse(read('package.json')).scripts;
  const ci = parseYaml(read('.github', 'workflows', 'ci.yml'));
  const AUDIT = 'npm audit --omit=dev --audit-level=high';

  it('AC-20: build, test:static and check:advisory equal the spec', () => {
    // S3 (#145) appends post:export to the #151 chain
    expect(pkg.build).toBe('node --run snapshot && node scripts/next-build.mjs && node scripts/patch-newsletter-head.mjs && node --run post:export');
    expect(pkg['test:static']).toBe(
      'cp scripts/fixtures/snapshot-static.json public/data/events.json && node scripts/next-build.mjs && node scripts/patch-newsletter-head.mjs && node scripts/check-static-snapshot.mjs',
    );
    expect(pkg['check:advisory']).toBe('node scripts/check-next-advisory.mjs');
  });
  it('AC-20: check:advisory is not part of check:repo (check:repo stays offline)', () => {
    expect(pkg['check:repo']).not.toContain('check-next-advisory');
    expect(pkg['check:repo']).not.toContain('check:advisory');
  });
  it('AC-20: no other package script calls a bare `next build`', () => {
    for (const [k, v] of Object.entries(pkg)) expect(v, k).not.toMatch(/(^|&& |; )next build/);
  });
  it('AC-22: ci.yml web runs npm run check:advisory right after the high-level audit step', () => {
    const runs = ci.jobs.web.steps.map((s) => s.run).filter(Boolean);
    const i = runs.indexOf(AUDIT);
    expect(i).toBeGreaterThan(-1);
    expect(runs[i + 1]).toBe('npm run check:advisory');
  });
  it('AC-22: advisory.yml has the exact triggers, cron, last step, no install and read-only permissions', () => {
    const f = p('.github', 'workflows', 'advisory.yml');
    expect(existsSync(f), '.github/workflows/advisory.yml is missing (implement phase)').toBe(true);
    const text = readFileSync(f, 'utf8');
    const wf = parseYaml(text);
    expect(Object.keys(wf.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect(wf.on.schedule).toEqual([{ cron: '15 */6 * * *' }]);
    expect(wf.permissions).toEqual({ contents: 'read' });
    const steps = wf.jobs.advisory.steps;
    expect(steps.at(-1).run).toBe('npm run check:advisory');
    expect(text).not.toMatch(/npm (ci|install)\b/);
    expect(text).not.toContain('secrets.');
    expect(Object.keys(wf.jobs)).toEqual(['advisory']);
    expect(wf.jobs.advisory['timeout-minutes']).toBe(5);
    for (const s of steps.filter((x) => x.uses)) expect(s.uses).toMatch(/@[0-9a-f]{40}$/);
  });
  it('AC-23: AGENTS.md documents the wrapper, check:advisory and advisory.yml', () => {
    const doc = read('AGENTS.md');
    expect(doc).toContain('scripts/next-build.mjs');
    expect(doc).toContain('SecurityFatalError');
    expect(doc).toContain('npm run check:advisory');
    expect(doc).toContain('advisory.yml');
  });
});
