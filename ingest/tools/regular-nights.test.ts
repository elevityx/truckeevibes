// Spec_Food_Drink_S3 AC12-AC13 (#192): the regular-nights CLI (`insert`, `verify`). Failing-first: ./regular-nights does not exist yet.
// Assumed deps contract (spec R3 lists names only): sql(text) -> rows; fetcher.check(url, phrases) -> { outcome, http, hops };
// today() -> 'YYYY-MM-DD' (optional: defaults to the Pacific date of new Date()); out/err(line); writeFile(path, data, mode). main() resolves to the exit code.
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from './regular-nights';

const FX = join(process.cwd(), 'ingest/fixtures/nights');
const APPROVED = join(FX, 'regular-nights-approved-2026-12-06.json');
const OVERRIDES = join(FX, 'regular-nights-batch1-overrides-2026-12-06.json');
const REF = 'owner deals reply 2026-12-06';
const KEPT = '3,5,6,11,13,14';
const ELFSIGHT = 'https://core.service.elfsight.com/p/boot/?page=https%3A%2F%2Frmumtnculture.com%2Fpages%2Frmu-truckee&w=87eb8b84-385b-4977-8059-82bf7110cb94';

interface Harness {
  deps: Parameters<typeof main>[1]; sqlLog: string[]; checks: Array<{ url: string; phrases: readonly string[] }>;
  out: string[]; err: string[]; files: Array<{ path: string; data: string; mode?: number }>;
}
function harness(opt: { outcomes?: Record<string, string>; due?: unknown[]; needs?: unknown[]; failSql?: boolean; existing?: boolean; today?: string | null } = {}): Harness {
  const h: Harness = { sqlLog: [], checks: [], out: [], err: [], files: [], deps: undefined as never };
  let id = 100;
  h.deps = {
    sql: async (text: string) => {
      h.sqlLog.push(text);
      if (opt.failSql) throw new Error('connection refused: secret-host');
      if (/regular_night_insert/.test(text)) return [{ r: { id: ++id, result: opt.existing ? 'exists' : 'inserted' } }];
      if (/regular_nights_expire/.test(text)) return [{ n: 2 }];
      if (/regular_nights_due/.test(text)) return opt.due ?? [];
      if (/regular_nights_needs/.test(text)) return opt.needs ?? [];
      if (/regular_night_verdict/.test(text)) return [{ r: 'active' }];
      return [];
    },
    fetcher: {
      check: async (url: string, phrases: readonly string[]) => {
        h.checks.push({ url, phrases });
        return { outcome: (opt.outcomes?.[url] ?? 'found') as never, http: 200, hops: 0 };
      },
    },
    ...(opt.today === null ? {} : { today: () => opt.today ?? '2026-12-07' }),
    out: (l: string) => { h.out.push(l); },
    err: (l: string) => { h.err.push(l); },
    writeFile: (path: string, data: string, mode?: number) => { h.files.push({ path, data, mode }); },
  } as never;
  return h;
}
const insertArgs = (extra: string[] = []) => ['insert', '--file', APPROVED, '--overrides', OVERRIDES, '--owner-kept', KEPT, '--approval-ref', REF, '--approved-on', '2026-12-06', ...extra];
const payloads = (h: Harness) => h.sqlLog.filter((q) => /regular_night_insert/.test(q)).map((q) => {
  const m = /\$(tv_[0-9a-f]+)\$([\s\S]*?)\$\1\$/.exec(q);
  return JSON.parse(m![2]) as Record<string, unknown>;
});
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
let tmp = '';
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'tv-rn-test-')); });
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); vi.useRealTimers(); });
const writeJson = (name: string, v: unknown) => { const p = join(tmp, name); writeFileSync(p, JSON.stringify(v)); return p; };
const entry = (over: Record<string, unknown> = {}) => ({ number: 20, venue: 'Test Venue', town: 'Truckee', name: 'Taco Tuesday', weekday: 'tue', start_time: null, end_time: null, host_url: 'https://v.example.test/page', ...over });

