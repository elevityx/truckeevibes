import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  forgetWalk,
  resolveLedgerPath,
  runSeedWithLedger,
  writeSessionExclusive,
} from './newsletter-admin-local-walk.mjs';

describe('local walk session file and cleanup ledger', () => {
  it('creates the session at mode 0600 and refuses an existing path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nladm-walk-'));
    const path = join(dir, 'session.json');
    try {
      writeSessionExclusive(path, '{"access_token":"x"}');
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(() => writeSessionExclusive(path, '{"access_token":"y"}')).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('derives a discoverable cleanup ledger path from --session-out when --ledger is omitted', () => {
    expect(resolveLedgerPath({ sessionOut: '/tmp/walk/session.json', ledgerPath: '' }))
      .toBe('/tmp/walk/session.json.ledger.json');
    expect(resolveLedgerPath({ sessionOut: '/tmp/walk/session.json', ledgerPath: '/tmp/custom.json' }))
      .toBe('/tmp/custom.json');
    expect(() => resolveLedgerPath({ sessionOut: '', ledgerPath: '' })).toThrow(/ledger/i);
  });

  it('reserves the cleanup ledger before the first mutation so cleanup works after an interrupted seed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nladm-walk-int-'));
    const sessionOut = join(dir, 'session.json');
    const ledgerFile = resolveLedgerPath({ sessionOut, ledgerPath: '' });
    const queries = [];
    const fakeDb = {
      async query(sql, params) {
        queries.push({ sql, params });
        if (sql.includes('nl_issues')) throw new Error('interrupted_mid_seed');
        return { rows: [], rowCount: 1 };
      },
    };
    try {
      await expect(runSeedWithLedger(fakeDb, {
        stamp: '20990101000000abcd',
        ledgerFile,
        staffFn: async () => {},
      })).rejects.toThrow('interrupted_mid_seed');
      expect(existsSync(ledgerFile)).toBe(true);
      expect(statSync(ledgerFile).mode & 0o777).toBe(0o600);
      const saved = JSON.parse(readFileSync(ledgerFile, 'utf8'));
      expect(saved.emails).toHaveLength(40);
      expect(saved.staffEmails).toEqual(['na-walk-staff-20990101000000abcd@example.test']);
      expect(saved.budgetOwned).toBe(false);

      const cleanQueries = [];
      const cleanDb = {
        async query(sql, params) {
          cleanQueries.push({ sql, params });
          return { rows: [], rowCount: 0 };
        },
      };
      await forgetWalk(cleanDb, saved);
      expect(cleanQueries.some((q) => q.sql.includes('delete from private.nl_subscribers'))).toBe(true);
      expect(cleanQueries.some((q) => q.sql.includes('delete from private.nl_mail_budget'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records budget ownership only when the insert wins and never deletes a pre-existing budget row on conflict', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nladm-walk-bgt-'));
    try {
      for (const inserted of [false, true]) {
        const ledgerFile = join(dir, `ledger-${inserted}.json`);
        const fakeDb = {
          async query(sql) {
            if (sql.includes('from private.nl_sends')) return { rows: [{ id: 'send-1' }], rowCount: 1 };
            if (sql.includes('insert into private.nl_issues')) return { rows: [{ code: 'W-2098-12-07' }], rowCount: 1 };
            if (sql.includes('insert into private.nl_mail_budget')) {
              return inserted ? { rows: [{ period: '2099-01-01' }], rowCount: 1 } : { rows: [], rowCount: 0 };
            }
            return { rows: [], rowCount: 1 };
          },
        };
        await runSeedWithLedger(fakeDb, {
          stamp: `20990101000000${inserted ? '1111' : '0000'}`,
          ledgerFile,
          staffFn: async () => {},
        });
        const saved = JSON.parse(readFileSync(ledgerFile, 'utf8'));
        expect(saved.budgetOwned).toBe(inserted);
        const cleanQueries = [];
        await forgetWalk({
          async query(sql, params) {
            cleanQueries.push({ sql, params });
            return { rows: [], rowCount: 0 };
          },
        }, saved);
        expect(cleanQueries.some((q) => q.sql.includes('delete from private.nl_mail_budget'))).toBe(inserted);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
