// Invoked by the owner password setter. Nothing persists the credential or sends it to another origin.
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
let input = '';
for await (const chunk of process.stdin) input += chunk;
const { user, password } = JSON.parse(input);
const origin = 'https://staging.truckeevibes.com';
const browser = await chromium.launch();
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 390 ? 844 : 900 }, isMobile: width === 390,
      httpCredentials: { origin, username: user, password }, timezoneId:'America/Los_Angeles',
    });
    const res = await page.goto(origin + '/sources/', { waitUntil: 'domcontentloaded' });
    assert.equal(res.status(), 200);
    const source = page.locator('.srows li').filter({has:page.locator('.status')}).first();
    const dimensions = await source.evaluate(row => {
      const name = row.querySelector('a').getBoundingClientRect();
      const status = row.querySelector('.status').getBoundingClientRect();
      return { nameWidth:name.width, below:status.top >= name.bottom - 1, width:document.documentElement.scrollWidth };
    });
    assert.equal(dimensions.width, width);
    assert(dimensions.nameWidth > 100);
    assert.equal(dimensions.below, width < 600);
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-hydrated="1"]').first().waitFor();
    const row = page.locator('a.drow').first();
    await row.waitFor(); await row.focus(); await row.scrollIntoViewIfNeeded();
    const scroll = await page.evaluate(() => scrollY);
    await row.press('Enter');
    const sheet = page.getByRole('dialog',{name:'Event details'});
    await sheet.getByRole('button',{name:'Back to results'}).waitFor();
    await page.goBack();
    await sheet.waitFor({state:'hidden'});
    assert(await row.evaluate(el=>el===document.activeElement));
    assert(Math.abs(await page.evaluate(()=>scrollY)-scroll)<3);
    await page.goForward();
    await sheet.getByRole('button',{name:'Back to results'}).click();
    await sheet.waitFor({state:'hidden'});
    console.log('Verified authenticated calendar Back, Forward, return button and Sources layout at '+width+'px.');
    await page.close();
  }
} finally { await browser.close(); }
