// SEO S5 (SD7): measures the tallest route-page hero head for each --hero-h range in Chromium and WebKit. Run once by hand after
// `npm run build:fixture`:  npx tsx scripts/measure-hero.mjs [--port 4199]
// Heads: every list head (title + lede, no pick note: route pages have no picks), every area head ("Events in {label}" + intro) and the
// home head (shown on /music/ when the All tile is picked; both hero lines). Each head is laid out in the page's own .hero-stack.is-fixed
// with its min-height lifted, at the NARROWEST width of each range. The value for list.css is the max over both engines, rounded up
// to 4 px. Prints a Markdown table (for the PR) and the CSS lines.
import { resolve } from 'node:path';
import { chromium, webkit } from '@playwright/test';
import { createOutServer } from './serve-out.mjs';
import { AREA_DEFS } from '../src/lib/areas.ts';
import { LISTS } from '../src/lib/lists.ts';

const port = Number(process.argv[process.argv.indexOf('--port') + 1]) || 4199;
const RANGES = [
  { range: '< 375 px', width: 320 },
  { range: '375–759 px', width: 375 },
  { range: '760–1023 px', width: 760 },
  { range: '≥ 1024 px', width: 1024 },
];
const HEADS = [
  ...LISTS.filter((l) => l.slug !== 'all').map((l) => ({ name: l.slug, title: l.title, lede: l.lede })),
  ...AREA_DEFS.map((d) => ({ name: `area:${d.slug}`, title: `Events in ${d.label}`, lede: d.intro })),
];

const server = createOutServer(resolve('out')).listen(port, '127.0.0.1');
const base = `http://127.0.0.1:${port}`;
const results = {};
try {
  for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]]) {
    const browser = await type.launch();
    for (const r of RANGES) {
      const page = await browser.newPage({ viewport: { width: r.width, height: 900 }, colorScheme: 'light' });
      await page.goto(`${base}/music/`);
      await page.waitForSelector('.lp[data-hydrated="1"]');
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      const sw = await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth);
      const lists = await page.evaluate((heads) => {
        const stack = document.querySelector('.hero-stack.is-fixed');
        const h1 = stack.querySelector('h1');
        const lede = stack.querySelector('p.lede');
        stack.style.minHeight = '0px';
        const out = {};
        for (const h of heads) {
          h1.textContent = h.title;
          lede.textContent = h.lede;
          out[h.name] = stack.getBoundingClientRect().height;
        }
        return out;
      }, HEADS);
      // The home head: pick All in place (real proof lines from the fixture counts), with both hero lines.
      const picker = page.getByRole('button', { name: /Browse lists/ });
      if (await picker.isVisible()) await picker.click();
      await page.locator('nav[aria-label="Lists"] a.tile').first().click();
      await page.waitForFunction(() => !document.querySelector('.hero-stack.is-fixed p.lede'));
      const home = await page.evaluate(() => {
        const stack = document.querySelector('.hero-stack.is-fixed');
        const h1 = stack.querySelector('h1');
        stack.style.minHeight = '0px';
        let max = 0;
        for (const t of ['Events in Truckee this week', 'Events in Truckee this weekend']) {
          h1.textContent = t;
          max = Math.max(max, stack.getBoundingClientRect().height);
        }
        return max;
      });
      const all = { ...lists, home };
      const [tallest, h] = Object.entries(all).sort((a, b) => b[1] - a[1])[0];
      results[`${engine}:${r.width}`] = { tallest, h, sw };
      await page.close();
    }
    await browser.close();
  }
} finally {
  server.close();
}

console.log('| Range | Width measured | Chromium tallest | WebKit tallest | --hero-h |');
console.log('|---|---|---|---|---|');
const css = [];
for (const r of RANGES) {
  const c = results[`chromium:${r.width}`];
  const w = results[`webkit:${r.width}`];
  const v = Math.ceil(Math.max(c.h, w.h) / 4) * 4;
  css.push({ ...r, v });
  const cell = (x) => `${x.h.toFixed(1)} px (${x.tallest})${x.sw ? '' : ' ⚠ sideways scroll'}`;
  console.log(`| ${r.range} | ${r.width} px | ${cell(c)} | ${cell(w)} | ${v}px |`);
}
console.log('\n' + css.map((c, i) => (i === 0 ? `.lp{--hero-h:${c.v}px}` : `@media (min-width:${c.width}px){ .lp{--hero-h:${c.v}px} }`)).join('\n'));
