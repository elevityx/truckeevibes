import { assertEquals } from '@std/assert';
import { honeypotTripped, parseIntake } from './submissionValidate.ts';

const BASE = {
  client_request_id: '11111111-1111-4111-8111-111111111111',
  turnstile_token: 'tok',
  kind: 'event' as const,
  title: 'Test Event',
  organizer: 'Org',
  contact_email: 'a@example.test',
};

Deno.test('parseIntake requires uuid client_request_id', () => {
  assertEquals(parseIntake(JSON.stringify({ ...BASE, client_request_id: 'nope' })), null);
  const ok = parseIntake(JSON.stringify(BASE));
  assertEquals(ok?.kind, 'event');
});

Deno.test('honeypotTripped when website is non-empty', () => {
  const b = parseIntake(JSON.stringify({ ...BASE, website: 'http://spam.test' }));
  assertEquals(b !== null && honeypotTripped(b), true);
});

Deno.test('upload refresh also requires a Turnstile token', () => {
  const raw = { ...BASE, turnstile_token: '', refresh_uploads: true };
  const b = parseIntake(JSON.stringify(raw));
  assertEquals(b, null);
});