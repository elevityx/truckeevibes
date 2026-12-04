// #151: fails when npm audit reports any advisory against `next` or `@next/*` in the locked production
// dependencies. Needs the npm registry, no node_modules. Usage: node scripts/check-next-advisory.mjs [--from-json <file>]
// Exit 0 ok, 1 advisory found, 2 cannot read the audit output (fails closed).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const PKG_NAME = /^(?:@[A-Za-z0-9][A-Za-z0-9._~-]*\/)?[A-Za-z0-9][A-Za-z0-9._~-]*$/;
const NEXT_NAME = /^(next|@next\/[^/]+)$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Classify an `npm audit --json` report. */
export function assess(report) {
  const bad = (reason) => ({ status: 'invalid', advisories: [], notes: [], reason });
  if (!isObj(report)) return bad('report is not an object');
  if ('error' in report) return bad('report has an error key');
  if (report.auditReportVersion !== 2) return bad('auditReportVersion is not 2');
  if (!isObj(report.vulnerabilities)) return bad('vulnerabilities is not an object');
  const vulns = report.vulnerabilities;

  for (const [key, e] of Object.entries(vulns)) {
    if (!isObj(e)) return bad(`vulnerabilities.${key} is not an object`);
    if (typeof e.name !== 'string' || !PKG_NAME.test(e.name)) return bad(`vulnerabilities.${key}.name is not a valid package name`);
    if (e.name !== key) return bad(`vulnerabilities.${key}.name does not equal its key`);
    if (typeof e.severity !== 'string') return bad(`vulnerabilities.${key}.severity is not a string`);
    if (!Array.isArray(e.via)) return bad(`vulnerabilities.${key}.via is not an array`);
    for (const [i, v] of e.via.entries()) {
      const at = `vulnerabilities.${key}.via[${i}]`;
      if (typeof v === 'string') {
        if (!PKG_NAME.test(v)) return bad(`${at} is not a valid package name`);
      } else if (isObj(v)) {
        if (typeof v.name !== 'string' || !PKG_NAME.test(v.name)) return bad(`${at}.name is not a valid package name`);
        const hasUrl = typeof v.url === 'string' && v.url !== '';
        const hasSource = typeof v.source === 'number' || (typeof v.source === 'string' && v.source !== '');
        if (!hasUrl && !hasSource) return bad(`${at} has no url or source`);
      } else {
        return bad(`${at} is neither a string nor an object`);
      }
    }
  }

  const fixOf = (name) => {
    const f = vulns[name]?.fixAvailable;
    if (isObj(f)) return `${f.name}@${f.version}`;
    if (f === true) return 'npm audit fix';
    return 'no fixed version published yet';
  };
  const advisories = [];
  const seen = new Set();
  const notes = [];
  for (const e of Object.values(vulns)) {
    for (const v of e.via) {
      if (!isObj(v) || !NEXT_NAME.test(v.name)) continue;
      const id = v.url || String(v.source);
      if (seen.has(id)) continue;
      seen.add(id);
      advisories.push({ name: v.name, title: v.title, url: v.url, severity: v.severity, range: v.range, fix: fixOf(v.name) });
    }
    if (NEXT_NAME.test(e.name) && e.via.length > 0 && e.via.every((v) => typeof v === 'string')) {
      notes.push(`note: ${e.name} is affected through ${e.via.join(', ')}; the high-level audit step covers it`);
    }
  }
  return { status: advisories.length > 0 ? 'advisory' : 'ok', advisories, notes, reason: '' };
}

function failClosed(reason) {
  process.stderr.write(`check-next-advisory: cannot read npm audit output (${reason}); failing closed\n`);
  return 2;
}

function readInput(argv) {
  const i = argv.indexOf('--from-json');
  if (i !== -1) {
    try {
      return { text: readFileSync(argv[i + 1] ?? '', 'utf8') };
    } catch (e) {
      return { reason: `cannot read file: ${e.code ?? e.message}` };
    }
  }
  const r = spawnSync('npm', ['audit', '--package-lock-only', '--omit=dev', '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 << 20,
    timeout: 120000,
  });
  if (r.error) return { reason: `npm failed: ${r.error.code ?? r.error.message}` };
  if (r.signal) return { reason: `npm killed by ${r.signal}` };
  if (r.status !== 0 && r.status !== 1) return { reason: `npm exited ${r.status}` };
  return { text: r.stdout };
}

function main() {
  const input = readInput(process.argv.slice(2));
  if (input.reason) return failClosed(input.reason);
  if (!input.text || input.text.trim() === '') return failClosed('empty output');
  let report;
  try {
    report = JSON.parse(input.text);
  } catch {
    return failClosed('not valid JSON');
  }
  const a = assess(report);
  if (a.status === 'invalid') return failClosed(a.reason);
  if (a.status === 'ok') {
    process.stdout.write(`check-next-advisory: ok (no Next.js advisories in npm audit)\n${a.notes.map((n) => `${n}\n`).join('')}`);
    return 0;
  }
  const lines = [`check-next-advisory: ${a.advisories.length} Next.js security advisory(ies) affect the locked version`];
  for (const v of a.advisories) lines.push(`- [${v.severity}] ${v.name} ${v.range}: ${v.title} ${v.url} (fix: ${v.fix})`);
  for (const n of a.notes) lines.push(n);
  lines.push('Upgrade Next.js within a day: bump next and eslint-config-next to the fixed version, npm install, open a PR (#151).');
  process.stderr.write(`${lines.join('\n')}\n`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
