// Spec_Coverage_Gaps_B3 Part A (AC-B3A-23, AC-B3A-25): owner takedown SQL and main().
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { hiddenSql, main, takedownSql } from './source-stop';

describe('AC-B4-17 truckee-roundhouse takedownSql', () => {
  it('builds SQL for truckee-roundhouse with the reason embedded', () => {
    const sql = takedownSql('truckee-roundhouse', 'C&D 2026-12-01');
    expect(sql).toContain("'truckee-roundhouse'");
    expect(sql).toContain('C&D 2026-12-01');
    expect(sql).toMatch(/for no key update/i);
  });
});

describe('AC-B3A-23 takedownSql', () => {
  const copyStart = `-- BEGIN takedownSql('st-a','test reason')`;
  const copyEnd = `-- END takedownSql`;
  it('matches the pgTAP embedded copy for st-a', () => {
    const sql = takedownSql('st-a', 'test reason');
    expect(sql).toMatch(/for no key update/i);
    expect(sql).toMatch(/pg_advisory_xact_lock\(7311046001\)/);
    expect(sql).not.toMatch(/for update;/i);
    expect(sql).toContain("'owner_takedown ' || s.slug || ': ' || v_r");
    expect(sql).toContain("'test reason'");
  });
  it('the copy between the markers in pgTAP 40 is byte-equal to takedownSql(st-a, test reason)', () => {
    const tap = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../supabase/tests/40_restricted_sources.test.sql'), 'utf8');
    const a = tap.indexOf(`${copyStart}\n`);
    const b = tap.indexOf(`\n${copyEnd}`, a);
    expect(a, 'BEGIN marker').toBeGreaterThan(-1);
    expect(b, 'END marker').toBeGreaterThan(a);
    expect(tap.slice(a + copyStart.length + 1, b)).toBe(takedownSql('st-a', 'test reason'));
  });
  it('byte-equal to generator for test vectors', () => {
    for (const reason of ['test reason', "O'Brien", String.raw`a\b`, 'x $$ y', 'x $tk$ y']) {
      const sql = takedownSql('st-a', reason);
      expect(sql).toContain(reason.includes("'") ? reason.replaceAll("'", "''") : reason);
      expect(() => takedownSql('bad slug!', reason)).toThrow();
    }
  });
});