describe('AC12 insert: the real first batch', () => {
  it('merges to six entries, prints the three override lines, inserts six, and #13 is checked on its verify_url', async () => {
    const h = harness();
    const code = await main(insertArgs(), h.deps);
    expect(code).toBe(0);
    expect(h.out.filter((l) => l.startsWith('night override'))).toEqual(['night override no=3 kind=set', 'night override no=13 kind=add', 'night override no=14 kind=set']);
    expect(h.out.filter((l) => /^night insert no=\d+ result=inserted id=\d+$/.test(l))).toHaveLength(6);
    const p = payloads(h);
    expect(p.map((x) => x.candidate_no).sort((a, b) => Number(a) - Number(b))).toEqual([3, 5, 6, 11, 13, 14]);
    const by = (n: number) => p.find((x) => x.candidate_no === n)!;
    expect(by(3).phrases).toEqual(['all night on Thursdays']);
    expect(by(14).venue).toBe('RMU Truckee');
    expect(by(13)).toMatchObject({ weekday: 'sun', start_time: '12:00', end_time: '21:00', verify_url: ELFSIGHT, host_url: 'https://rmumtnculture.com/pages/rmu-truckee', phrases: ['$12 Burger Day'] });
    expect(h.checks.find((c) => c.phrases[0] === '$12 Burger Day')!.url).toBe(ELFSIGHT);
    expect(h.checks.find((c) => c.phrases[0] === 'Taco Tuesday')!.url).toMatch(/^https:\/\/authentictacosjalisco\.com\//);
  });
  it('maps the entry to the SQL payload: weekday, area, label, default phrases, verified_on, approval fields', async () => {
    const h = harness();
    await main(insertArgs(), h.deps);
    const p5 = payloads(h).find((x) => x.candidate_no === 5)!;
    expect(p5).toMatchObject({ weekday: 'mon', area: 'olympic_valley_northstar', label: 'Monday Night Glass Special', phrases: ['Monday Night Glass Special'],
      verified_on: '2026-12-07', approved_by_owner: '2026-12-06', approval_ref: REF, start_time: '15:00', end_time: '17:00' });
    const p3 = payloads(h).find((x) => x.candidate_no === 3)!;
    expect(p3).toMatchObject({ weekday: 'thu', area: 'truckee', label: 'Thursday all-night happy hour' });
  });
  it('--dry makes no SQL call and prints dry_found', async () => {
    const h = harness();
    expect(await main(insertArgs(['--dry']), h.deps)).toBe(0);
    expect(h.sqlLog).toHaveLength(0);
    expect(h.out.filter((l) => l.endsWith('result=dry_found'))).toHaveLength(6);
  });
  it('a repeat run prints exists', async () => {
    const h = harness({ existing: true });
    expect(await main(insertArgs(), h.deps)).toBe(0);
    expect(h.out.filter((l) => /result=exists id=\d+$/.test(l))).toHaveLength(6);
  });
});

describe('AC12 override and file refusals (exit 1, no fetch, no SQL)', () => {
  const run = async (overrides: unknown, extra: string[] = ['--owner-kept', KEPT]) => {
    const h = harness();
    const o = writeJson('o.json', overrides);
    const code = await main(['insert', '--file', APPROVED, '--overrides', o, ...extra, '--approval-ref', REF, '--approved-on', '2026-12-06'], h.deps);
    return { h, code };
  };
  const why = 'a sufficiently long reason text';
  it('add of a number absent from --owner-kept (15)', async () => {
    const { h, code } = await run([{ number: 15, add: entry({ number: 15 }), why }]);
    expect(code).toBe(1); expect(h.checks).toHaveLength(0); expect(h.sqlLog).toHaveLength(0);
  });
  it('add of a number already in the file', async () => {
    const { h, code } = await run([{ number: 3, add: entry({ number: 3 }), why }], ['--owner-kept', '3,5,6,11,13,14']);
    expect(code).toBe(1); expect(h.checks).toHaveLength(0); expect(h.sqlLog).toHaveLength(0);
  });
  it('set on a missing number', async () => {
    const { h, code } = await run([{ number: 99, set: { venue: 'Nowhere' }, why }]);
    expect(code).toBe(1); expect(h.sqlLog).toHaveLength(0);
  });
  it('set with key number, and set with key foo', async () => {
    for (const set of [{ number: 4 }, { foo: 'x' }]) {
      const { h, code } = await run([{ number: 3, set, why }]);
      expect(code).toBe(1); expect(h.checks).toHaveLength(0); expect(h.sqlLog).toHaveLength(0);
    }
  });
  it('an item with both set and add', async () => {
    const { h, code } = await run([{ number: 3, set: { venue: 'XX' }, add: entry({ number: 3 }), why }]);
    expect(code).toBe(1); expect(h.sqlLog).toHaveLength(0);
  });
  it('an unknown key on an override wrapper refuses the file: exit 1, no fetch, no SQL', async () => {
    const { h, code } = await run([{ number: 3, set: { venue: 'XX' }, why, extra_key: 1 }]);
    expect(code).toBe(1); expect(h.checks).toHaveLength(0); expect(h.sqlLog).toHaveLength(0);
  });
  it('an unknown key in --file refuses the whole file: exit 1, no SQL', async () => {
    const h = harness();
    const f = writeJson('f.json', [entry(), entry({ number: 21, extra_key: 1 })]);
    expect(await main(['insert', '--file', f, '--owner-kept', '', '--approval-ref', REF, '--approved-on', '2026-12-06'], h.deps)).toBe(1);
    expect(h.sqlLog).toHaveLength(0);
    expect(h.checks).toHaveLength(0);
  });
  it('a duplicate number, a non-array, or more than 20 entries refuses the file', async () => {
    for (const body of [[entry(), entry()], { a: 1 }, Array.from({ length: 21 }, (_, i) => entry({ number: i + 1 }))]) {
      const h = harness();
      const f = writeJson('g.json', body);
      expect(await main(['insert', '--file', f, '--owner-kept', '', '--approval-ref', REF, '--approved-on', '2026-12-06'], h.deps)).toBe(1);
      expect(h.sqlLog).toHaveLength(0);
    }
  });
});

describe('AC12 per-entry refusals', () => {
  const one = async (over: Record<string, unknown>, opt = {}) => {
    const h = harness(opt);
    const f = writeJson('e.json', [entry(over)]);
    const code = await main(['insert', '--file', f, '--owner-kept', '', '--approval-ref', REF, '--approved-on', '2026-12-06'], h.deps);
    return { h, code };
  };
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['weekday range', { weekday: 'Mon-Fri' }, 'weekday'],
    ['unknown town', { town: 'Reno' }, 'town'],
    ['41-char name', { name: 'x'.repeat(41) }, 'label'],
    ['1-char venue', { venue: 'V' }, 'venue'],
    ['end before start', { start_time: '17:00', end_time: '15:00' }, 'time'],
    ['http host', { host_url: 'http://v.example.test/page' }, 'url'],
  ];
  for (const [name, over, reason] of cases) {
    it(`${name} -> refused reason=${reason} with zero HTTP requests and no SQL`, async () => {
      const { h, code } = await one(over);
      expect(code).toBe(1);
      expect(h.out).toContain(`night insert no=20 result=refused reason=${reason}`);
      expect(h.checks).toHaveLength(0);
      expect(h.sqlLog).toHaveLength(0);
    });
  }
  it('a check that is not found -> refused reason=missing, no insert', async () => {
    const { h, code } = await one({}, { outcomes: { 'https://v.example.test/page': 'missing' } });
    expect(code).toBe(1);
    expect(h.out).toContain('night insert no=20 result=refused reason=missing');
    expect(h.sqlLog.filter((q) => /regular_night_insert/.test(q))).toHaveLength(0);
  });
  it('phrases and detail are validated (refuse phrases / detail before any fetch)', async () => {
    for (const [over, reason] of [[{ phrases: ['abc'] }, 'phrases'], [{ phrases: [] }, 'phrases'], [{ detail: 'x' }, 'detail']] as const) {
      const { h } = await one(over as Record<string, unknown>);
      expect(h.out).toContain(`night insert no=20 result=refused reason=${reason}`);
      expect(h.checks).toHaveLength(0);
    }
  });
  it('the town table maps Donner Lake and Incline Village', async () => {
    const h = harness();
    const f = writeJson('t.json', [entry({ number: 1, town: 'Donner Lake', name: 'Dock Night' }), entry({ number: 2, town: 'Incline Village', name: 'Pier Night', host_url: 'https://w.example.test/p' })]);
    await main(['insert', '--file', f, '--owner-kept', '', '--approval-ref', REF, '--approved-on', '2026-12-06'], h.deps);
    expect(payloads(h).map((p) => p.area)).toEqual(['donner_lake', 'incline_crystal_bay']);
  });
});

