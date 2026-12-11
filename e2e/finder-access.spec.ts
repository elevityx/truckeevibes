import { expect, test, type Page } from '@playwright/test';

const fixtureDate = new Date('2026-10-15T15:00:00Z');

async function ready(page: Page, path: string) {
  await page.clock.install({ time: fixtureDate });
  await navigate(page, path);
}

async function navigate(page: Page, path: string) {
  await page.goto(path);
  await page.locator('.lp[data-hydrated="1"]').waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
}

test('desktop Today toggles without moving results or duplicating the date label', async ({ page }, info) => {
  test.skip(!info.project.name.startsWith('desktop'), 'desktop presets');
  await ready(page, '/music/');
  const finder = page.getByRole('region', { name: 'Find an event' });
  const today = finder.getByRole('button', { name: /^Today(?:\s|$)/ });
  const active = finder.getByRole('group', { name: 'Active filters' });
  const boundary = page.locator('.cols');
  await expect(today).toHaveAttribute('aria-pressed', 'false');
  await expect(finder.getByRole('button', { name: 'Filters', exact: true })).toHaveCount(0);
  const y = (await boundary.boundingBox())!.y;
  await today.press('Enter');
  await expect(today).toHaveAttribute('aria-pressed', 'true');
  await expect(today).toBeFocused();
  await expect(page).toHaveURL(/\/music\/\?when=today$/);
  await expect(active).toHaveCount(0);
  expect((await boundary.boundingBox())!.y).toBe(y);
  await today.press('Space');
  await expect(today).toHaveAttribute('aria-pressed', 'false');
  await expect(today).toBeFocused();
  await expect(page).toHaveURL(/\/music\/$/);
  expect((await boundary.boundingBox())!.y).toBe(y);
});

test('desktop date presets preserve unrelated filters and leave shared dates individually removable', async ({ page }, info) => {
  test.skip(!info.project.name.startsWith('desktop'), 'desktop presets');
  await ready(page, '/?free=1&when=tomorrow&utm_source=fixture#dates');
  const finder = page.getByRole('region', { name: 'Find an event' });
  const tomorrow = finder.getByRole('button', { name: 'Remove Tomorrow filter' });
  const free = finder.getByRole('button', { name: 'Remove Free only filter' });
  await expect(tomorrow).toBeVisible();
  await tomorrow.press('Enter');
  await expect(free).toBeFocused();
  const today = finder.getByRole('button', { name: /^Today(?:\s|$)/ });
  const y = (await page.locator('.cols').boundingBox())!.y;
  await today.press('Enter');
  await expect(today).toHaveAttribute('aria-pressed', 'true');
  await expect(free).toBeVisible();
  await expect(finder.getByRole('button', { name: 'Remove Today filter' })).toHaveCount(0);
  expect((await page.locator('.cols').boundingBox())!.y).toBe(y);
  await free.press('Enter');
  await expect(finder.getByRole('searchbox')).toBeFocused();
  await expect(page).toHaveURL(/\?utm_source=fixture&when=today#dates$/);
  await navigate(page, '/?when=date:2026-10-17');
  await expect(finder.getByRole('button', { name: 'Remove Sat Oct 17 filter' })).toBeVisible();
});

for (const width of [320, 390, 768]) {
  test(`Filters is in the initial viewport and restores focus at ${width}px`, async ({ page }, info) => {
    test.skip(!['phone-light', 'phone-webkit-light'].includes(info.project.name), 'verify Chromium and WebKit');
    const height = width === 320 ? 568 : 844;
    await page.setViewportSize({ width, height });
    await ready(page, '/');
    const finder = page.getByRole('region', { name: 'Find an event' });
    const filters = finder.getByRole('button', { name: 'Filters', exact: true });
    const rect = (await filters.boundingBox())!;
    expect(rect.width).toBeGreaterThanOrEqual(44);
    expect(rect.height).toBeGreaterThanOrEqual(44);
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(width);
    expect(rect.y + rect.height).toBeLessThanOrEqual(height);
    expect(await page.evaluate(() => scrollY)).toBe(0);
    if (width < 760) {
      const when = finder.getByRole('button', { name: 'When', exact: true });
      await expect(when).toHaveAttribute('aria-expanded', 'false');
      const whenRect = (await when.boundingBox())!;
      const field = (await finder.locator('.srow-p .search').boundingBox())!;
      expect(rect.y).toBe(whenRect.y);
      expect(field.width).toBeGreaterThanOrEqual(rect.width + whenRect.width);
    }
    await filters.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Filters' });
    await expect(dialog.getByRole('button', { name: 'Area' })).toHaveAttribute('aria-expanded', 'true');
    await expect(dialog.getByRole('button', { name: 'Kind' })).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(filters).toBeFocused();
  });
}

test('phone keeps a removable preset and offers Filters even on a fixed date route', async ({ page }, info) => {
  test.skip(!['phone-light', 'phone-webkit-light'].includes(info.project.name), 'verify Chromium and WebKit');
  await ready(page, '/?when=today');
  const finder = page.getByRole('region', { name: 'Find an event' });
  await expect(finder.getByRole('button', { name: 'Remove Today filter' })).toBeVisible();
  await navigate(page, '/this-weekend/');
  await expect(finder.getByRole('button', { name: 'When', exact: true })).toHaveCount(0);
  const filters = finder.getByRole('button', { name: 'Filters', exact: true });
  await filters.click();
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  await expect(dialog.getByRole('button', { name: 'Kind' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close filters' }).click();
  await expect(filters).toBeFocused();
  await expect(page).toHaveURL(/\/this-weekend\/$/);
});

test('closing filters restores the finder trigger if the floating trigger disappeared', async ({ page }, info) => {
  test.skip(!['phone-light', 'phone-webkit-light'].includes(info.project.name), 'phone controls');
  await ready(page, '/');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const floating = page.locator('button.fbtn');
  await floating.click();
  const sheet = page.getByRole('dialog', { name: 'Filters' });
  await sheet.getByRole('button', { name: 'Options', exact: true }).click();
  await sheet.getByRole('switch', { name: 'Free events only' }).click();
  await expect(floating).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Show 0 events' }).click();
  const finder = page.getByRole('region', { name: 'Find an event' });
  await expect(finder.getByRole('button', { name: 'Filters', exact: true })).toBeFocused();
});