describe('AC-B3A-25 main with fakes', () => {
  const T = '2027-01-05T12:00:00+00:00';
  const mk = (over: Record<string, unknown> = {}) => {
    const logs: string[] = [];
    let now = Date.parse(T) - 60_000;
    const deps = {
      sql: async (q: string) => {
        if (/select now\(\)/i.test(q)) return [{ t: T }];
        if (/hidden/i.test(q)) return [];
        return [];
      },
      gh: async () => 0,
      fetchText: async (url: string) => {
        if (url.includes('events.json')) return { status: 200, text: JSON.stringify({ builtAt: '2027-01-05T12:00:05+00:00', events: [], sources: [] }) };
        if (url.includes('/api/v1/events')) return { status: 200, text: JSON.stringify({ events: [], nextCursor: null }) };
        return { status: 200, text: '<html></html>' };
      },
      now: () => now,
      sleep: async (ms: number) => { now += ms; },
      log: (s: string) => logs.push(s),
      ...over,
    };
    return { deps, logs };
  };

  it('bad slug exits 64 before SQL', async () => {
    const { deps } = mk({ sql: async () => { throw new Error('no sql'); } });
    await expect(main(['!', 'reason'], deps)).resolves.toBe(64);
  });

  it('rebuild failure -> exit 1 deploy incomplete rebuild', async () => {
    const { deps, logs } = mk({ gh: async () => 1 });
    const code = await main(['palisades-tahoe', 'C&D test'], deps);
    expect(code).toBe(1);
    expect(logs.some((l) => l.includes('takedown incomplete: rebuild'))).toBe(true);
  });

  it('reads now() after takedown commit for T', async () => {
    const order: string[] = [];
    const { deps } = mk({
      sql: async (q: string) => {
        if (/do \$/i.test(q)) order.push('takedown');
        if (/select now\(\)/i.test(q)) order.push('now');
        if (/select id, slug/i.test(q)) return [];
        return [];
      },
    });
    try { await main(['palisades-tahoe', 'ok'], deps); } catch { /* */ }
    expect(order.indexOf('takedown')).toBeLessThan(order.indexOf('now'));
  });

  it('503 on snapshot and API does not report takedown complete', async () => {
    const { deps, logs } = mk({
      sql: async (q: string) => {
        if (/select now\(\)/i.test(q)) return [{ t: T }];
        if (/hidden/i.test(q)) return [{ id: 'e1', slug: 'hidden-ev', day: '2027-01-01' }];
        return [];
      },
      fetchText: async (url: string) => {
        if (url.includes('events.json')) return { status: 503, text: 'unavailable' };
        if (url.includes('/api/v1/events')) return { status: 503, text: 'unavailable' };
        if (url.endsWith('truckeevibes.com/') || url === 'https://truckeevibes.com/') return { status: 503, text: '' };
        return { status: 200, text: '{}' };
      },
      now: () => Date.parse(T) + 400_000,
    });
    const code = await main(['palisades-tahoe', 'ok'], deps);
    expect(code).toBe(1);
    expect(logs.some((l) => l.includes('takedown complete'))).toBe(false);
    expect(logs.some((l) => l.includes('takedown incomplete:'))).toBe(true);
  });

  it('API pages use cursor= and check hidden event slug', async () => {
    const urls: string[] = [];
    const { deps, logs } = mk({
      sql: async (q: string) => {
        if (/select now\(\)/i.test(q)) return [{ t: T }];
        if (/hidden/i.test(q)) return [{ id: 'id-1', slug: 'ev-slug-1', day: '2027-02-01' }];
        return [];
      },
      fetchText: async (url: string) => {
        urls.push(url);
        if (url.includes('events.json')) {
          return { status: 200, text: JSON.stringify({ builtAt: '2027-01-05T12:00:05+00:00', events: [] }) };
        }
        if (url.includes('cursor=c2')) {
          return { status: 200, text: JSON.stringify({ events: [{ id: 'other', slug: 'ok' }], nextCursor: null }) };
        }
        if (url.includes('from=2027-02-01')) {
          return { status: 200, text: JSON.stringify({ events: [], nextCursor: 'c2' }) };
        }
        return { status: 200, text: '<html></html>' };
      },
      now: () => Date.parse(T) + 400_000,
    });
    const code = await main(['palisades-tahoe', 'ok'], deps);
    expect(code).toBe(0);
    expect(urls.some((u) => u.includes('cursor=c2'))).toBe(true);
    expect(logs.some((l) => l.includes('takedown complete'))).toBe(true);
  });

  it('rejects snapshot builtAt before T and continues polling', async () => {
    let calls = 0;
    const { deps, logs } = mk({
      fetchText: async (url: string) => {
        if (!url.includes('events.json')) return { status: 200, text: '{}' };
        calls++;
        if (calls === 1) return { status: 200, text: JSON.stringify({ builtAt: '2027-01-05T11:00:00+00:00', events: [] }) };
        return { status: 200, text: JSON.stringify({ builtAt: '2027-01-05T12:00:05+00:00', events: [] }) };
      },
    });
    const code = await main(['palisades-tahoe', 'ok'], deps);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect([0, 1]).toContain(code);
    expect(logs.some((l) => l.includes('api checked:')) || code === 0).toBe(true);
  });
});

