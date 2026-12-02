import { REGION_TZ } from '@/lib/filters/predicates';
import { localDate, monthDay, weekdayName } from '@/lib/time/pacific';
import type { NlNextSends } from '@/lib/data/newsletter';

const TZ = REGION_TZ;

/** Success copy from public_nl_next_sends (AC-N1-44). */
export function formatFirstSend(sends: NlNextSends): string {
  const w = sends.weekly;
  if (!w) {
    return 'Your first picks arrive this Sunday evening.';
  }
  const ms = Date.parse(w);
  if (Number.isNaN(ms)) {
    return 'Your first picks arrive this Sunday evening.';
  }
  const ymd = localDate(ms, TZ);
  return `Your first picks arrive ${weekdayName(ymd)}, ${monthDay(ymd)} at 6 pm.`;
}