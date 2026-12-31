// Staff notification for new organizer submissions (Spec step 2). Escaped HTML/text only; no attachments; no Reply-To.
const esc = (v: unknown) =>
  String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** One value is one line: a line break inside a value could fake another line of this mail. */
const line = (v: unknown) => String(v ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();

export interface NotifyRow {
  submission_id: string;
  kind: 'event' | 'calendar';
  title: string;
  organizer: string;
  contact_email: string;
  summary_lines: string[];
}

export function renderSubmissionNotify(row: NotifyRow): { subject: string; html: string; text: string } {
  const kindLabel = row.kind === 'calendar' ? 'Calendar suggestion' : 'Event submission';
  const subject = `TruckeeVibes ${kindLabel}: ${line(row.title)}`.slice(0, 180);
  const lines = [
    kindLabel,
    `Title: ${line(row.title)}`,
    `Organizer: ${line(row.organizer)}`,
    `Contact: ${line(row.contact_email)}`,
    ...row.summary_lines.map(line),
    `Submission id: ${row.submission_id}`,
    'Review in the TruckeeVibes admin Submissions tab.',
  ];
  const text = lines.join('\n');
  const html = `<pre style="font-family:ui-monospace,monospace;white-space:pre-wrap">${esc(text)}</pre>`;
  return { subject, html, text };
}