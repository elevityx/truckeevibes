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
// Spec_Food_Drink_S3 AC15 (R1): CurlReq.resolve pins the checked address with curl --resolve.
describe('AC15 curlArgs resolve', () => {
  let curlArgs: typeof import('./manualDb').curlArgs;
  beforeAll(async () => {
    ({ curlArgs } = await import('./manualDb'));
  });
  const req = (resolve?: { host: string; ip: string }) => ({ method: 'GET' as const, url: 'https://example.test/x', headers: { Accept: 'text/html' }, ...(resolve ? { resolve } : {}) });

  it('without resolve the argv is byte-identical to the pre-S3 argv', () => {
    expect(curlArgs(req(), '/tmp/out')).toEqual([
      '-q', '-sS', '--max-time', '30', '--max-filesize', '5000000', '--proto', '=https', '-o', '/tmp/out',
      '-w', '%{http_code} %{redirect_url}', '-H', 'Accept: text/html', 'https://example.test/x',
    ]);
    expect(curlArgs(req(), '/tmp/out', undefined, 30, 'UA/1')).toEqual([
      '-q', '-sS', '--max-time', '30', '--max-filesize', '5000000', '--proto', '=https', '-o', '/tmp/out',
      '-A', 'UA/1', '-w', '%{http_code} %{redirect_url}', '-H', 'Accept: text/html', 'https://example.test/x',
    ]);
  });
  it('with resolve it inserts --resolve host:443:ip just before the URL', () => {
    const a = curlArgs(req({ host: 'example.test', ip: '203.0.113.10' }) as never, '/tmp/out');
    expect(a.slice(-3)).toEqual(['--resolve', 'example.test:443:203.0.113.10', 'https://example.test/x']);
  });
  it('an IPv6 literal is bracketed', () => {
    const a = curlArgs(req({ host: 'example.test', ip: '2001:db8::1' }) as never, '/tmp/out');
    expect(a.slice(-3)).toEqual(['--resolve', 'example.test:443:[2001:db8::1]', 'https://example.test/x']);
  });
  it('a bad host or ip throws bad_resolve', () => {
    for (const r of [{ host: 'Bad Host', ip: '203.0.113.10' }, { host: 'a/b', ip: '203.0.113.10' }, { host: '', ip: '203.0.113.10' }, { host: 'example.test', ip: 'not-an-ip' }, { host: 'example.test', ip: '999.1.1.1' }])
      expect(() => curlArgs(req(r) as never, '/tmp/out'), JSON.stringify(r)).toThrow('bad_resolve');
  });
});
