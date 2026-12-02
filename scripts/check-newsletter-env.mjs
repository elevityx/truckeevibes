// Amendment N1d-1: no runtime ?nlfixture= or NEXT_PUBLIC_NL_FIXTURE in production-facing config.
import { execFileSync } from 'node:child_process';

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

try {
  const prod = execFileSync(
    'git',
    ['grep', '-n', 'NEXT_PUBLIC_NL_FIXTURE', '--', '.github/workflows'],
    { encoding: 'utf8' },
  ).trim();
  if (prod) fail(`check-newsletter-env: fixture flag in production config:\n${prod}`);
} catch (e) {
  if (e.status !== 1) throw e;
}

try {
  const src = execFileSync('git', ['grep', '-n', 'nlfixture', '--', 'src/'], { encoding: 'utf8' }).trim();
  const bad = src ? src.split('\n').filter((line) => !/\.test\.(ts|tsx)/.test(line)) : [];
  if (bad.length) fail(`check-newsletter-env: nlfixture in src:\n${bad.join('\n')}`);
} catch (e) {
  if (e.status !== 1) throw e;
}

console.log('check-newsletter-env: ok');