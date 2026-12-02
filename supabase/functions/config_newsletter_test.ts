// AC-N1-40 verify_jwt = false for newsletter Edge Functions.
import { assertEquals } from '@std/assert';

const NAMES = ['newsletter-subscribe', 'newsletter-manage', 'newsletter-events', 'newsletter-send'] as const;

Deno.test('AC-N1-40 config.toml has verify_jwt false for each newsletter function', async () => {
  const text = await Deno.readTextFile(new URL('../config.toml', import.meta.url));
  for (const name of NAMES) {
    const block = text.match(new RegExp(`\\[functions\\.${name.replace('.', '\\.')}\\][\\s\\S]*?(?=\\n\\[|$)`));
    assertEquals(block !== null, true, `missing [functions.${name}]`);
    assertEquals(/verify_jwt\s*=\s*false/.test(block![0]), true, name);
  }
});