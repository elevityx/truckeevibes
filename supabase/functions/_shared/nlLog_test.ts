// AC-X-04: nlLog output matches §0 rule 7 / §10 regex; no @, URLs, tokens or header values.
import { assertEquals, assertFalse } from '@std/assert';

const LINE_RE = /^[a-z0-9_]{1,40}( \{("[a-z0-9_]+":[0-9]+,?)*\})?$/;

async function load() {
  const m = await import('./nlLog.ts');
  m.resetCapturedLogs();
  return m;
}

Deno.test('AC-X-04 nlLog lines match the spec regex', async () => {
  const { log, lines } = await load();
  const sink: string[] = [];
  const out = (l: string) => sink.push(l);
  log('subscribe_ok', { n: 1 }, out);
  log('turnstile_fail', undefined, out);
  log('manage_forbidden', { calls: 0 }, out);
  for (const l of sink) assertEquals(LINE_RE.test(l), true, l);
  assertEquals(lines().length, 3);
});

Deno.test('AC-X-04 captured lines never contain @ or URL-like text', async () => {
  const { log, lines } = await load();
  log('events_bad_sig', undefined, () => {});
  for (const l of lines()) {
    assertFalse(l.includes('@'));
    assertFalse(/https?:\/\//.test(l));
  }
});