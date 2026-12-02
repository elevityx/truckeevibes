// Amendments N1d-1 #1 and N1d-2 #2: enrollment opens only through the public_nl_enroll_open RPC. No URL switch
// (?nlfixture=) in src, and no NL fixture build flag anywhere: not in any tracked file (package.json scripts, next.config,
// .env*, workflows, src, tests) and not in the environment this check runs in. The Pages build command must be
// `npm run build`, whose dashboard environment is outside the repo (AGENTS.md).
import { execFileSync } from 'node:child_process';

// Built from parts so this file does not match itself.
const FLAG = ['NL', 'FIXTURE'].join('_');
const URL_SWITCH = ['nl', 'fixture'].join('');

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

/** `git grep` lines, or [] when nothing matches (git grep exits 1 on no match). */
function grep(pattern, paths, extra = []) {
  try {
    const out = execFileSync('git', ['grep', '-n', ...extra, pattern, '--', ...paths], { encoding: 'utf8' }).trim();
    return out ? out.split('\n') : [];
  } catch (e) {
    if (e.status === 1) return [];
    throw e;
  }
}

const envHits = Object.keys(process.env).filter((k) => k.includes(FLAG));
if (envHits.length) fail(`check-newsletter-env: fixture flag in the environment: ${envHits.join(', ')}`);

const flagHits = grep(FLAG, ['.']);
if (flagHits.length) fail(`check-newsletter-env: fixture flag referenced in tracked files:\n${flagHits.join('\n')}`);

const switchHits = grep(URL_SWITCH, ['src/']).filter((line) => !/\.test\.(ts|tsx)/.test(line));
if (switchHits.length) fail(`check-newsletter-env: ${URL_SWITCH} in src:\n${switchHits.join('\n')}`);

console.log('check-newsletter-env: ok');
