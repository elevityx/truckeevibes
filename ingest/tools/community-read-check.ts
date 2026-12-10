// Single read-only check from the same runner class as scheduled ingest. Emit counts and event-independent codes only.
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { adapters } from '../adapters';
import { validateSourceEvent } from '../core/normalize';
import { applyNotices } from '../core/notices';
import { createPoliteFetch, FetchError } from '../core/politeFetch';
import { refusedRows, type ReportRow } from './classify-report';

const rows: ReportRow[] = JSON.parse(readFileSync(new URL('./community-read-config.json', import.meta.url), 'utf8'));
if (refusedRows(rows, new Date()).length) throw new Error('Source is ineligible.');
for (const row of rows) {
  const source = { ...row, etag: null, last_modified: null, content_hash: null };
  const polite = createPoliteFetch(source, {
    now: Date.now, sleep, fetch: async (url, options) => {
      try {
        const response = await fetch(url, options);
        console.log(row.slug, new URL(String(url)).pathname === '/robots.txt' ? 'robots' : 'calendar', response.status);
        return response;
      } catch (error) {
        const cause = (error as {cause?:{code?:string}}).cause?.code;
        console.log(row.slug, 'request error', cause && /^[A-Z_0-9]{1,40}$/.test(cause) ? cause : 'transport');
        throw error;
      }
    }
  });
  try {
    const result = await adapters[source.family].fetch({ source, now: new Date(), fetch: polite });
    const valid = result.items.map(validateSourceEvent).filter(item => !('invalid' in item));
    console.log(row.slug, 'status', result.status, 'code', result.errorCode ?? '-', 'valid', applyNotices(valid).items.length);
    if (result.status !== 'ok' || !valid.length || result.errorCode) process.exitCode = 1;
  } catch (error) {
    console.log(row.slug, 'status failed', error instanceof FetchError ? error.code : 'reader_error');
    process.exitCode = 1;
  }
}
