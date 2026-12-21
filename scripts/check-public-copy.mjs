// Bans cost/price wording in public copy under src/app/** (spec A4-4).
// AC-X-05: stray email addresses under supabase/, src/, scripts/, e2e/, workers/ (allowlist; workers/ also scans .json/.jsonc/.toml).
// Usage: node scripts/check-public-copy.mjs   (run from the repo root). Prints "file:line rule-id"; exit 1 on a hit.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';

const APP_EXT = new Set(['.ts', '.tsx', '.md', '.mdx']);
const SCAN_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.md', '.mdx', '.sql']);
const WORKER_EXT = new Set([...SCAN_EXT, '.json', '.jsonc', '.toml']);
const PRICE_RULES = [
  { id: 'dollar-amount', re: /\$\s?\d/i },
  { id: 'cost', re: /\bcost(s|ing|ly)?\b/i },
  { id: 'price', re: /\bpric(e|es|ed|ing)\b/i },
  { id: 'per-mo', re: /\/mo\b/i },
  { id: 'per-month', re: /\bper month\b/i },
  { id: 'budget', re: /\bbudget(s)?\b/i },
];
const EMAIL_RE = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,63}\b/g;
const EMAIL_SKIP_TLD = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'tsx', 'ts', 'md']);
const EMAIL_ALLOW = [
  /^[^@]+@example\.test$/i,
  /^[^@]+@[^@]+\.(test|example|invalid)$/i,
  /^[^@]+@example\.(com|org|net)$/i,
  /^hello@truckeevibes\.com$/i,
  /^picks@mail\.truckeevibes\.com$/i,
  /^dmarc@truckeevibes\.com$/i,
  /^notify@mail\.truckeevibes\.com$/i,
  /^events@truckeevibes\.com$/i,
  /^takedown@truckeevibes\.com$/i,
  /^takedown@mail\.truckeevibes\.com$/i,
];

function allowedEmail(addr) {
  const a = addr.toLowerCase();
  return EMAIL_ALLOW.some((re) => re.test(a));
}

function lsFiles(glob, exts = SCAN_EXT) {
  return execFileSync('git', ['ls-files', '-z', '--', glob], { maxBuffer: 1 << 28 })
    .toString('utf8')
    .split('\0')
    .filter((f) => f && exts.has(extname(f)));
}

try {
  const hits = [];
  const appFiles = execFileSync('git', ['ls-files', '-z', '--', 'src/app/**'], { maxBuffer: 1 << 28 })
    .toString('utf8')
    .split('\0')
    .filter((f) => f && APP_EXT.has(extname(f)));
  for (const f of appFiles) {
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      for (const r of PRICE_RULES) if (r.re.test(line)) hits.push(`${f}:${i + 1} ${r.id}`);
    });
  }
  for (const root of ['supabase/**', 'src/**', 'scripts/**', 'e2e/**', 'workers/**']) {
    for (const f of lsFiles(root, root === 'workers/**' ? WORKER_EXT : SCAN_EXT)) {
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        for (const m of line.matchAll(EMAIL_RE) ?? []) {
          const tld = m[0].split('.').pop()?.toLowerCase() ?? '';
          if (EMAIL_SKIP_TLD.has(tld)) continue;
          if (!allowedEmail(m[0])) hits.push(`${f}:${i + 1} email:${m[0]}`);
        }
      });
    }
  }
  for (const h of hits) console.error(h);
  if (hits.length > 0) {
    console.error(`check-public-copy: ${hits.length} hit(s)`);
    process.exit(1);
  }
  console.log(`check-public-copy: ok (${appFiles.length} app files)`);
} catch (e) {
  console.error(`check-public-copy: error ${e?.code ?? e?.message ?? 'unknown'}`);
  process.exit(2);
}