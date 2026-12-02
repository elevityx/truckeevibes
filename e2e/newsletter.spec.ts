// AC-N1-42…43 Playwright checks for newsletter pages (fixture build).
import { expect, test } from '@playwright/test';
import { FRAGMENT_BOOT } from '../src/lib/newsletter/fragmentBoot';

const BASE = 'http://127.0.0.1:4173';

for (const viewport of [{ width: 390, height: 800 }, { width: 1280, height: 900 }]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`newsletter sheet route ${viewport.width}px ${theme}`, async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', 'chromium only');
      await page.setViewportSize(viewport);
      if (theme === 'dark') await page.emulateMedia({ colorScheme: 'dark' });
      await page.route('**/functions/v1/newsletter-subscribe', (route) =>
        route.fulfill({ status: 202, contentType: 'application/json', body: '{"ok":true}' }),
      );
      await page.route('**/rest/v1/rpc/public_nl_enroll_open', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: 'true' }),
      );
      await page.goto(`${BASE}/?nlfixture=1`);
      if (viewport.width === 390) {
        await page.locator('summary[aria-label="Menu"]').click();
        await page.locator('details.menu nav[aria-label="Site menu"]').getByRole('button', { name: 'Get our picks', exact: true }).click();
      } else {
        await page.locator('header .nav-links').getByRole('button', { name: 'Get our picks', exact: true }).click();
      }
      await expect(page.getByRole('dialog', { name: 'Get our picks by email' })).toBeVisible();
      if (viewport.width === 390) {
        expect(await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth)).toBe(true);
      }
    });
  }
}

test('AC-N1-42 fragment clears hash and stores sessionStorage', async ({ page }) => {
  await page.goto(`${BASE}/newsletter/manage/#t=abc`);
  expect(await page.evaluate(() => location.hash)).toBe('');
  expect(await page.evaluate(() => sessionStorage.getItem('nl:cred'))).toBe('t=abc');
});

test('AC-N1-42 exported boot script text', async ({ page }) => {
  await page.goto(`${BASE}/newsletter/confirm/`);
  const first = await page.evaluate(() => document.querySelector('#nl-fragment-boot')?.textContent?.trim() ?? '');
  expect(first).toBe(FRAGMENT_BOOT);
});