// Spec_Food_Drink_S3 AC21 (#192): the Regular nights strip in real browsers (Chromium and WebKit projects), time-switched "Tonight" at each boundary.
// The fixture build points Supabase at serve-out's /__sb stub (default answer []), so page.route supplies the 5-row fixture.
import { expect, test, type Page } from '@playwright/test';

const ROWS = [
  { weekday: 'mon', start_time: '15:00', end_time: '17:00', label: 'Monday Night Glass Special', detail: null, venue: 'Uncorked', town: 'Olympic Valley', area: 'olympic_valley_northstar', host_url: 'https://www.palisadestahoe.com/uncorked' },
  { weekday: 'tue', start_time: null, end_time: null, label: 'Taco Tuesday', detail: null, venue: 'Tacos Jalisco', town: 'Truckee', area: 'truckee', host_url: 'https://authentictacosjalisco.com/x/' },
  { weekday: 'wed', start_time: '15:00', end_time: '17:00', label: 'Wine Wednesday', detail: null, venue: 'Uncorked', town: 'Olympic Valley', area: 'olympic_valley_northstar', host_url: 'https://www.palisadestahoe.com/uncorked' },
  { weekday: 'thu', start_time: null, end_time: null, label: 'Thursday all-night happy hour', detail: null, venue: 'Cottonwood Restaurant', town: 'Truckee', area: 'truckee', host_url: 'https://www.cottonwoodrestaurant.com/happyhour' },
  { weekday: 'sun', start_time: '12:00', end_time: '21:00', label: '$12 Burger Day', detail: null, venue: 'RMU Truckee', town: 'Truckee', area: 'truckee', host_url: 'https://rmumtnculture.com/pages/rmu-truckee' },
];
const RPC = '**/__sb/rest/v1/rpc/list_regular_nights';

async function route(page: Page, delayMs = 0) {
  await page.route(RPC, async (r) => {
    if (delayMs) await new Promise((res) => setTimeout(res, delayMs));
    await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ROWS) });
  });
}
async function open(page: Page, url: string, iso: string) {
  await page.clock.setFixedTime(new Date(iso));
  await page.goto(url);
  await page.waitForSelector('.lp[data-hydrated="1"]');
}
const tonightLabels = (page: Page) => page.locator('.rn-item.is-tonight .rn-label').allTextContents();

test.describe('AC21 Regular nights strip', () => {
  test('Tonight sits on the Monday row at 2026-12-08T07:59Z (Pacific Monday night)', async ({ page }) => {
    await route(page);
    await open(page, '/food-drink/', '2026-12-08T07:59:00Z');
    await expect(page.locator('section.rn')).toBeVisible();
    await expect(page.locator('.rn-item')).toHaveCount(5);
    expect(await tonightLabels(page)).toEqual(['Monday Night Glass Special']);
  });
  test('Tonight is on the Tuesday row one minute later (2026-12-08T08:00Z): UTC midnight is not the boundary', async ({ page }) => {
    await route(page);
    await open(page, '/food-drink/', '2026-12-08T08:00:00Z');
    await expect(page.locator('section.rn')).toBeVisible();
    expect(await tonightLabels(page)).toEqual(['Taco Tuesday']);
  });
  test('Tonight is on the Sunday row at 2027-03-15T06:59Z (just before the DST-start Monday)', async ({ page }) => {
    await route(page);
    await open(page, '/food-drink/', '2027-03-15T06:59:00Z');
    await expect(page.locator('section.rn')).toBeVisible();
    expect(await tonightLabels(page)).toEqual(['$12 Burger Day']);
  });
  test('/ and /music/ show no strip', async ({ page }) => {
    await route(page);
    for (const url of ['/', '/music/']) {
      await open(page, url, '2026-12-08T08:00:00Z');
      await page.waitForTimeout(700);
      await expect(page.locator('section.rn')).toHaveCount(0);
    }
  });
  test('every venue link opens in a new tab safely', async ({ page }) => {
    await route(page);
    await open(page, '/food-drink/', '2026-12-08T08:00:00Z');
    const links = page.locator('a.rn-link');
    await expect(links).toHaveCount(5);
    for (let i = 0; i < 5; i++) {
      await expect(links.nth(i)).toHaveAttribute('target', '_blank');
      await expect(links.nth(i)).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });
  test('no horizontal scroll on phones', async ({ page }, info) => {
    test.skip(!info.project.name.startsWith('phone'), 'phone projects only');
    await route(page);
    await open(page, '/food-drink/', '2026-12-08T08:00:00Z');
    await expect(page.locator('section.rn')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth)).toBe(true);
  });
  test('layout stays put: the tiles and the finder input do not move when the strip renders after a 500 ms RPC', async ({ page }) => {
    await route(page, 500);
    await open(page, '/food-drink/', '2026-12-08T08:00:00Z');
    const tops = () => page.evaluate(() => ({
      tiles: document.querySelector('.tiles-sec')!.getBoundingClientRect().top,
      input: document.querySelector('input[type="search"], input[type="text"], input:not([type])')!.getBoundingClientRect().top,
    }));
    const before = await tops();
    await expect(page.locator('section.rn')).toBeVisible({ timeout: 5000 });
    expect(await tops()).toEqual(before);
  });
});
