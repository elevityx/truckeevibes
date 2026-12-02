import { REGION_TZ } from '@/lib/filters/predicates';
import { localDate, monthDay, weekdayName } from '@/lib/time/pacific';
import type { NlEmailPrefs, NlNextSends } from '@/lib/data/newsletter';

const TZ = REGION_TZ;

function formatInstant(iso: string, fallback: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return fallback;
  const ymd = localDate(ms, TZ);
  return `${weekdayName(ymd)}, ${monthDay(ymd)} at 6 pm`;
}

/** Success copy from public_nl_next_sends (AC-N1-44). */
export function formatFirstSend(sends: NlNextSends, intent?: NlEmailPrefs): string {
  const weekly = intent?.weekly ?? true;
  const monthly = intent?.monthly ?? true;
  const w = sends.weekly;
  const m = sends.monthly;
  if (!weekly && monthly) {
    // Monthly-only never falls through to the weekly Sunday copy.
    return m ? `Your first monthly picks arrive ${formatInstant(m, 'soon')}.` : 'Your first picks arrive with the next monthly email.';
  }
  if (!w) {
    return 'Your first picks arrive this Sunday evening.';
  }
  return `Your first picks arrive ${formatInstant(w, 'this Sunday evening')}.`;
}