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