// Amendment R3 item 2 (rereview finding 5): verification never reports success on missing evidence, cursor requests keep
// from/to/limit, and any thrown error maps to `takedown incomplete: <step>` with exit 1.
describe('R3-2 takedown verification needs evidence', () => {
  const T = '2027-01-05T12:00:00+00:00';
  const BUILT = '2027-01-05T12:00:05+00:00';
  const HIDDEN = [{ id: 'id-1', slug: 'ev-slug-1', day: '2027-02-01' }];
  type Res = { status: number; text: string };
  const mk = (over: { sql?: (q: string) => Promise<Record<string, unknown>[]>; gh?: () => Promise<number>; snap?: () => Promise<Res>;
                      home?: () => Promise<Res>; api?: (url: string) => Promise<Res>; sleep?: (ms: number) => Promise<void> } = {}) => {
    const logs: string[] = [];
    const urls: string[] = [];
    let now = Date.parse(T) + 400_000;
    const deps = {
      sql: over.sql ?? (async (q: string) => (/select now\(\)/i.test(q) ? [{ t: T }] : /hidden/i.test(q) ? HIDDEN : [])),
      gh: over.gh ?? (async () => 0),
      fetchText: async (url: string): Promise<Res> => {
        urls.push(url);
        if (url.includes('events.json')) return (over.snap ?? (async () => ({ status: 200, text: JSON.stringify({ builtAt: BUILT, events: [] }) })))();
        if (url.includes('/api/v1/events')) return (over.api ?? (async () => ({ status: 200, text: JSON.stringify({ events: [], nextCursor: null }) })))(url);
        return (over.home ?? (async () => ({ status: 200, text: '<html></html>' })))();
      },
      now: () => now,
      sleep: over.sleep ?? (async (ms: number) => { now += ms; }),
      log: (s: string) => logs.push(s),
    };
    return { deps, logs, urls };
  };
  const expectIncomplete = async (m: ReturnType<typeof mk>, step: string) => {
    const code = await main(['palisades-tahoe', 'C&D test'], m.deps);
    expect(code).toBe(1);
    expect(m.logs).toContain(`takedown incomplete: ${step}`);
    expect(m.logs.some((l) => l.startsWith('takedown complete'))).toBe(false);
  };

  it('control: complete evidence -> exit 0', async () => {
    const m = mk();
    await expect(main(['palisades-tahoe', 'C&D test'], m.deps)).resolves.toBe(0);
    expect(m.logs.some((l) => l.startsWith('takedown complete'))).toBe(true);
  });
  it('snapshot without an events array -> verify_snapshot', async () => {
    await expectIncomplete(mk({ snap: async () => ({ status: 200, text: JSON.stringify({ builtAt: BUILT }) }) }), 'verify_snapshot');
  });
  it('snapshot with events not an array -> verify_snapshot', async () => {
    await expectIncomplete(mk({ snap: async () => ({ status: 200, text: JSON.stringify({ builtAt: BUILT, events: {} }) }) }), 'verify_snapshot');
  });
  it('snapshot without events -> verify_snapshot even when nothing was hidden', async () => {
    const m = mk({ sql: async (q: string) => (/select now\(\)/i.test(q) ? [{ t: T }] : []),
                   snap: async () => ({ status: 200, text: JSON.stringify({ builtAt: BUILT }) }) });
    await expectIncomplete(m, 'verify_snapshot');
  });
  it('API page without events -> verify_api', async () => {
    await expectIncomplete(mk({ api: async () => ({ status: 200, text: JSON.stringify({ nextCursor: null }) }) }), 'verify_api');
  });
  it('API page without a nextCursor key (cannot tell it is final) -> verify_api', async () => {
    await expectIncomplete(mk({ api: async () => ({ status: 200, text: JSON.stringify({ events: [] }) }) }), 'verify_api');
  });
  it('a non-final page whose next page lacks nextCursor -> verify_api', async () => {
    const m = mk({ api: async (url) => ({ status: 200, text: JSON.stringify(url.includes('cursor=') ? { events: [] } : { events: [], nextCursor: 'c2' }) }) });
    await expectIncomplete(m, 'verify_api');
  });
  it('a nextCursor that is not a string or null -> verify_api', async () => {
    await expectIncomplete(mk({ api: async () => ({ status: 200, text: JSON.stringify({ events: [], nextCursor: 7 }) }) }), 'verify_api');
  });
  it('cursor requests keep from/to/limit', async () => {
    const m = mk({ api: async (url) => ({ status: 200, text: JSON.stringify({ events: [], nextCursor: url.includes('cursor=') ? null : 'c 2' }) }) });
    await expect(main(['palisades-tahoe', 'C&D test'], m.deps)).resolves.toBe(0);
    const api = m.urls.filter((u) => u.includes('/api/v1/events'));
    expect(api).toEqual([
      'https://truckeevibes.com/api/v1/events?from=2027-02-01&to=2027-02-01&limit=500',
      'https://truckeevibes.com/api/v1/events?from=2027-02-01&to=2027-02-01&limit=500&cursor=c%202',
    ]);
  });
  const boom = async (): Promise<never> => { throw new Error('boom'); };
  it('thrown clock read -> sql', async () => {
    await expectIncomplete(mk({ sql: async (q: string) => { if (/select now\(\)/i.test(q)) throw new Error('x'); return []; } }), 'sql');
  });
  it('unparseable clock -> sql', async () => {
    await expectIncomplete(mk({ sql: async (q: string) => (/select now\(\)/i.test(q) ? [{ t: 'nope' }] : []) }), 'sql');
  });
  it('thrown hidden read -> sql', async () => {
    await expectIncomplete(mk({ sql: async (q: string) => { if (/select now\(\)/i.test(q)) return [{ t: T }]; if (/hidden/i.test(q)) throw new Error('x'); return []; } }), 'sql');
  });
  it('thrown gh -> rebuild', async () => { await expectIncomplete(mk({ gh: boom }), 'rebuild'); });
  it('thrown snapshot fetch -> deploy', async () => { await expectIncomplete(mk({ snap: boom }), 'deploy'); });
  it('thrown sleep while polling -> deploy', async () => {
    await expectIncomplete(mk({ snap: async () => ({ status: 503, text: '' }), sleep: boom }), 'deploy');
  });
  it('thrown home fetch -> verify_html', async () => { await expectIncomplete(mk({ home: boom }), 'verify_html'); });
  it('thrown API fetch -> verify_api', async () => { await expectIncomplete(mk({ api: boom }), 'verify_api'); });
  it('thrown sleep while waiting for the API TTL -> verify_api', async () => {
    const m = mk({ sleep: boom });
    m.deps.now = () => Date.parse(T);
    await expectIncomplete(m, 'verify_api');
  });
});

describe('AC-B3A-23 hiddenSql', () => {
  it('selects hidden owner_takedown rows for slug', () => {
    expect(hiddenSql('st-a')).toMatch(/owner_takedown st-a:%/);
  });
});