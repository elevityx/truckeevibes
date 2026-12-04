// #151 Next.js advisory guard: executable-boundary tests for scripts/next-build.mjs (AC-01..AC-11, AC-28..AC-30).
// The wrapper runs against a fake Next (node_modules/next/dist/bin/next) in a temp dir. Plan file: <tmp>/plan.json,
// an array of steps; call N uses step min(N, last). Step keys: stderrFile, stdoutText, stdinProbe, exit, signal,
// chunk, trapTerm. Importing the wrapper happens only inside tests, so a missing module fails each test, not collection.
import { describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from './_testlib.mjs';

const WRAPPER = join(REPO_ROOT, 'scripts', 'next-build.mjs');
const FIX = join(REPO_ROOT, 'scripts', 'fixtures', 'next-advisory');
const STOP = readFileSync(join(FIX, 'security-fatal.stderr.txt'), 'utf8');

// Exact strings from the spec (step 1).
const L0 = 'Error [SecurityFatalError]: Your version of Next.js is affected by a known security vulnerability.';
const L1 = 'This command stopped to show the upgrade recommendation. Retry the same command to continue the original task.';
const RETRY_MSG = 'next-build: Next.js stopped once for a security advisory (SecurityFatalError); retrying once (#151). Upgrade Next.js.';
const GIVEUP_MSG = 'next-build: Next.js stopped again after the retry; not retrying (#151). Upgrade Next.js (see the advisory above).';
const TAIL_BYTES = 65536;

const FAKE_NEXT = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const tmp = process.cwd();
fs.appendFileSync(path.join(tmp, 'calls.log'), JSON.stringify(process.argv.slice(2)) + '\\n');
const n = fs.readFileSync(path.join(tmp, 'calls.log'), 'utf8').trim().split('\\n').length;
const plan = JSON.parse(fs.readFileSync(path.join(tmp, 'plan.json'), 'utf8'));
const step = plan[Math.min(n, plan.length) - 1];
if (step.stdinProbe) fs.writeFileSync(path.join(tmp, 'stdin.txt'), fs.readFileSync(0, 'utf8'));
if (step.stdoutText) process.stdout.write(step.stdoutText);
const finish = () => {
  if (step.signal) process.kill(process.pid, step.signal);
  else process.exitCode = step.exit ?? 0;
};
const data = step.stderrFile ? fs.readFileSync(step.stderrFile) : Buffer.alloc(0);
if (step.trapTerm) {
  fs.writeFileSync(path.join(tmp, 'ready.' + n), '');
  const onSig = () => process.stderr.write(data, () => process.exit(step.exit ?? 1));
  process.on('SIGTERM', onSig);
  process.on('SIGINT', onSig);
  setInterval(() => {}, 1000);
} else if (step.chunk) {
  let off = 0;
  const pump = () => {
    while (off < data.length) {
      const piece = data.subarray(off, off + step.chunk);
      off += piece.length;
      if (!process.stderr.write(piece)) return void process.stderr.once('drain', pump);
    }
    process.stderr.write('', finish);
  };
  pump();
} else {
  process.stderr.write(data, finish);
}
`;

/** Temp dir with a fake Next and a plan. Plan steps may carry stderr: <string|Buffer>, which is written to a file. */
function makeFakeNext(plan, { withNext = true } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'tv-nb-'));
  if (withNext) {
    const dir = join(tmp, 'node_modules', 'next');
    mkdirSync(join(dir, 'dist', 'bin'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), '{"name":"next","version":"0.0.0-fake"}');
    writeFileSync(join(dir, 'dist', 'bin', 'next'), FAKE_NEXT);
  }
  const steps = plan.map((s, i) => {
    const { stderr, ...rest } = s;
    if (stderr === undefined) return rest;
    const f = join(tmp, `stderr.${i}`);
    writeFileSync(f, stderr);
    return { ...rest, stderrFile: f };
  });
  writeFileSync(join(tmp, 'plan.json'), JSON.stringify(steps));
  return tmp;
}

const calls = (tmp) =>
  existsSync(join(tmp, 'calls.log'))
    ? readFileSync(join(tmp, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
const count = (hay, needle) => hay.split(needle).length - 1;

function wrapperExists() {
  expect(existsSync(WRAPPER), 'scripts/next-build.mjs is missing (implement phase)').toBe(true);
}

function run(plan, args = [], opts = {}) {
  wrapperExists();
  const tmp = makeFakeNext(plan, opts);
  const r = spawnSync(process.execPath, [WRAPPER, ...args], { cwd: tmp, encoding: 'utf8', timeout: 60000 });
  return { tmp, status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '', calls: calls(tmp) };
}

/** Async run; collects Buffers. onStderr(chunk, stream) lets a test slow the reader. */
function runAsync(tmp, args = [], { onStderr, stdin = 'ignore' } = {}) {
  wrapperExists();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WRAPPER, ...args], { cwd: tmp, stdio: [stdin, 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('wrapper timed out')); }, 25000);
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => { err.push(c); onStderr?.(c, child.stderr); });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout: Buffer.concat(out), stderr: Buffer.concat(err), child });
    });
  });
}

async function waitFor(file, ms = 15000) {
  const t0 = Date.now();
  while (!existsSync(file)) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${file}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const STOP_THEN_OK = [{ stderr: STOP, exit: 1 }, { stderr: 'call-2-output\n', exit: 0 }];

describe('next-build wrapper exports (spec step 1)', () => {
  it('exports the exact constants', async () => {
    wrapperExists();
    const m = await import(WRAPPER);
    expect(m.STOP_LINES).toEqual([L0, L1]);
    expect(m.TAIL_BYTES).toBe(TAIL_BYTES);
    expect(m.RETRY_MSG).toBe(RETRY_MSG);
    expect(m.GIVEUP_MSG).toBe(GIVEUP_MSG);
  });
  it('the fixture contains both stop lines as whole lines', () => {
    const lines = STOP.split('\n');
    expect(lines).toContain(L0);
    expect(lines).toContain(L1);
  });
  it('isSecurityStop: exit 1 plus both whole lines only', async () => {
    wrapperExists();
    const { isSecurityStop } = await import(WRAPPER);
    expect(isSecurityStop(1, STOP)).toBe(true);
    expect(isSecurityStop(0, STOP)).toBe(false);
    expect(isSecurityStop(2, STOP)).toBe(false);
    expect(isSecurityStop(1, `${L0}\n`)).toBe(false);
    expect(isSecurityStop(1, `${L1}\n`)).toBe(false);
    expect(isSecurityStop(1, STOP.replace('Error [', ' Error ['))).toBe(false); // no leading-whitespace tolerance
    expect(isSecurityStop(1, STOP.replace('known security', 'known  security'))).toBe(false);
    expect(isSecurityStop(1, STOP.replace(/\n/g, '\r\n'))).toBe(true);
    expect(isSecurityStop(1, STOP.replace('Error [Sec', '\x1b[31mError [Sec').replace('vulnerability.\n', 'vulnerability.\x1b[0m\n'))).toBe(true);
  });
});

describe('next-build wrapper retry rules (AC-01..AC-09)', () => {
  it('AC-01: stop then ok -> 2 calls, exit 0, fixture, RETRY_MSG once, then call-2 output', () => {
    const r = run(STOP_THEN_OK);
    expect(r.calls).toHaveLength(2);
    expect(r.status).toBe(0);
    expect(count(r.stderr, RETRY_MSG)).toBe(1);
    expect(r.stderr).toBe(`${STOP}${RETRY_MSG}\ncall-2-output\n`);
  });

  it('AC-02: every call stops -> 2 calls, exit 1, RETRY_MSG and GIVEUP_MSG once each', () => {
    const r = run([{ stderr: STOP, exit: 1 }]);
    expect(r.calls).toHaveLength(2);
    expect(r.status).toBe(1);
    expect(count(r.stderr, RETRY_MSG)).toBe(1);
    expect(count(r.stderr, GIVEUP_MSG)).toBe(1);
  });

  it('AC-03: UpgradeNudgeError is not retried', () => {
    const r = run([{ stderr: STOP.replace('[SecurityFatalError]', '[UpgradeNudgeError]'), exit: 1 }]);
    expect(r.calls).toHaveLength(1);
    expect(r.status).toBe(1);
    expect(r.stderr).not.toContain(RETRY_MSG);
  });

  it('AC-04: other error text with exit 1 and exit 3 is passed through without a retry', () => {
    const a = run([{ stderr: 'Error: something else broke\n', exit: 1 }]);
    expect(a.calls).toHaveLength(1);
    expect(a.status).toBe(1);
    expect(a.stderr).not.toContain(RETRY_MSG);
    const b = run([{ stderr: 'Error: something else broke\n', exit: 3 }]);
    expect(b.calls).toHaveLength(1);
    expect(b.status).toBe(3);
  });

  it('AC-05: both lines on stdout and stderr with exit 0 -> no retry, exit 0', () => {
    const r = run([{ stderr: STOP, stdoutText: STOP, exit: 0 }]);
    expect(r.calls).toHaveLength(1);
    expect(r.status).toBe(0);
    expect(r.stderr).not.toContain(RETRY_MSG);
  });

  it('AC-06: only one of the two stop lines on stderr -> no retry', () => {
    const noSecond = STOP.split('\n').filter((l) => l !== L1).join('\n');
    const noFirst = STOP.split('\n').filter((l) => l !== L0).join('\n');
    expect(noSecond).not.toBe(STOP);
    expect(noFirst).not.toBe(STOP);
    for (const text of [noSecond, noFirst]) {
      const r = run([{ stderr: text, exit: 1 }]);
      expect(r.calls).toHaveLength(1);
      expect(r.status).toBe(1);
      expect(r.stderr).not.toContain(RETRY_MSG);
    }
  });

  it('AC-07: both lines on stdout only, exit 1 -> no retry', () => {
    const r = run([{ stderr: 'plain failure\n', stdoutText: STOP, exit: 1 }]);
    expect(r.calls).toHaveLength(1);
    expect(r.status).toBe(1);
    expect(r.stderr).not.toContain(RETRY_MSG);
  });

  it('AC-08: CRLF line endings still retry', () => {
    const r = run([{ stderr: STOP.replace(/\n/g, '\r\n'), exit: 1 }, { exit: 0 }]);
    expect(r.calls).toHaveLength(2);
    expect(r.status).toBe(0);
  });

  it('AC-08: ANSI color codes around line 1 still retry', () => {
    const colored = STOP.replace(L0, `\x1b[31m${L0}\x1b[0m`);
    expect(colored).not.toBe(STOP);
    const r = run([{ stderr: colored, exit: 1 }, { exit: 0 }]);
    expect(r.calls).toHaveLength(2);
    expect(r.status).toBe(0);
  });

  it('AC-09: args are passed through unchanged on both attempts', () => {
    const r = run([{ stderr: STOP, exit: 1 }, { exit: 0 }], ['--debug']);
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([['build', '--debug'], ['build', '--debug']]);
  });
});

describe('next-build wrapper process boundary (AC-10, AC-11)', () => {
  it('AC-10: stdout passes through and stdin is not inherited', async () => {
    wrapperExists();
    const tmp = makeFakeNext([{ stdoutText: 'out-ok\n', stdinProbe: true, exit: 0 }]);
    // stdin is an open pipe that never ends: an inherited stdin would hang the fake, an ignored one reads ''.
    const r = await runAsync(tmp, [], { stdin: 'pipe' });
    expect(r.code).toBe(0);
    expect(r.stdout.toString()).toContain('out-ok');
    expect(readFileSync(join(tmp, 'stdin.txt'), 'utf8')).toBe('');
  });

  it('AC-11: a child killed by SIGTERM -> 1 call, exit 143', () => {
    const r = run([{ signal: 'SIGTERM' }]);
    expect(r.calls).toHaveLength(1);
    expect(r.status).toBe(143);
  });

  it('AC-11: no node_modules/next -> exit 1 and "cannot find Next.js"', () => {
    const r = run([{ exit: 0 }], [], { withNext: false });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('cannot find Next.js');
    expect(r.calls).toHaveLength(0);
  });
});

describe('next-build wrapper truncation (AC-28)', () => {
  it('tailText: truncated=false keeps the first line', async () => {
    wrapperExists();
    const { tailText } = await import(WRAPPER);
    expect(tailText(Buffer.from('a\nb\n'), false)).toBe('a\nb\n');
  });
  it('tailText: truncated=true drops through the first newline', async () => {
    wrapperExists();
    const { tailText } = await import(WRAPPER);
    expect(tailText(Buffer.from('partial\nb\nc\n'), true)).toBe('b\nc\n');
  });
  it('tailText: truncated=true with no newline returns the empty string', async () => {
    wrapperExists();
    const { tailText } = await import(WRAPPER);
    expect(tailText(Buffer.from('no newline at all'), true)).toBe('');
  });

  it('AC-28: a tail that starts exactly after "NOT " does not become a matching line', () => {
    const head = `NOT ${L0}\n${L1}\n`;
    const fillerLen = TAIL_BYTES + 4 - Buffer.byteLength(head);
    expect(fillerLen).toBeGreaterThan(1);
    const text = head + 'x'.repeat(fillerLen - 1) + '\n';
    expect(Buffer.byteLength(text)).toBe(TAIL_BYTES + 4);
    const r = run([{ stderr: text, exit: 1 }]);
    expect(r.calls).toHaveLength(1);
    expect(r.status).toBe(1);
    expect(r.stderr).not.toContain(RETRY_MSG);
  });
});

describe('next-build wrapper streams (AC-29)', () => {
  it('AC-29: 1 MiB of chunked stderr through a slow reader is forwarded byte for byte, then RETRY_MSG', async () => {
    wrapperExists();
    const lines = [];
    for (let i = 0; i < 16384; i++) lines.push(`filler ${String(i).padStart(5, '0')} ${'x'.repeat(63 - 6 - 5 - 1 - 1)}\n`);
    const call1 = Buffer.concat([Buffer.from(lines.join('')), Buffer.from(STOP)]);
    expect(call1.length).toBeGreaterThan(1 << 20);
    const tmp = makeFakeNext([{ stderr: call1, chunk: 16384, exit: 1 }, { exit: 0 }]);
    let since = 0;
    const r = await runAsync(tmp, [], {
      onStderr: (c, stream) => {
        since += c.length;
        if (since >= 65536) {
          since = 0;
          stream.pause();
          setTimeout(() => stream.resume(), 50);
        }
      },
    });
    expect(calls(tmp)).toHaveLength(2);
    expect(r.code).toBe(0);
    const want = Buffer.concat([call1, Buffer.from(`${RETRY_MSG}\n`)]);
    expect(r.stderr.length).toBe(want.length);
    expect(r.stderr.equals(want)).toBe(true);
  }, 30000);
});

describe('next-build wrapper cancellation (AC-30)', () => {
  // Signal the wrapper (not the fake): find its pid by spawning it ourselves.
  async function signalled(signal, plan, readyN) {
    wrapperExists();
    const tmp = makeFakeNext(plan);
    const child = spawn(process.execPath, [WRAPPER], { cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
    const err = [];
    child.stdout.resume();
    child.stderr.on('data', (c) => err.push(c));
    const done = new Promise((resolve) => child.on('close', (code, sig) => resolve({ code, sig })));
    try {
      await waitFor(join(tmp, `ready.${readyN}`));
      child.kill(signal);
      const end = await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error('wrapper did not exit after the signal')), 15000))]);
      return { tmp, ...end, stderr: Buffer.concat(err).toString('utf8') };
    } finally {
      child.kill('SIGKILL');
    }
  }

  it('AC-30: SIGTERM to the wrapper while the child traps it -> 1 call, exit 143, no retry', async () => {
    const r = await signalled('SIGTERM', [{ trapTerm: true, stderr: STOP, exit: 1 }], 1);
    expect(calls(r.tmp)).toHaveLength(1);
    expect(r.code).toBe(143);
    expect(r.stderr).not.toContain(RETRY_MSG);
  }, 30000);

  it('AC-30: SIGINT to the wrapper while the child traps it -> 1 call, exit 130, no retry', async () => {
    const r = await signalled('SIGINT', [{ trapTerm: true, stderr: STOP, exit: 1 }], 1);
    expect(calls(r.tmp)).toHaveLength(1);
    expect(r.code).toBe(130);
    expect(r.stderr).not.toContain(RETRY_MSG);
  }, 30000);

  it('AC-30 (r1.1): SIGTERM during attempt 2 -> 2 calls, exit 143, RETRY_MSG once, no GIVEUP_MSG', async () => {
    const r = await signalled('SIGTERM', [{ stderr: STOP, exit: 1 }, { trapTerm: true, stderr: STOP, exit: 1 }], 2);
    expect(calls(r.tmp)).toHaveLength(2);
    expect(r.code).toBe(143);
    expect(count(r.stderr, RETRY_MSG)).toBe(1);
    expect(r.stderr).not.toContain(GIVEUP_MSG);
  }, 30000);
});
