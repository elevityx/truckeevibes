// verify_jwt = false for organizer submission Edge Functions.
import { assertEquals } from '@std/assert';

const NAMES = [
  'organizer-submit',
  'organizer-submit-finalize',
  'submission-notify',
  'submission-storage-clean',
  'admin-submission-media',
  'admin-submission-decide',
] as const;

Deno.test('config.toml has verify_jwt false for each submission function', async () => {
  const text = await Deno.readTextFile(new URL('../config.toml', import.meta.url));
  for (const name of NAMES) {
    const block = text.match(new RegExp(`\\[functions\\.${name.replace(/-/g, '\\-')}\\][\\s\\S]*?(?=\\n\\[|$)`));
    assertEquals(block !== null, true, `missing [functions.${name}]`);
    assertEquals(/verify_jwt\s*=\s*false/.test(block![0]), true, name);
  }
});