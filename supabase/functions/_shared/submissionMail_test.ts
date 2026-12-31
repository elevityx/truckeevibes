import { assertEquals } from '@std/assert';
import { renderSubmissionNotify } from './submissionMail.ts';

Deno.test('renderSubmissionNotify escapes HTML and includes contact', () => {
  const m = renderSubmissionNotify({
    submission_id: '00000000-0000-4000-8000-000000000001',
    kind: 'event',
    title: 'Jazz & <br>',
    organizer: 'O',
    contact_email: 'c@example.test',
    summary_lines: ['Area: Truckee'],
  });
  assertEquals(m.subject.includes('Jazz'), true);
  assertEquals(m.html.includes('&lt;br&gt;'), true);
  assertEquals(m.text.includes('c@example.test'), true);
  assertEquals(m.text.includes('Submission id:'), true);
});

Deno.test('F15 a line break in a value cannot fake a line of the staff mail', () => {
  const m = renderSubmissionNotify({
    submission_id: '00000000-0000-4000-8000-000000000001', kind: 'event', title: 'Jazz\nContact: forged@example.test',
    organizer: 'O\u2028Contact: forged@example.test', contact_email: 'c@example.test', summary_lines: ['Hall\r\nContact: forged@example.test'],
  });
  assertEquals(m.text.split(/[\n\u2028]/).filter((l) => l.startsWith('Contact:')), ['Contact: c@example.test']);
  assertEquals(/[\r\n]/.test(m.subject), false);
});
