import { openLists } from './finder';
import { expect, test, type Page } from '@playwright/test';

const DESKTOP_SHOT = new Set([
  'desktop-light',
  'desktop-dark',
  'desktop-webkit-light',
  'desktop-webkit-dark',
]);

const PHONE_SHOT = new Set([
  'phone-light',
  'phone-dark',
  'phone-webkit-light',
  'phone-webkit-dark',
  'phone360-light',
  'phone360-dark',
  'phone360-webkit-light',
  'phone360-webkit-dark',
]);

const SHEET_SHOT = new Set([
  'desktop-light',
  'desktop-dark',
  'phone-light',
  'phone-dark',
  'desktop-webkit-light',
  'phone-webkit-light',
]);

const NORESULTS_SHOT = new Set(['desktop-light', 'phone-light']);

export const NOW = new Date('2026-10-15T15:00:00Z'); // same Pacific day as the fixture builtAt 2026-10-15T13:04Z

export async function settle(page: Page, url: string) {
  // The newsletter entry points render only after an async enroll RPC (fixture stub answers true), so whether the
  // "Get our picks by email" banner made it into a shot was a race (CI run 46827247473: phone-closed webkit-dark 3% diff).
  // Pin enrollment closed, as on the live site today, so the brand baselines never depend on newsletter timing.
  await page.route('**/rest/v1/rpc/public_nl_enroll_open', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: 'false' }),
  );
  await page.clock.install({ time: NOW });
  await page.goto(url);
  await page.waitForLoadState('networkidle');
  // Load the count face explicitly (from S3.F): fonts.ready can resolve before a face is first requested.
  await page.evaluate(async () => {
    const fam = getComputedStyle(document.documentElement).getPropertyValue('--font-count').trim();
    // Only the real face: next/font's generated fallback is local('Arial'), absent in the Linux image, and
    // document.fonts.load rejects with NetworkError when any listed face fails.
    const first = fam.split(',')[0]?.trim();
    if (first) await document.fonts.load(`600 25px ${first}`, '0123456789');
    await document.fonts.ready;
  });
  await page.waitForTimeout(250); // post-hydration settle, as visual.spec.ts:41
}

async function listReady(page: Page) {
  await expect(page.locator('.days > .day')).toHaveCount(7, { timeout: 15_000 });
  await expect(page.getByText('26 more through Nov 11')).toBeVisible({ timeout: 15_000 });
}

test('desktop-top', async ({ page }, testInfo) => {
  test.skip(!DESKTOP_SHOT.has(testInfo.project.name), 'desktop snapshot projects only');
  await settle(page, '/');
  await listReady(page);
  await expect(page).toHaveScreenshot('desktop-top.png');
});

test('desktop-music', async ({ page }, testInfo) => {
  test.skip(!DESKTOP_SHOT.has(testInfo.project.name), 'desktop snapshot projects only');
  await settle(page, '/');
  await listReady(page);
  await openLists(page);
  await page.locator('.tiles').getByRole('link', { name: /^Music/ }).click();
  await page.waitForTimeout(250);
  await expect(page).toHaveScreenshot('desktop-music.png');
});

test('desktop-days', async ({ page }, testInfo) => {
  test.skip(!DESKTOP_SHOT.has(testInfo.project.name), 'desktop snapshot projects only');
  await settle(page, '/');
  await listReady(page);
  await page.evaluate(() => document.querySelector('.days')!.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(250);
  await expect(page).toHaveScreenshot('desktop-days.png');
});

test('phone-closed', async ({ page }, testInfo) => {
  test.skip(!PHONE_SHOT.has(testInfo.project.name), 'phone snapshot projects only');
  await settle(page, '/');
  await listReady(page);
  await expect(page).toHaveScreenshot('phone-closed.png');
});

test('phone-open', async ({ page }, testInfo) => {
  test.skip(!PHONE_SHOT.has(testInfo.project.name), 'phone snapshot projects only');
  await settle(page, '/');
  await listReady(page);
  await page.locator('button.whenbtn').click();
  await page.waitForTimeout(250);
  await expect(page).toHaveScreenshot('phone-open.png');
});

test('sheet', async ({ page }, testInfo) => {
  test.skip(!SHEET_SHOT.has(testInfo.project.name), 'sheet snapshot projects only');
  await settle(page, '/?event=00000000-0000-4000-8000-000000000005');
  await listReady(page);
  await page.locator('.sheet.in').waitFor();
  await page.waitForTimeout(350);
  await expect(page).toHaveScreenshot('sheet.png');
});

test('noresults', async ({ page }, testInfo) => {
  test.skip(!NORESULTS_SHOT.has(testInfo.project.name), 'noresults snapshot projects only');
  await settle(page, '/?free=1&when=date:2026-10-17');
  await expect(page.getByRole('heading', { name: /Nothing listed/ })).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveScreenshot('noresults.png');
});