// AC-N1-47 (replaced, spec §16.16): Cloudflare Web Analytics on /newsletter/* must not see #c= / #t= fragments.
import { expect, test, type Page, type Route } from '@playwright/test';

const BASE = 'http://127.0.0.1:4173';

const BEACON_SCRIPT =
  '<script>(function(){window.__beaconSaw={href:location.href,hash:location.hash};})();</script>';

/** Injects a beacon before `</body>` on HTML document responses, like Cloudflare for Accept: text/html. */
async function routeNewsletterHtmlWithBeacon(page: Page, pathGlob: string) {
  await page.route(pathGlob, async (route: Route) => {
    const req = route.request();
    const method = req.method();
    if (method !== 'GET' && method !== 'HEAD') {
      await route.continue();
      return;
    }
    const accept = req.headers().accept ?? '';
    if (!accept.includes('text/html')) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const ct = response.headers()['content-type'] ?? '';
    if (!ct.includes('text/html')) {
      await route.fulfill({ response });
      return;
    }
    let body = await response.text();
    if (!body.includes('__beaconSaw')) {
      body = body.replace(/<\/body>/i, `${BEACON_SCRIPT}</body>`);
    }
    const headers = { ...response.headers() };
    delete headers['content-encoding'];
    delete headers['content-length'];
    await route.fulfill({ status: response.status(), headers, contentType: 'text/html; charset=utf-8', body });
  });
}

const cases = [
  { slug: 'manage', hash: '#t=abc', cred: 't=abc' },
  { slug: 'confirm', hash: '#c=confirm1', cred: 'c=confirm1' },
  { slug: 'unsubscribed', hash: '#t=unsub1', cred: 't=unsub1' },
] as const;

for (const { slug, hash, cred } of cases) {
  test(`AC-N1-47 §16.16: simulated beacon on /newsletter/${slug}/ sees no credential in the URL`, async ({ page }) => {
    await routeNewsletterHtmlWithBeacon(page, `**/newsletter/${slug}/**`);
    await page.goto(`${BASE}/newsletter/${slug}/${hash}`);
    const saw = await page.evaluate(
      () => (window as unknown as { __beaconSaw?: { href: string; hash: string } }).__beaconSaw,
    );
    expect(saw, 'beacon script should run at end of body').toBeDefined();
    expect(saw!.hash).toBe('');
    expect(saw!.href).not.toMatch(/#/);
    expect(await page.evaluate(() => sessionStorage.getItem('nl:cred'))).toBe(cred);
  });
}