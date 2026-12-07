// AC-M0-19 and AC-M0-20 (Amendment 4, A4-4/A4-5). Contract for scripts/check-public-copy.mjs:
// scans tracked .ts/.tsx/.md/.mdx under src/app/** for cost/price words; prints "file:line rule-id"; exit 1 on a hit.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, runScript, REPO_ROOT } from './_testlib.mjs';

const CHECK = join(REPO_ROOT, 'scripts', 'check-public-copy.mjs');
const run = (files) => runScript(CHECK, makeRepo(files));

describe('check-public-copy (AC-M0-19)', () => {
  const lines = ['<p>costs almost nothing</p>', '<p>just $5</p>', '<p>10/mo</p>', '<h2>Pricing</h2>'];
  it('flags each banned phrase under src/app/** with one hit per line', () => {
    const { status, out } = run({ 'src/app/x/page.tsx': lines.join('\n') + '\n' });
    expect(status).toBe(1);
    for (let n = 1; n <= lines.length; n++) expect(out).toMatch(new RegExp(`src/app/x/page\\.tsx:${n} [a-z_-]+`));
  });
  for (const [name, text] of [['per month', 'about 3 per month'], ['budget', 'Our budget is small'], ['price', 'the price list'], ['Costing', 'costing us']]) {
    it(`flags "${name}"`, () => expect(run({ 'src/app/x/page.mdx': `${text}\n` }).status).toBe(1));
  }
  it('does not flag price_kind, template literals, or the same words under src/components/', () => {
    const { status } = run({
      'src/app/x/page.tsx': 'const price_kind = 1;\nconst s = `${a}`;\n',
      'src/components/Price.tsx': 'costs $5 10/mo Pricing budget\n',
    });
    expect(status).toBe(0);
  });
  it('ignores file types other than ts/tsx/md/mdx', () =>
    expect(run({ 'src/app/x/data.json': '{"a":"costs"}\n' }).status).toBe(0));
  it('real repo exits 0', () => {
    expect(existsSync(CHECK)).toBe(true);
    expect(runScript(CHECK, REPO_ROOT).status).toBe(0);
  });
  it('is chained into check:repo after check-no-html', () => {
    const c = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts['check:repo'];
    expect(c).toContain('check-public-copy.mjs');
    expect(c.indexOf('check-public-copy')).toBeGreaterThan(c.indexOf('check-no-html'));
  });
});

describe('AC-X-05 email addresses in supabase/src/scripts/e2e', () => {
  it('flags a stray address under supabase/functions', () => {
    const stray = ['leak', 'evil.biz'].join('@');
    const { status } = runScript(CHECK, makeRepo({ 'supabase/functions/x.ts': `const e = '${stray}';\n` }));
    expect(status).toBe(1);
  });
  it('allows hello@truckeevibes.com and @example.test', () => {
    const { status } = runScript(CHECK, makeRepo({
      'supabase/functions/x.ts': "const a = 'hello@truckeevibes.com';\nconst b = 'z@example.test';\n",
    }));
    expect(status).toBe(0);
  });
});

describe('AC-T1-02 workers/** email roots (Takedown T1, step 1.10)', () => {
  const stray = ['leak', 'evil.biz'].join('@');
  const example = JSON.stringify({ _note: 'real config lives with the maintainer', vars: { FORWARD_TO: 'owner@example.test' } });
  it('flags a personal address in workers/takedown-intake/wrangler.example.json with file:line', () => {
    const json = JSON.stringify({ vars: { FORWARD_TO: stray } }, null, 2) + '\n';
    const { status, out } = run({ 'workers/takedown-intake/wrangler.example.json': json });
    expect(status).toBe(1);
    expect(out).toContain(`workers/takedown-intake/wrangler.example.json:3 email:${stray}`);
  });
  it('flags the same address in workers/x.ts', () => {
    const { status, out } = run({ 'workers/x.ts': `const a = '${stray}';\n` });
    expect(status).toBe(1);
    expect(out).toContain(`workers/x.ts:1 email:${stray}`);
  });
  it('passes owner@example.test in the worker JSON', () =>
    expect(run({ 'workers/takedown-intake/wrangler.example.json': example + '\n' }).status).toBe(0));
  it('scans .jsonc and .toml under workers/ too', () => {
    expect(run({ 'workers/a/wrangler.jsonc': `{"x": "${stray}"}\n` }).status).toBe(1);
    expect(run({ 'workers/a/wrangler.toml': `forward = "${stray}"\n` }).status).toBe(1);
  });
  it('still ignores .json outside workers/ (src/app/x/data.json and an address in src/x.json)', () => {
    expect(run({ 'src/app/x/data.json': '{"a":"costs"}\n' }).status).toBe(0);
    expect(run({ 'src/x.json': `{"a":"${stray}"}\n` }).status).toBe(0);
    expect(run({ 'supabase/x.json': `{"a":"${stray}"}\n` }).status).toBe(0);
  });
});

describe('bot page wording (AC-M0-19)', () => {
  const page = readFileSync(join(REPO_ROOT, 'src', 'app', 'bot', 'page.tsx'), 'utf8');
  it('has the exact conditional-requests sentence', () =>
    expect(page).toContain(
      'On sources our crawler reads, conditional requests avoid downloading an unchanged page again.',
    ));
  it('no longer says "costs"', () => expect(page).not.toMatch(/costs/i));
  const built = join(REPO_ROOT, 'out', 'bot', 'index.html');
  it.skipIf(!existsSync(built))('built out/bot/index.html carries the new sentence [build-time]', () => {
    const html = readFileSync(built, 'utf8');
    expect(html).toContain(
      'On sources our crawler reads, conditional requests avoid downloading an unchanged page again.',
    );
    expect(html).not.toContain('costs');
  });
});

describe('diff hygiene (AC-M0-20)', () => {
  it('CODE_OF_CONDUCT.md ends with exactly one newline', () => {
    const t = readFileSync(join(REPO_ROOT, 'CODE_OF_CONDUCT.md'), 'utf8');
    expect(t.endsWith('\n')).toBe(true);
    expect(t.endsWith('\n\n')).toBe(false);
  });
});

describe('AC-T3-09 takedown ack sender address (Takedown T3, step 3.7)', () => {
  // Addresses are built from parts so this file itself passes the real-repo scan.
  const ack = ['takedown', 'mail.truckeevibes.com'].join('@');
  const reply = ['takedown', 'truckeevibes.com'].join('@');
  it('allows the ack sender address under supabase/functions', () => {
    const { status } = run({ 'supabase/functions/weekly-email/index.ts': `const ACK_FROM = 'TruckeeVibes <${ack}>';\n` });
    expect(status).toBe(0);
  });
  it('allows it in any letter case, and still allows the Reply-To address', () => {
    const { status } = run({ 'supabase/functions/x.ts': `const a = '${ack.toUpperCase()}';\nconst b = '${reply}';\n` });
    expect(status).toBe(0);
  });
  it('does not widen to other addresses on that host or lookalike hosts', () => {
    for (const bad of [['owner', 'mail.truckeevibes.com'].join('@'), [ack, 'evil.biz'].join('.'), ['takedown', 'xmail.truckeevibes.com'].join('@')]) {
      const { status, out } = run({ 'supabase/functions/x.ts': `const a = '${bad}';\n` });
      expect(status, bad).toBe(1);
      expect(out).toContain(`supabase/functions/x.ts:1 email:${bad}`);
    }
  });
});
