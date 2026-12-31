import { localDate, tzOf } from './common';
// Events Manager (WordPress) site-wide export (spec S1.9 icsEventsmanager, A2): one conditional GET of `config.icsUrl`.
import type { Adapter, AdapterCtx, AdapterResult, SourceEvent } from '../types';
import { fetchIcsFeed, icsCoverage } from './feeds';
import { unreadableRows } from './calendarWindow';

// The Events Calendar puts the event/occurrence ID before its mutable start and end
// timestamps. Keep RFC 5545 recurrence identities and other publishers' UIDs intact.
function tribeListItem(item: SourceEvent, host: string): SourceEvent {
  const m = /^(\d+)-\d+-\d+@([^#]+)#$/.exec(item.externalKey);
  if (!m || item.seriesUid || m[2].toLowerCase() !== host) return item;
  const path = item.url && URL.parse(item.url)?.pathname;
  const slot = path && /\/(\d{4}-\d{2}-\d{2}(?:\/[1-9]\d*)?)\/?$/.exec(path);
  return { ...item, externalKey: slot ? m[1] + '/' + slot[1] : m[1] };
}

export const adapter: Adapter = {
  family: 'ics_eventsmanager',
  version: 'ics_eventsmanager.4',
  async fetch(ctx: AdapterCtx): Promise<AdapterResult> {
    const icsUrl = ctx.source.config.icsUrl;
    if (typeof icsUrl !== 'string' || !icsUrl) throw new Error('config_icsUrl_required');
    // Safe only because a tribe_list read covers no dates (below): an empty one can never retire an event.
    const tribeList = ctx.source.config.icsFormat === 'tribe_list';
    const r = await fetchIcsFeed(ctx, icsUrl, { conditional: true, emptyBodyIsEmpty: tribeList });
    if (!r.ok) return r.result;
    const { res, parsed, hash } = r;
    const tz = tzOf(ctx.source.config);
    const today = localDate(ctx.now, tz);
    const scope: Partial<AdapterResult> = icsCoverage(today, parsed);
    if (tribeList) {
      const host = new URL(icsUrl).hostname;
      const active = parsed.items.filter(item => {
        if (item.allDay) return !!item.endDate && item.endDate > today;
        if (item.endsAt) return Date.parse(item.endsAt) > ctx.now.getTime();
        return !!item.startsAt && localDate(new Date(item.startsAt), tz) >= today;
      });
      const items = active.map(i => tribeListItem(i, host));
      const seen = new Set<string>(), ambiguous = new Set<string>();
      for (const i of items) {
        if (seen.has(i.externalKey)) ambiguous.add(i.externalKey);
        seen.add(i.externalKey);
      }
      // The organizer exports a list view and may omit other announced dates.
      return { status: 'ok', items: items.filter(i => !ambiguous.has(i.externalKey)), httpStatus: res.status,
        coveredFrom: today, coveredUntil: today,
        ...(scope.errorCode || ambiguous.size ? unreadableRows({ errorDetail: scope.errorDetail ?? 'ambiguous_id' }, today) : {}),
        contentHash: hash };
    }
    return {
      items: parsed.items, status: 'ok', httpStatus: res.status, contentHash: hash,
      ...scope,
      etag: res.headers.get('etag') ?? undefined, lastModified: res.headers.get('last-modified') ?? undefined,
    };
  },
};
