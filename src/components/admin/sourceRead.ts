// #288: human-readable last read attempt and run outcome labels for the Sources tab.
import type { SourceRun } from '@/lib/data/adminQueue';
import { dayLabel, localTime } from '@/lib/time/pacific';
import { ago } from './format';

const PT = 'America/Los_Angeles';

const STATUS_LABELS: Record<string, string> = {
  ok: 'Succeeded',
  partial: 'Partial read',
  not_modified: 'Unchanged',
  robots_blocked: 'Blocked by source rules',
  http_error: 'Could not fetch calendar',
  parse_error: 'Could not read calendar format',
  anomaly: 'Unusual result',
  skipped: 'Skipped',
};

export function runStatusLabel(status: string, errorCode: string | null): string {
  const label = STATUS_LABELS[status] ?? 'Unknown';
  return errorCode ? `${label} (${errorCode})` : label;
}

/** Item counts for ok/partial runs only; omits zero "new" / "changed". */
export function runCounts(run: SourceRun): string {
  if (run.status !== 'ok' && run.status !== 'partial') return '';
  const parts = [`${run.found} found`];
  if (run.new > 0) parts.push(`${run.new} new to the feed`);
  if (run.changed > 0) parts.push(`${run.changed} changed`);
  return parts.join(', ');
}

/** Outcome label and optional counts — shared by the Last read line and Run now done. */
export function runOutcomeSummary(run: SourceRun): string {
  const label = runStatusLabel(run.status, run.errorCode);
  const counts = runCounts(run);
  return counts ? `${label} · ${counts}` : label;
}

function attemptAt(iso: string): string {
  return `${dayLabel(iso, PT)} ${localTime(Date.parse(iso), PT)}`;
}

export function lastReadLine(last: SourceRun | undefined): string {
  if (!last) return 'Last read · No read recorded';
  return `Last read · ${attemptAt(last.finishedAt)} · ${runOutcomeSummary(last)}`;
}

export function lastSuccessLine(lastSuccessAt: string | null, nowMs: number): string {
  return `Last success · ${ago(lastSuccessAt, nowMs)}`;
}