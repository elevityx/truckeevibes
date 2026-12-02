// AC-N1-33 confirm mail link; transactional templates (confirm, already, fresh_link).
import { assertEquals, assertStringIncludes } from '@std/assert';

async function load() {
  return await import('./nlEmail.ts');
}

Deno.test('AC-N1-33 renderConfirm includes #c= secret and intent copy', async () => {
  const { renderConfirm } = await load();
  const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const r = renderConfirm({
    masked: 'a•••@example.test',
    secretB64: secret,
    intent: { weekly: true, monthly: true },
    site: 'https://example.test',
  });
  assertEquals(r.subject, 'Confirm your TruckeeVibes picks');
  assertStringIncludes(r.html, `#c=${secret}`);
  assertStringIncludes(r.text, 'Sunday evening');
  assertStringIncludes(r.html, 'Confirm my email');
});

Deno.test('renderAlready and fresh_link variant', async () => {
  const { renderAlready } = await load();
  const r = renderAlready({
    prefsToken: 'v1.prefs.token',
    unsubToken: 'v1.unsub.token',
    site: 'https://example.test',
    fresh: false,
  });
  assertEquals(r.subject, 'Your TruckeeVibes email settings');
  assertStringIncludes(r.html, 'Change what I get');
  const f = renderAlready({ prefsToken: 'p', unsubToken: 'u', site: 'https://example.test', fresh: true });
  assertStringIncludes(f.text, '60 days');
});