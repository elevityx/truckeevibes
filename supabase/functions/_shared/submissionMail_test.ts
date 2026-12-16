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