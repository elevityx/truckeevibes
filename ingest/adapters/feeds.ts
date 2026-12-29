// Shared feed fetch for the ICS variants: one GET, status handling, parse.
import type { AdapterCtx, AdapterResult } from '../types';
import type { FetchOut } from '../core/politeFetch';
import { challengeOf } from '../core/responseHint';
import { inventoryCoverage } from './calendarWindow';
import { decodeUtf8, sha256Hex, tzOf } from './common';
import { parseIcs, type IcsResult } from './ics';

export type FeedOutcome = { ok: false; result: AdapterResult } | { ok: true; res: FetchOut; parsed: IcsResult; hash: string };

/**
 * `emptyBodyIsEmpty`: for The Events Calendar's list export only. With no upcoming events the plugin ends the request before writing
 * anything, headers included (`do_ical_template`), so its empty calendar is a 200 with zero bytes. Only exactly that counts, from the
 * address we asked for and with no challenge header; a page, a captcha, whitespace or a cut-off file stays `invalid_ics`.
 */
export async function fetchIcsFeed(ctx: AdapterCtx, url: string, o: { conditional?: boolean; eventUrl?: string; emptyBodyIsEmpty?: boolean } = {}): Promise<FeedOutcome> {
  const res = await ctx.fetch(url, { kind: 'feed', conditional: o.conditional });
  if (res.notModified) return { ok: false, result: { items: [], status: 'not_modified', httpStatus: res.status } };
  if (res.status !== 200) return { ok: false, result: { items: [], status: 'http_error', httpStatus: res.status } };
  if (o.emptyBodyIsEmpty && res.body.byteLength === 0 && res.finalUrl === new URL(url).href && !challengeOf(res.headers)) {
    return { ok: true, res, parsed: { items: [], dropped: {}, truncated: 0, ruleUids: new Set() }, hash: sha256Hex(res.body) };
  }
  const text = decodeUtf8(res.body).trim();
  if (!/^BEGIN:VCALENDAR(?:\r?\n)/i.test(text) || !/(?:\r?\n)END:VCALENDAR$/i.test(text)) {
    return { ok: false, result: { items: [], status: 'parse_error', errorCode: 'invalid_ics', httpStatus: res.status } };
  }
  let parsed: IcsResult;
  try {
    parsed = parseIcs(text, { now: ctx.now, family: ctx.source.family, tz: tzOf(ctx.source.config), eventUrl: o.eventUrl, allowedHosts: ctx.source.allowed_hosts });
  } catch {
    return { ok: false, result: { items: [], status: 'parse_error', errorCode: 'invalid_ics', httpStatus: res.status } };
  }
  return { ok: true, res, parsed, hash: sha256Hex(res.body) };
}

export function icsCoverage(today: string, parsed: Pick<IcsResult, 'truncated' | 'dropped' | 'ruleUids'>) {
  const reason = parsed.truncated ? 'recurrence_cap' : Object.keys(parsed.dropped)[0];
  const coverage = inventoryCoverage(today, reason);
  if (reason) return coverage;
  if (!parsed.ruleUids.size) return { ...coverage, inventorySeriesComplete: true };
  // Only complete sets are evidence of a missing series. Hash publisher UIDs, which can contain an email address.
  if (parsed.ruleUids.size > 256) return coverage;
  return { ...coverage, inventoryRuleHashes: [...parsed.ruleUids].map(sha256Hex).sort() };
}
