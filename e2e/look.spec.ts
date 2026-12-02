import { expect, test, type Page } from '@playwright/test';
export const NOW = new Date('2026-10-15T15:00:00Z'); // same Pacific day as the fixture builtAt 2026-10-15T13:04Z
export async function settle(page: Page, url: string) {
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
test('look smoke: home loads with fonts', async ({ page }) => {
  await settle(page, '/');
  await expect(page.locator('h1')).toBeVisible();
  expect(await page.evaluate(() => document.fonts.status)).toBe('loaded');
});