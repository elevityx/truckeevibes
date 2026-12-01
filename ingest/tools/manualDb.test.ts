// Spec_Vibes_Autopilot Amendment 4 (#67): sql() accepts Supabase CLI plain JSON arrays and legacy { rows } envelopes.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type ExecCb = (err: Error | null, stdout: string, stderr: string) => void;

const { execFileMock } = vi.hoisted(() => {
  const promisifyCustom = Symbol.for('nodejs.util.promisify.custom');
  const execFileMock = vi.fn();
  Object.assign(execFileMock, {
    [promisifyCustom]: (file: string, args: string[], options: object) =>
      new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        execFileMock(file, args, options, (err: Error | null, stdout: string, stderr: string) => {
          if (err) reject(err);
          else resolve({ stdout, stderr });
        });
      }),
  });
  return { execFileMock };
});

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: execFileMock };
});

let sql: (text: string) => Promise<Record<string, unknown>[]>;

beforeAll(async () => {
  vi.resetModules();
  ({ sql } = await import('./manualDb'));
});

function mockStdout(stdout: string) {
  execFileMock.mockImplementation((...args: unknown[]) => {
    const cb = args[args.length - 1] as ExecCb;
    cb(null, stdout, '');
  });
}

describe('sql() parses supabase db query --output-format json', () => {
  beforeEach(() => {
    execFileMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('accepts a plain JSON array', async () => {
    mockStdout('[{"x":1}]');
    await expect(sql('select 1')).resolves.toEqual([{ x: 1 }]);
  });

  it('accepts a legacy envelope with rows', async () => {
    mockStdout(JSON.stringify({ boundary: 'b', rows: [{ x: 1 }], warning: 'w' }));
    await expect(sql('select 1')).resolves.toEqual([{ x: 1 }]);
  });

  it('throws supabase_bad_output when rows is missing', async () => {
    mockStdout(JSON.stringify({ warning: 'w' }));
    await expect(sql('select 1')).rejects.toThrow('supabase_bad_output');
  });
});

describe('AC-B3A-07 curlHttp CurlResult shape', () => {
  let curlArgs: typeof import('./manualDb').curlArgs;
  let curlHttp: typeof import('./manualDb').curlHttp;
  const logs: string[] = [];
  beforeAll(async () => {
    ({ curlArgs, curlHttp } = await import('./manualDb'));
  });

  it('curlArgs uses redirect_url write-out and optional -A', () => {
    const base = curlArgs({ method: 'GET', url: 'https://example.test/x', headers: {} }, '/tmp/out');
    expect(base).toContain('%{http_code} %{redirect_url}');
    expect(base.join(' ')).not.toContain('TruckeeVibesBot');
    const withUa = curlArgs({ method: 'GET', url: 'https://example.test/x', headers: {} }, '/tmp/out', undefined, 30, 'TruckeeVibesBot/1.0');
    expect(withUa).toContain('-A');
    expect(withUa).toContain('TruckeeVibesBot/1.0');
    const wi = withUa.indexOf('-w');
    const ai = withUa.indexOf('-A');
    expect(ai).toBeGreaterThanOrEqual(0);
    expect(wi).toBeGreaterThan(ai);
    expect(withUa[wi + 1]).toBe('%{http_code} %{redirect_url}');
    expect(withUa[withUa.length - 1]).toBe('https://example.test/x');
  });

  it('returns status, body, complete, truncated, location, exit', async () => {
    execFileMock.mockImplementationOnce((...args: unknown[]) => {
      const cb = args[args.length - 1] as ExecCb;
      cb(Object.assign(new Error('timeout'), { code: 28, stdout: '200' }), '200', '');
    });
    const http = curlHttp('/tmp/tv-curl-test', false, (l) => logs.push(l));
    const r = await http({ method: 'GET', url: 'https://example.test/', headers: {} });
    expect(r).toMatchObject({ status: 200, complete: false, truncated: false, exit: 28 });
    expect(r.body).toBeDefined();
    expect(r.location).toBeUndefined();
    expect(logs.some((l) => l.startsWith('curl exit '))).toBe(true);
    expect(logs.some((l) => l.includes('example.test'))).toBe(false);
  });
});