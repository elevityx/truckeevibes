// Staff notification for new organizer submissions (Spec step 2). Escaped HTML/text only; no attachments; no Reply-To.
const esc = (v: unknown) =>
  String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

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
  const subject = `TruckeeVibes ${kindLabel}: ${row.title}`.slice(0, 180);
  const lines = [
    kindLabel,
    `Title: ${row.title}`,
    `Organizer: ${row.organizer}`,
    `Contact: ${row.contact_email}`,
    ...row.summary_lines,
    `Submission id: ${row.submission_id}`,
    'Review in the TruckeeVibes admin Submissions tab.',
  ];
  const text = lines.join('\n');
  const html = `<pre style="font-family:ui-monospace,monospace;white-space:pre-wrap">${esc(text)}</pre>`;
  return { subject, html, text };
}