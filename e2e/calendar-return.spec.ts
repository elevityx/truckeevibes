import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const NOW = new Date('2026-10-15T15:00:00Z');
const MARKET_ID = '00000000-0000-4000-8000-000000000006';
const FILTERED = '/?when=7d&q=Sunday+Market&utm_source=fixture#calendar';
const marketRow = (page: Page) => page.locator('a.drow[href="/e/example-event-06/"]').first();
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Event details' });

test.beforeEach(async ({ page }, info) => {
  // History and layout run in both engines. Colors are covered by the visual suite.
  test.skip(!['phone-light', 'phone-webkit-light', 'desktop-light', 'desktop-webkit-light'].includes(info.project.name));
  await page.clock.install({ time: NOW });
});

async function visitList(page: Page, path: string) {
  await page.goto(path);
  await page.locator('.lp[data-hydrated="1"]').waitFor();
}

test('Back and Forward traverse one event entry and restore the filtered row and scroll', async ({ page }) => {
  await page.goto('/about/');
  // The fixture refresh replaces the server-rendered rows. Establish the filtered list before measuring navigation.
  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/rpc/list_events') && response.ok());
  await visitList(page, FILTERED);
  await (await refreshed).finished();
  await page.waitForLoadState('networkidle');
  await expect(page.locator('a.drow')).toHaveCount(1);
  const resultUrl = page.url();
  const row = marketRow(page);
  await row.scrollIntoViewIfNeeded();
  await row.focus();
  const before = await page.evaluate(() => ({ y: scrollY, entries: history.length }));
  await row.press('Enter');
  await expect(sheet(page)).toBeVisible();
  await expect(page).toHaveURL(url => url.searchParams.get('event') === MARKET_ID);
  expect(await page.evaluate(() => history.length)).toBe(before.entries + 1);

  await page.goBack();
  await expect(page).toHaveURL(resultUrl);
  await expect(row).toBeFocused();
  await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(before.y, 0);
  await page.goForward();
  await expect(sheet(page)).toBeVisible();

  await sheet(page).getByRole('button', { name: 'Back to results' }).click();
  await expect(page).toHaveURL(resultUrl);
  await expect(row).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(url => url.pathname === '/about/');
});

test('day jumps keep history stable and returning to a shared day restores row focus', async ({ page }) => {
  await visitList(page, '/');
  const jump = page.getByRole('navigation', { name: 'Jump to a day' }).getByRole('link').nth(1);
  const hash = await jump.getAttribute('href');
  if (!hash) throw new Error('Expected day anchor');
  const before = await page.evaluate(() => history.length);
  await jump.click();
  await expect(page.locator(hash)).toBeFocused();
  expect(new URL(page.url()).hash).toBe('');
  expect(await page.evaluate(() => history.length)).toBe(before);

  await visitList(page, '/' + hash);
  const row = page.locator('a.drow').first();
  await row.focus();
  await row.press('Enter');
  await sheet(page).getByRole('button', { name: 'Back to results' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await page.clock.runFor(40);
  await expect(row).toBeFocused();
  expect(new URL(page.url()).hash).toBe(hash);
});


test('browser Back to an anchored heading keeps the selected event row focused', async ({ page }) => {
  await visitList(page, FILTERED);
  await page.locator('.dayh h2').first().evaluate(heading => {
    heading.id = 'shared-fixture-day';
    heading.tabIndex = -1;
    window.history.replaceState(window.history.state, '', '#shared-fixture-day');
  });
  const row = marketRow(page);
  await row.focus();
  await row.press('Enter');
  await expect(sheet(page)).toBeVisible();
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await page.clock.runFor(40);
  await expect(row).toBeFocused();
  await expect(page).toHaveURL(url => url.hash === '#shared-fixture-day');
});

test('direct event dismissal preserves query, campaign and fragment on the calendar', async ({ page }) => {
  await visitList(page, '/?event=' + MARKET_ID + '&q=Sunday+Market&utm_source=fixture#calendar');
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(url =>
    url.pathname === '/' && !url.searchParams.has('event') && url.searchParams.get('q') === 'Sunday Market' &&
    url.searchParams.get('utm_source') === 'fixture' && url.hash === '#calendar');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
});

for (const query of ['Sunday Market', 'unmatched fixture term']) {
  test('opening a row before the search debounce preserves “' + query + '”', async ({ page }) => {
    await visitList(page, '/');
    const row = marketRow(page);
    await expect(row).toBeVisible();
    // Hold the search timer so this models a fast activation even on a busy CI worker.
    await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
    await page.getByRole('searchbox', { name: 'Search events' }).fill(query);
    expect(new URL(page.url()).searchParams.has('q')).toBe(false);
    const opened = await row.evaluate(el => {
      (el as HTMLAnchorElement).click();
      return location.href;
    });
    expect(new URL(opened).searchParams.get('q')).toBe(query);
    await page.clock.resume();
    await expect(sheet(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(url => url.searchParams.get('q') === query && !url.searchParams.has('event'));
    if (query === 'Sunday Market') await expect(row).toBeFocused();
    else await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  });
}

test('Sources names retain their tap target and long status labels fit the viewport', async ({ page }, info) => {
  const sources = readFileSync(join(process.cwd(), 'scripts/fixtures/sources-layout-e2e.json'), 'utf8');
  await page.route('**/__sb/rest/v1/rpc/list_sources_public', route =>
    route.fulfill({ contentType: 'application/json', body: sources }));
  const phone = info.project.name.startsWith('phone');
  for (const width of phone ? [320, 390] : [1440]) {
    await page.setViewportSize({ width, height: phone ? 844 : 900 });
    await page.goto('/sources/');
    for (const name of ['Bar of America', 'Calendar without a homepage']) {
      const row = page.locator('.srcrow').filter({ hasText: name });
      const title = row.locator('a, .srow-name').first();
      await expect(title).toBeVisible();
      if (name === 'Bar of America') await expect(row.locator('.status')).toContainText("Read a few times a week (owner's decision)");
      const layout = await row.evaluate(el => {
        const title = el.querySelector('a, .srow-name')!.getBoundingClientRect();
        const status = el.querySelector('.status')!.getBoundingClientRect();
        return {
          width: title.width, height: title.height, statusBelow: status.top >= title.bottom - 1,
          statusAtRight: status.left >= title.right - 1, pageWidth: document.documentElement.scrollWidth,
        };
      });
      expect(layout.pageWidth).toBe(width);
      expect(layout.height).toBeGreaterThanOrEqual(44);
      expect(layout.width).toBeGreaterThan(150);
      expect(layout.statusBelow).toBe(phone);
      if (!phone) expect(layout.statusAtRight).toBe(true);
    }
  }
});
