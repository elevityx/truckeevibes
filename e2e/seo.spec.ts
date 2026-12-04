import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const SEO = process.env.SEO_BASE ?? 'http://127.0.0.1:4176';

test.describe('AC-SEO-S3-15 redirects and 404', () => {
  test('old slug 301 to survivor', async ({ request }) => {
    const res = await request.get(`${SEO}/e/example-old-name-aa0201/`, { maxRedirects: 0 });
    expect(res.status()).toBe(301);
    expect(res.headers().location).toMatch(/\/e\/example-free-show-aa0001\/$/);
  });

  test('unknown slug serves 404 page', async ({ page }) => {
    const res = await page.goto(`${SEO}/e/never-seen-abc123/`);
    expect(res?.status()).toBe(404);
    await expect(page.locator('meta[name="robots"][content="noindex, nofollow"]')).toBeAttached();
  });
});

test.describe('AC-SEO-S3-16 event page network and actions', () => {
  test('F1 loads without events.json or __sb', async ({ page }) => {
    const bad: string[] = [];
    page.on('request', (r) => {
      const u = r.url();
      if (u.includes('/data/events.json') || u.includes('/__sb/')) bad.push(u);
    });
    await page.goto(`${SEO}/e/example-free-show-aa0001/`);
    expect(bad).toEqual([]);
  });

  // A2-9: every engine. WebKit has no 'clipboard-write' permission, so the clipboard is stubbed (and navigator.share removed, so the
  // copy path runs); the permission grant stays on Chromium only.
  test('share copies event URL', async ({ page, context, browserName }) => {
    if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.addInitScript(() => {
      const w = window as unknown as { __copied: string[] };
      w.__copied = [];
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (t: string) => void w.__copied.push(t) },
        configurable: true,
      });
    });
    await page.goto(`${SEO}/e/example-free-show-aa0001/`);
    await page.getByRole('button', { name: 'Share' }).click();
    await expect(page.getByText('Link copied')).toBeVisible();
    const copied = await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);
    expect(copied).toEqual(['https://truckeevibes.com/e/example-free-show-aa0001/']);
  });

  test('F1 Add to calendar ics UID uses event id', async ({ page }) => {
    await page.goto(`${SEO}/e/example-free-show-aa0001/`);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Add to calendar' }).click(),
    ]);
    const path = await download.path();
    expect(readFileSync(path!, 'utf8')).toMatch(/UID:10000000-0000-4000-8000-000000000001@truckeevibes\.com/);
  });

  test('M4 Add to calendar ics UID uses slug', async ({ page }) => {
    await page.goto(`${SEO}/e/example-market-days-aa0104/`);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Add to calendar' }).click(),
    ]);
    const path = await download.path();
    expect(readFileSync(path!, 'utf8')).toMatch(/UID:example-market-days-aa0104@truckeevibes\.com/);
  });
});