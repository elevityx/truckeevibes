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

test.describe('AC-SEO-S4-03 home rows link to event pages', () => {
  test.use({ baseURL: process.env.PW_BASE_URL ?? 'http://127.0.0.1:4173' });

  async function ready(page: import('@playwright/test').Page) {
    await page.clock.install({ time: new Date('2026-10-15T15:00:00Z') });
    await page.goto('/');
    await page.waitForSelector('.lp[data-hydrated="1"]');
  }

  test('plain click opens the sheet and sets ?event=; Back closes', async ({ page }) => {
    await ready(page);
    const row = page.locator('a.drow').first();
    await row.click();
    await expect(page).toHaveURL(/\?event=[0-9a-f-]+/);
    await expect(page.getByRole('dialog', { name: 'Event details' })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('dialog', { name: 'Event details' })).toHaveCount(0);
  });

  test('modifier click opens the event page in a new tab', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await ready(page);
    const row = page.locator('a.drow').first();
    const href = await row.getAttribute('href');
    expect(href).toMatch(/^\/e\//);
    const [popup] = await Promise.all([
      context.waitForEvent('page'),
      row.click({ modifiers: ['ControlOrMeta'] }),
    ]);
    await expect(popup).toHaveURL(new RegExp(`${href!.replace(/\//g, '\\/')}$`));
    await context.close();
  });

  test('Open the event page and Share use the /e/ URL', async ({ page, context }, info) => {
    test.skip(info.project.name.includes('webkit'), 'clipboard API differs in WebKit');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await ready(page);
    const row = page.locator('a.drow').first();
    const slug = (await row.getAttribute('href'))!.replace(/^\/e\/|\/$/g, '');
    await row.click();
    await expect(page.getByRole('dialog', { name: 'Event details' })).toBeVisible();
    const open = page.getByRole('link', { name: /Open the event page/i });
    await expect(open).toHaveAttribute('href', `/e/${slug}/`);
    await open.click();
    await expect(page).toHaveURL(new RegExp(`/e/${slug}/$`));
    await page.goBack();
    await ready(page);
    await row.click();
    await page.getByRole('button', { name: 'Share' }).click();
    await expect(page.getByText('Link copied')).toBeVisible();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text).toBe(`https://truckeevibes.com/e/${slug}/`);
  });
});

test.describe('AC-SEO-S4-04 ?e= slug bootstrap', () => {
  test.use({ baseURL: process.env.PW_BASE_URL ?? 'http://127.0.0.1:4173' });

  test('valid slug with utm replaces location', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-10-15T15:00:00Z') });
    await page.goto('/?e=example-event-05&utm_source=newsletter&x=1');
    await expect(page).toHaveURL('/e/example-event-05/?utm_source=newsletter');
    await page.goBack();
    await expect(page).not.toHaveURL(/\?e=/);
  });

  test('bad slug stays on home', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-10-15T15:00:00Z') });
    await page.goto('/?e=Bad%20Slug');
    await page.waitForSelector('.lp[data-hydrated="1"]');
    expect(new URL(page.url()).pathname).toBe('/');
    expect(page.url()).not.toMatch(/\/e\//);
  });
});