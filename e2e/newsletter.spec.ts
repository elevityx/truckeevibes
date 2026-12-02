// AC-N1-42…43 Playwright checks for newsletter pages (fixture build).
import { expect, test } from '@playwright/test';
import { FRAGMENT_BOOT } from '../src/lib/newsletter/fragmentBoot';

const BASE = 'http://127.0.0.1:4173';

async function openSubscribeSheet(page: import('@playwright/test').Page, width: number) {
  if (width === 390) {
    await page.locator('summary[aria-label="Menu"]').click();
    await page.locator('details.menu nav[aria-label="Site menu"]').getByRole('button', { name: 'Get our picks', exact: true }).click();
  } else {
    await page.locator('header .nav-links').getByRole('button', { name: 'Get our picks', exact: true }).click();
  }
}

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
      await page.goto(`${BASE}/`);
      await openSubscribeSheet(page, viewport.width);
      const dialog = page.getByRole('dialog', { name: 'Get our picks by email' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText('Free · email only')).toBeVisible();
      await expect(dialog.getByText('picked by a local')).toBeVisible();
      await expect(dialog.locator('details input[type=checkbox]')).toHaveCount(2);
      if (viewport.width === 390) {
        expect(await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth)).toBe(true);
      }
    });
  }
}

for (const status of [202, 403, 413, 500] as const) {
  test(`AC-N1-43 Check your email after subscribe status ${status}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'chromium only');
    await page.route('**/rest/v1/rpc/public_nl_enroll_open', (route) =>
      route.fulfill({ status: 200, body: 'true' }),
    );
    await page.route('**/functions/v1/newsletter-subscribe', (route) => {
      if (status === 202) return route.fulfill({ status: 202, contentType: 'application/json', body: '{"ok":true}' });
      return route.fulfill({ status, body: status === 413 ? '' : 'err' });
    });
    await page.addInitScript(() => {
      // Stub Turnstile widget: auto-complete
      (window as unknown as { turnstile?: unknown }).turnstile = { render: (_: unknown, o: { callback?: (t: string) => void }) => { o.callback?.('tok'); return 'w'; }, remove: () => {} };
    });
    await page.goto(`${BASE}/`);
    await openSubscribeSheet(page, 1280);
    await page.getByLabel('Your email').fill('you@example.test');
    await page.getByRole('button', { name: 'Subscribe' }).click();
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 15000 });
  });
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

test('AC-N1-42 newsletter response headers', async ({ request }) => {
  const res = await request.get(`${BASE}/newsletter/manage/`);
  expect(res.headers()['cache-control']).toBe('no-store');
  expect(res.headers()['referrer-policy']).toBe('no-referrer');
  expect(res.headers()['x-robots-tag']).toBe('noindex');
});

test('AC-N1-46 hides subscribe when enroll is closed', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'chromium only');
  await page.route('**/rest/v1/rpc/public_nl_enroll_open', (route) =>
    route.fulfill({ status: 200, body: 'false' }),
  );
  await page.goto(`${BASE}/`);
  await expect(page.getByRole('button', { name: 'Get our picks', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Subscribe' })).toHaveCount(0);
});