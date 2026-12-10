// CivicPlus iCalendar per category (spec S1.9 icsCivicplus): `config.base`, `config.catIds`.
import type { Adapter, AdapterCtx, AdapterResult, SourceEvent } from '../types';
import { pageResult, pageFailure, type PageFailure } from './calendarWindow';
import { dedupe, sha256Hex, localDate, tzOf } from './common';
import { fetchIcsFeed } from './feeds';

export const adapter: Adapter = {
  family: 'ics_civicplus',
  version: 'ics_civicplus.2',
  async fetch(ctx: AdapterCtx): Promise<AdapterResult> {
    const { base, catIds } = ctx.source.config as { base?: unknown; catIds?: unknown };
    if (typeof base !== 'string' || !base) throw new Error('config_base_required');
    if (!Array.isArray(catIds) || catIds.some((n) => !Number.isInteger(n))) throw new Error('config_catIds_required');
    const items: SourceEvent[] = [];
    const hashes: string[] = [];
    let failure: PageFailure | undefined;
    for (const id of catIds as number[]) {
      const url = `${base.replace(/\/+$/, '')}/common/modules/iCalendar/iCalendar.aspx?catID=${id}&feed=calendar`;
      try {
        const r = await fetchIcsFeed(ctx, url);
        if (!r.ok) {
          const malformed = r.result.status === 'parse_error';
          failure = { status: malformed ? 'parse_error' : 'http_error', errorCode: malformed ? 'category_parse' : 'category_http', httpStatus: r.result.httpStatus };
          break;
        }
        items.push(...r.parsed.items);
        hashes.push(r.hash);
      } catch (e) {
        failure = pageFailure(e);
        if (!failure) throw e;
        break;
      }
    }
    if (failure) {
      // One category cannot establish that an event in another category disappeared.
      const from = localDate(ctx.now, tzOf(ctx.source.config));
      return { items: dedupe(items), ...pageResult(failure, hashes.length > 0), coveredFrom: from, coveredUntil: from };
    }
    return { items: dedupe(items), status: 'ok', httpStatus: 200, contentHash: sha256Hex(hashes.join('\n')) };
  },
};
