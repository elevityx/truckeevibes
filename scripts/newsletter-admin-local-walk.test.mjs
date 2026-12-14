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

  it('attaches a send only to an issue id this run inserted, and cleanup leaves a conflicting fixed code alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nladm-walk-own-'));
    const foreign = 'W-2098-12-07';
    try {
      const conflictFile = join(dir, 'conflict.json');
      const conflictQueries = [];
      await runSeedWithLedger({
        async query(sql, params) {
          conflictQueries.push({ sql, params });
          if (sql.includes('insert into private.nl_issues') && sql.includes(foreign)) return { rows: [], rowCount: 0 };
          if (sql.includes('insert into private.nl_issues') && sql.includes('W-2020-06-01')) {
            return { rows: [{ id: '11111111-1111-4111-8111-111111111111', code: 'W-2020-06-01' }], rowCount: 1 };
          }
          if (sql.includes('insert into private.nl_issues') && sql.includes('W-2098-06-09')) {
            return { rows: [{ id: '22222222-2222-4222-8222-222222222222', code: 'W-2098-06-09' }], rowCount: 1 };
          }
          if (sql.includes('from private.nl_sends') || sql.includes('insert into private.nl_sends')) {
            return { rows: [{ id: 'older-send-on-foreign-issue' }], rowCount: 1 };
          }
          return { rows: [], rowCount: 1 };
        },
      }, { stamp: '20990101000000c0de', ledgerFile: conflictFile, staffFn: async () => {} });
      const conflictLedger = JSON.parse(readFileSync(conflictFile, 'utf8'));
      expect(conflictLedger.codes ?? []).not.toContain(foreign);
      expect(conflictLedger.issueIds ?? []).not.toContain('older-send-on-foreign-issue');
      expect(conflictQueries.some((q) => q.sql.includes('nl_sends') && (q.sql.includes(foreign) || JSON.stringify(q.params ?? []).includes(foreign)))).toBe(false);
      expect(conflictQueries.some((q) => JSON.stringify(q.params ?? []).includes('older-send-on-foreign-issue'))).toBe(false);
      const conflictClean = [];
      await forgetWalk({
        async query(sql, params) {
          conflictClean.push({ sql, params });
          return { rows: [], rowCount: 0 };
        },
      }, conflictLedger);
      expect(conflictClean.some((q) => JSON.stringify(q.params ?? []).includes(foreign))).toBe(false);

      const ownedFile = join(dir, 'owned.json');
      const ownedQueries = [];
      await runSeedWithLedger({
        async query(sql, params) {
          ownedQueries.push({ sql, params });
          if (sql.includes('insert into private.nl_issues') && sql.includes(foreign)) {
            return { rows: [{ id: '33333333-3333-4333-8333-333333333333', code: foreign }], rowCount: 1 };
          }
          if (sql.includes('insert into private.nl_issues')) return { rows: [], rowCount: 0 };
          if (sql.includes('insert into private.nl_sends')) return { rows: [{ id: '44444444-4444-4444-8444-444444444444' }], rowCount: 1 };
          if (sql.includes('from private.nl_sends')) return { rows: [{ id: 'older-send-on-foreign-issue' }], rowCount: 1 };
          return { rows: [], rowCount: 1 };
        },
      }, { stamp: '20990101000000c0df', ledgerFile: ownedFile, staffFn: async () => {} });
      const owned = JSON.parse(readFileSync(ownedFile, 'utf8'));
      expect(owned.issueIds).toEqual(['33333333-3333-4333-8333-333333333333']);
      expect(owned.sendIds).toEqual(['44444444-4444-4444-8444-444444444444']);
      const sendInsert = ownedQueries.find((q) => q.sql.includes('insert into private.nl_sends'));
      expect(sendInsert?.params?.[0]).toBe('33333333-3333-4333-8333-333333333333');
      const provider = ownedQueries.find((q) => q.sql.includes('insert into private.nl_provider_events'));
      expect(provider?.params?.[1]).toBe('nl:44444444-4444-4444-8444-444444444444');
      const ownedClean = [];
      await forgetWalk({
        async query(sql, params) {
          ownedClean.push({ sql, params });
          return { rows: [], rowCount: 0 };
        },
      }, owned);
      expect(ownedClean.some((q) => q.sql.includes('delete from private.nl_issues') && JSON.stringify(q.params).includes('33333333-3333-4333-8333-333333333333'))).toBe(true);
      expect(ownedClean.some((q) => q.sql.includes('delete from private.nl_sends') && JSON.stringify(q.params).includes('44444444-4444-4444-8444-444444444444'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