describe('AC13 verify', () => {
  const DUE = [{ id: 7, url: 'https://a.example.test/x', phrases: ['Taco Tuesday'] }, { id: 8, url: 'https://b.example.test/y', phrases: ['Wine Wednesday'] }];
  const NEEDS = [{ id: 9, venue: 'Venue', label: 'Label', host_url: 'https://c.example.test/z', reason: 'blocked', last_verified_at: '2027-01-06' }];

  it('calls expire before due, one verdict per due row with the checker outcome and today, and writes --out mode 0600 with the documented keys', async () => {
    const h = harness({ due: DUE, needs: NEEDS, outcomes: { 'https://b.example.test/y': 'missing' } });
    const out = join(tmp, 'nights.json');
    expect(await main(['verify', '--out', out], h.deps)).toBe(0);
    const iExp = h.sqlLog.findIndex((q) => /regular_nights_expire/.test(q));
    const iDue = h.sqlLog.findIndex((q) => /regular_nights_due/.test(q));
    expect(iExp).toBeGreaterThanOrEqual(0);
    expect(iExp).toBeLessThan(iDue);
    const verdicts = h.sqlLog.filter((q) => /regular_night_verdict/.test(q));
    expect(verdicts).toHaveLength(2);
    expect(verdicts[0]).toMatch(/regular_night_verdict\(\s*7\s*,\s*'found'\s*,\s*'2026-12-07'::date\s*\)/);
    expect(verdicts[1]).toMatch(/regular_night_verdict\(\s*8\s*,\s*'missing'\s*,\s*'2026-12-07'::date\s*\)/);
    const f = h.files.find((x) => x.path === out)!;
    expect(f.mode).toBe(0o600);
    const doc = JSON.parse(f.data);
    expect(Object.keys(doc).sort()).toEqual(['checked', 'counts', 'day', 'dry', 'expired', 'needs'].sort());
    expect(doc).toMatchObject({ day: '2026-12-07', dry: false, checked: 2, expired: 2, counts: { found: 1, missing: 1 } });
    expect(doc.needs).toEqual(NEEDS);
    expect(h.out.some((l) => l === 'night id=7 outcome=found state=active http=200')).toBe(true);
    expect(h.out[h.out.length - 1]).toMatch(/^nights checked=2 found=1 missing=1 gone=0 transient=0 needs_human=0 hidden=0 expired=2$/);
  });
  it('today at 2027-01-06T07:30Z is the Pacific date 2027-01-05 (default today)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-06T07:30:00Z'));
    const h = harness({ due: DUE, today: null });
    await main(['verify', '--out', join(tmp, 'n.json')], h.deps);
    const verdicts = h.sqlLog.filter((q) => /regular_night_verdict/.test(q));
    expect(verdicts[0]).toContain("'2027-01-05'");
    expect(h.sqlLog.find((q) => /regular_nights_expire/.test(q))).toContain('2027-01-05');
  });
  it('a sql failure -> exit 1, stderr regular-nights: db_failed, no SQL or host echoed', async () => {
    const h = harness({ failSql: true });
    expect(await main(['verify', '--out', join(tmp, 'n.json')], h.deps)).toBe(1);
    expect(h.err).toContain('regular-nights: db_failed');
    expect(h.err.join('\n')).not.toMatch(/select|secret-host|connection/i);
  });
  it('--dry makes zero HTTP requests and zero verdict or expire calls, and lists due ids', async () => {
    const h = harness({ due: DUE, needs: NEEDS });
    const out = join(tmp, 'd.json');
    expect(await main(['verify', '--dry', '--out', out], h.deps)).toBe(0);
    expect(h.checks).toHaveLength(0);
    expect(h.sqlLog.filter((q) => /regular_night_verdict|regular_nights_expire/.test(q))).toHaveLength(0);
    expect(h.out).toEqual(expect.arrayContaining(['night due id=7', 'night due id=8']));
    expect(JSON.parse(h.files.find((x) => x.path === out)!.data)).toMatchObject({ dry: true, due: [7, 8], checked: 0 });
  });
});
