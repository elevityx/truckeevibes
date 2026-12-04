// #151: runs `next build` and retries it once, only when Next.js stops an agent-started build with its exact
// SecurityFatalError advisory stop (exit 1 plus both stop lines on stderr). Nothing broader is retried.
// Usage: node scripts/next-build.mjs [next build args...]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const STOP_LINES = [
  'Error [SecurityFatalError]: Your version of Next.js is affected by a known security vulnerability.',
  'This command stopped to show the upgrade recommendation. Retry the same command to continue the original task.',
];
export const TAIL_BYTES = 65536;
export const RETRY_MSG = 'next-build: Next.js stopped once for a security advisory (SecurityFatalError); retrying once (#151). Upgrade Next.js.';
export const GIVEUP_MSG = 'next-build: Next.js stopped again after the retry; not retrying (#151). Upgrade Next.js (see the advisory above).';

// eslint-disable-next-line no-control-regex
const ANSI_SGR = /\x1b\[[0-9;]*m/g;

/** True only for exit code 1 with both stop lines present as whole lines in the stderr tail. */
export function isSecurityStop(code, stderrTail) {
  if (code !== 1) return false;
  const lines = String(stderrTail)
    .replace(ANSI_SGR, '')
    .split('\n')
    .map((l) => l.replace(/\r$/, '').replace(/[ \t]+$/, ''));
  return STOP_LINES.every((s) => lines.some((l) => l === s));
}

/** Decode the captured tail; when bytes were dropped, drop the partial first line too. */
export function tailText(buf, truncated) {
  let b = buf;
  if (truncated) {
    const i = b.indexOf(0x0a);
    b = i === -1 ? Buffer.alloc(0) : b.subarray(i + 1);
  }
  return b.toString('utf8');
}

const exitFor = (signal) => 128 + (os.constants.signals[signal] ?? -127);

async function main() {
  const args = process.argv.slice(2);
  let nextBin;
  try {
    nextBin = createRequire(join(process.cwd(), 'noop.cjs')).resolve('next/dist/bin/next');
  } catch {
    process.stderr.write(`next-build: cannot find Next.js from ${process.cwd()} (run npm ci)\n`);
    process.exitCode = 1;
    return;
  }

  let cancelled = null;
  let current = null;
  const onSignal = (name) => () => {
    if (!cancelled) cancelled = name;
    if (current) {
      try { current.kill(name); } catch { /* already gone */ }
    }
  };
  const hInt = onSignal('SIGINT');
  const hTerm = onSignal('SIGTERM');
  process.on('SIGINT', hInt);
  process.on('SIGTERM', hTerm);

  function runOnce() {
    return new Promise((resolve) => {
      let tailBuf = Buffer.alloc(0);
      let truncated = false;
      let forwardDead = false;
      let streamError = null;
      let spawnFailed = false;
      let done = false;
      const finish = (code, signal) => {
        if (done) return;
        done = true;
        current = null;
        resolve({ code, signal, tail: tailText(tailBuf, truncated), streamError });
      };
      const child = spawn(process.execPath, [nextBin, 'build', ...args], {
        cwd: process.cwd(),
        env: process.env,
        stdio: ['ignore', 'inherit', 'pipe'],
      });
      current = child;
      // A signal that arrived between attempts must still reach this child.
      if (cancelled) { try { child.kill(cancelled); } catch { /* ignore */ } }
      process.stderr.on('error', () => {
        forwardDead = true;
        child.stderr.resume();
      });
      child.stderr.on('data', (chunk) => {
        tailBuf = Buffer.concat([tailBuf, chunk]);
        if (tailBuf.length > TAIL_BYTES) {
          tailBuf = tailBuf.subarray(tailBuf.length - TAIL_BYTES);
          truncated = true;
        }
        if (!forwardDead && !process.stderr.write(chunk)) {
          child.stderr.pause();
          process.stderr.once('drain', () => child.stderr.resume());
        }
      });
      child.stderr.on('error', (e) => { streamError = e; });
      child.on('error', (e) => {
        spawnFailed = true;
        process.stderr.write(`next-build: cannot start Next.js: ${e.message}\n`);
        finish(1, null);
      });
      child.on('close', (code, signal) => {
        if (!spawnFailed) finish(code, signal);
      });
    });
  }

  let res = await runOnce();
  if (!cancelled && !res.streamError && isSecurityStop(res.code, res.tail)) {
    process.stderr.write(`${RETRY_MSG}\n`);
    res = await runOnce();
    if (!cancelled && !res.streamError && isSecurityStop(res.code, res.tail)) {
      process.stderr.write(`${GIVEUP_MSG}\n`);
    }
  }

  process.off('SIGINT', hInt);
  process.off('SIGTERM', hTerm);
  if (cancelled) process.exitCode = exitFor(cancelled);
  else if (res.signal) process.exitCode = exitFor(res.signal) > 128 ? exitFor(res.signal) : 1;
  else if (typeof res.code === 'number') process.exitCode = res.code;
  else process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
