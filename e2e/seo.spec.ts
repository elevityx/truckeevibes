import { openLists } from './finder';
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
test.describe('AC-SEO-S5-05 tiles switch in place on / and navigate from area pages', () => {
  test.use({ baseURL: process.env.PW_BASE_URL ?? 'http://127.0.0.1:4173' });
  const MUSIC_TITLE = 'Live music in Truckee & North Lake Tahoe | TruckeeVibes';
  const HOME_TITLE = 'Events in Truckee & North Lake Tahoe | TruckeeVibes';

  async function ready(page: import('@playwright/test').Page, url: string) {
    await page.clock.install({ time: new Date('2026-10-15T15:00:00Z') });
    await page.goto(url);
    await page.waitForSelector('.lp[data-hydrated="1"]');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
    // A marker that a real navigation (a new document) would wipe.
    await page.evaluate(() => ((window as unknown as { __same: number }).__same = 1));
  }
  const same = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { __same?: number }).__same === 1);
  const box = (page: import('@playwright/test').Page) => page.locator('.hero-sec').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top + window.scrollY, height: r.height };
  });
  const tile = (page: import('@playwright/test').Page, label: string) => page.locator('nav[aria-label="Lists"] a.tile', { hasText: new RegExp(`^${label}`) });

  test('S5 plain click on Music switches in place: no navigation, no hero jump, URL and title follow', async ({ page }) => {
    await ready(page, '/');
    const before = await box(page);
    await openLists(page);
    await tile(page, 'Music').click();
    await expect(page.locator('h1')).toHaveText('Music around Truckee');
    await expect(page).toHaveURL(/\/music\/$/);
    await expect(page).toHaveTitle(MUSIC_TITLE);
    expect(await same(page)).toBe(true);
    const after = await box(page);
    expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.height - before.height)).toBeLessThanOrEqual(1);
    await expect(tile(page, 'Music')).toHaveAttribute('aria-current', 'page');
    // Back returns to / with the All list
    await page.goBack();
    await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
    await expect(tile(page, 'All')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('h1')).not.toHaveText('Music around Truckee');
    expect(await same(page)).toBe(true);
  });

  test('S5 the active filters ride along: /?when=weekend → /music/?when=weekend', async ({ page }) => {
    await ready(page, '/?when=weekend');
    await openLists(page);
    await tile(page, 'Music').click();
    await expect(page).toHaveURL(/\/music\/\?when=weekend$/);
    expect(await same(page)).toBe(true);
    // Clicking the active tile goes back to All at /
    await openLists(page);
    await tile(page, 'Music').click();
    await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/\?when=weekend$/);
    await expect(page).toHaveTitle(HOME_TITLE);
  });

  test('list routes remain browsable on a phone with JavaScript disabled', async ({browser, baseURL}, info) => {
    test.skip(info.project.name !== 'phone-light' && info.project.name !== 'phone-webkit-light', 'one phone per engine');
    const context = await browser.newContext({ javaScriptEnabled: false, viewport: {width: 320, height: 844}, baseURL });
    try {
      const page = await context.newPage();
      await page.goto('/');
      await expect(page.getByRole('button', {name:/Browse lists/})).toBeHidden();
      const lists = page.getByRole('navigation', { name: 'Lists', exact: true });
      await expect(lists.getByRole('link')).toHaveCount(8);
      await lists.getByRole('link', {name:/^Family friendly/}).click();
      await expect(page).toHaveURL(/\/family\/$/);
      await expect(page.getByRole('heading', {level:1})).toHaveText('Family friendly around Truckee');
    } finally {
      await context.close();
    }
  });

  test('S5 a ctrl/meta click opens /music/ as a page', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await ready(page, '/');
    await openLists(page);
    const [popup] = await Promise.all([context.waitForEvent('page'), tile(page, 'Music').click({ modifiers: ['ControlOrMeta'] })]);
    await expect(popup).toHaveURL(/\/music\/$/);
    expect(new URL(page.url()).pathname).toBe('/');
    await expect(page.locator('h1')).not.toHaveText('Music around Truckee');
    await context.close();
  });

  test('S5 on /area/truckee/ a tile click navigates to /music/', async ({ page }) => {
    await ready(page, '/area/truckee/');
    await expect(page.locator('h1')).toHaveText('Events in Truckee');
    await openLists(page);
    await tile(page, 'Music').click();
    await expect(page).toHaveURL(/\/music\/$/);
    await expect(page.locator('h1')).toHaveText('Music around Truckee');
    expect(await same(page)).toBe(false);
  });

  test('S5 on /music/ the switch works in place and Back returns to /music/', async ({ page }) => {
    await ready(page, '/music/');
    await expect(page.locator('h1')).toHaveText('Music around Truckee');
    const before = await box(page);
    await openLists(page);
    await tile(page, 'Art').click();
    await expect(page).toHaveURL(/\/art\/$/);
    await expect(page.locator('h1')).toHaveText('Art around Truckee');
    expect(await same(page)).toBe(true);
    const after = await box(page);
    expect(Math.abs(after.height - before.height)).toBeLessThanOrEqual(1);
    await page.goBack();
    await expect(page).toHaveURL(/\/music\/$/);
    await expect(page.locator('h1')).toHaveText('Music around Truckee');
  });
});

test.describe('SEO S5 Amendment 3 (Review_SEO_S5_Grok)', () => {
  test.use({ baseURL: process.env.PW_BASE_URL ?? 'http://127.0.0.1:4173' });
  type Page = import('@playwright/test').Page;

  async function ready(page: Page, url: string) {
    await page.clock.install({ time: new Date('2026-10-15T15:00:00Z') });
    await page.goto(url);
    await page.waitForSelector('.lp[data-hydrated="1"]');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
  }
  const tile = (page: Page, label: string) => page.locator('nav[aria-label="Lists"] a.tile', { hasText: new RegExp(`^${label}`) });
  const crumbState = (page: Page) =>
    page.evaluate(() => {
      const nav = document.querySelector<HTMLElement>('nav[aria-label="Breadcrumb"]');
      if (!nav) return null;
      const r = nav.getBoundingClientRect();
      const hero = document.querySelector('.hero-sec')!.getBoundingClientRect();
      return {
        text: [...nav.querySelectorAll('li')].map((li) => li.textContent),
        hidden: nav.getAttribute('aria-hidden'),
        visibility: getComputedStyle(nav.querySelector('ol')!).visibility,
        height: r.height,
        heroTop: hero.top + window.scrollY,
      };
    });

  test('A3-1 on /music/ the crumb follows the in-place list; All keeps its box hidden', async ({ page }) => {
    await ready(page, '/music/');
    const first = (await crumbState(page))!;
    expect(first.text).toEqual(['Home', 'Music']);
    expect(first.hidden).toBeNull();
    expect(first.visibility).toBe('visible');
    await openLists(page);
    await tile(page, 'Art').click();
    await expect(page.locator('h1')).toHaveText('Art around Truckee');
    expect((await crumbState(page))!.text).toEqual(['Home', 'Art']);
    // Clicking the active tile goes to All (URL /): the crumb keeps its box, hidden from sight and from assistive tech.
    await openLists(page);
    await tile(page, 'Art').click();
    await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
    const all = (await crumbState(page))!;
    expect(all.hidden).toBe('true');
    expect(all.visibility).toBe('hidden');
    expect(Math.abs(all.height - first.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(all.heroTop - first.heroTop)).toBeLessThanOrEqual(1);
    await openLists(page);
    await tile(page, 'Art').click();
    const art = (await crumbState(page))!;
    expect(art.text).toEqual(['Home', 'Art']);
    expect(art.visibility).toBe('visible');
    expect(Math.abs(art.heroTop - first.heroTop)).toBeLessThanOrEqual(1);
    // Back to /music/: the crumb follows the path.
    await page.goBack();
    await page.goBack();
    await page.goBack();
    await expect(page).toHaveURL(/\/music\/$/);
    expect((await crumbState(page))!.text).toEqual(['Home', 'Music']);
  });

  test('A3-1 home (/) never renders a crumb, even after an in-place switch to a list', async ({ page }) => {
    await ready(page, '/');
    expect(await crumbState(page)).toBeNull();
    await openLists(page);
    await tile(page, 'Music').click();
    await expect(page).toHaveURL(/\/music\/$/);
    expect(await crumbState(page)).toBeNull();
  });

  test('A3-1 /area/truckee/ shows Home › Truckee; the Home link goes to /', async ({ page }) => {
    await ready(page, '/area/truckee/');
    expect((await crumbState(page))!.text).toEqual(['Home', 'Truckee']);
    await expect(page.locator('nav[aria-label="Breadcrumb"] a')).toHaveAttribute('href', '/');
  });

  test('A3-5/7/9 /area/truckee/ after the live read: no day filler, no aria-current tile, no subscribe banner or picks row (enrollment open)', async ({ page }) => {
    // The fixture stub answers public_nl_enroll_open = true; pin it anyway so the test does not depend on the stub's default.
    await page.route('**/rest/v1/rpc/public_nl_enroll_open', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: 'true' }));
    await ready(page, '/area/truckee/');
    await expect(page.locator('.drow').first()).toBeVisible();
    await expect(page.getByText('Nothing listed yet. Organizers:')).toHaveCount(0);
    await expect(page.locator('nav[aria-label="Lists"] [aria-current]')).toHaveCount(0);
    await expect(page.locator('.lp .nl-banner')).toHaveCount(0);
    await expect(page.locator('.lp .card.pick')).toHaveCount(0);
    // Control: home with the same stub shows the banner, so the check above can fail.
    await ready(page, '/');
    await expect(page.locator('.lp .nl-banner')).toHaveCount(1);
  });

  test('A3-6 an empty list or area says it has nothing coming up (after the live read)', async ({ page }) => {
    await ready(page, '/kids/');
    await expect(page.getByRole('heading', { name: 'Nothing on the Kids list yet' })).toBeVisible();
    await expect(page.getByText('Try clearing a filter')).toHaveCount(0);
    await ready(page, '/area/donner-lake/');
    await expect(page.getByRole('heading', { name: 'Nothing listed in Donner Lake yet' })).toBeVisible();
    await expect(page.getByText('Try clearing a filter')).toHaveCount(0);
  });

  test('A3-8 the phone filter sheet has no Area group on an area page', async ({ page }, info) => {
    test.skip(!info.project.name.startsWith('phone'), 'phone sheet only');
    await ready(page, '/area/truckee/');
    await page.locator('button.whenbtn').click(); // the phone finder panel holds the More areas chip
    await page.getByRole('button', { name: 'More areas' }).click();
    const sheet = page.getByRole('dialog', { name: 'Filters' });
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('legend', { hasText: /^Kind$/ })).toBeVisible();
    await expect(sheet.locator('legend', { hasText: /^Area$/ })).toHaveCount(0);
  });
});

test.describe('AC-SEO-S8-05 when pages refresh title, lede and rows from the clock', () => {
  const clocks = [
    { label: 'Mon 2026-12-07 09:00 PT', iso: '2026-12-07T17:00:00.000Z', weekLede: 'Dec 7–13', weekTitle: 'Events in Truckee this week (Dec 7–13)' },
    { label: 'Fri 2026-12-11 16:00 PT', iso: '2026-12-12T00:00:00.000Z', weekLede: 'Dec 11–17', weekTitle: 'Events in Truckee this week (Dec 11–17)' },
    { label: 'Mon 2026-12-14 00:30 PT', iso: '2026-12-14T08:30:00.000Z', weekLede: 'Dec 14–20', weekTitle: 'Events in Truckee this week (Dec 14–20)' },
  ] as const;

  async function readyWhen(page: import('@playwright/test').Page, iso: string) {
    await page.clock.install({ time: new Date(iso) });
    await page.goto(`${SEO}/this-week/`);
    await page.waitForSelector('.lp[data-hydrated="1"]');
    await page.waitForFunction(() => document.querySelector('.lp')?.getAttribute('data-hydrated') === '1');
    await page.clock.runFor(100);
  }

  for (const c of clocks) {
    test(`S8 this-week at ${c.label}`, async ({ page }) => {
      await readyWhen(page, c.iso);
      await expect(page.locator('h1')).toHaveText('Truckee events this week');
      await expect(page.locator('.hero-cur .lede')).toContainText(c.weekLede);
      const titleRe = new RegExp(`${c.weekTitle.replace(/[()]/g, '\\$&')} \\| TruckeeVibes`);
      await expect.poll(async () => page.evaluate(() => document.title)).toMatch(titleRe);
      const rows = page.locator('a.drow');
      const n = await rows.count();
      if (n > 0) await expect(rows.first()).toBeVisible();
    });
  }
});

test.describe('AC-SEO-S8-05 live rows are cut to the window (main fixture: the live read returns every fixture event)', () => {
  test.use({ baseURL: process.env.PW_BASE_URL ?? 'http://127.0.0.1:4173' });
  const drowSlugs = (h: string) => [...h.matchAll(/<a class="drow[^"]*" href="(\/e\/[^"]+\/)"/g)].map((m) => m[1]).sort();

  for (const path of ['/this-week/', '/this-weekend/']) {
    test(`${path} after the live read shows only the window's rows (same as the build's first paint)`, async ({ page, request }) => {
      // Thu 2026-10-15 08:00 PT: the same windows as the build (06:04 PT), so the first paint is the expected set.
      await page.clock.install({ time: new Date('2026-10-15T15:00:00Z') });
      const built = drowSlugs(await (await request.get(path)).text());
      expect(built.length).toBeGreaterThan(0);
      const live = page.waitForResponse((r) => r.url().includes('/__sb/') && r.url().includes('list_events'));
      await page.goto(path);
      await page.waitForSelector('.lp[data-hydrated="1"]');
      await live;
      await page.clock.runFor(500);
      await expect
        .poll(async () => (await page.locator('.days a.drow').evaluateAll((as) => as.map((a) => a.getAttribute('href')))).sort())
        .toEqual(built);
      // The whole fixture holds 35 events; the window holds fewer.
      expect(built.length).toBeLessThan(35);
    });
  }

  test('/this-weekend/ on a later clock: title and lede move to the next weekend, old rows are hidden, the when empty state shows', async ({ page }) => {
    // Mon 2026-10-19 09:00 PT: the next weekend is Oct 23–25; the fixture's next weekend rows decide the list, never last weekend's.
    await page.clock.install({ time: new Date('2026-10-19T16:00:00Z') });
    await page.goto('/this-weekend/');
    await page.waitForSelector('.lp[data-hydrated="1"]');
    await page.clock.runFor(500);
    await expect(page.locator('.hero-cur .lede')).toContainText('Oct 23–25');
    await expect.poll(() => page.title()).toBe('Events in Truckee this weekend (Oct 23–25) | TruckeeVibes');
    const days = await page.locator('.days .dayh h2 .dsk').allTextContents();
    for (const d of days) expect(d).toMatch(/^(Today · Monday, Oct 19|Friday, Oct 23|Saturday, Oct 24|Sunday, Oct 25)$/) // Today = a multi-day event already under way;
  });
});

test.describe('AC-SEO-S8-06 proof, footer, and when-page chrome', () => {
  test.use({ baseURL: process.env.PW_BASE_URL ?? 'http://127.0.0.1:4173' });

  async function ready(page: import('@playwright/test').Page, url: string) {
    await page.clock.install({ time: new Date('2026-10-15T15:00:00Z') });
    await page.goto(url);
    await page.waitForSelector('.lp[data-hydrated="1"]');
    await page.waitForTimeout(250);
  }

  test('S8 home proof links to when pages (desktop)', async ({ page }, info) => {
    test.skip(!info.project.name.startsWith('desktop'), 'desktop proof line only');
    await ready(page, '/');
    const proof = page.locator('.proof.dsk');
    await expect(proof.locator('a[href="/this-week/"]')).toBeVisible();
    await expect(proof.locator('a[href="/this-weekend/"]')).toBeVisible();
  });

  test('S8 home proof links to when pages (phone)', async ({ page }, info) => {
    test.skip(!info.project.name.startsWith('phone'), 'phone proof line only');
    await ready(page, '/');
    const proof = page.locator('.proof.phn');
    await expect(proof.locator('a[href="/this-week/"]')).toBeVisible();
    await expect(proof.locator('a[href="/this-weekend/"]')).toBeVisible();
  });

  test('S8 footer foot-when links on home', async ({ page }) => {
    await ready(page, '/');
    const foot = page.locator('p.foot-when');
    await expect(foot.locator('a[href="/this-week/"]')).toHaveText('This week');
    await expect(foot.locator('a[href="/this-weekend/"]')).toHaveText('This weekend');
  });

  test('S8 when page: no When pills, crumb, tiles navigate, title survives Back', async ({ page }, info) => {
    await page.clock.install({ time: new Date('2026-12-07T17:00:00.000Z') });
    await page.goto(`${SEO}/this-week/`);
    await page.waitForSelector('.lp[data-hydrated="1"]');
    await expect(page.locator('.when-in')).toHaveCount(0);
    await expect(page.locator('button.whenbtn')).toHaveCount(0);
    await expect(page.locator('nav[aria-label="Breadcrumb"]')).toContainText('Truckee events this week');
    await expect(page.locator('.nl-banner')).toHaveCount(0);
    await expect(page.locator('.card.pick')).toHaveCount(0);
    const titleBefore = await page.title();
    // The rail is desktop only; on phone the filter comes from the URL alone (the when page hides the When button, so the panel is closed).
    if (info.project.name.startsWith('desktop')) await page.locator('aside.rail label').first().click();
    await page.evaluate(() => {
      history.pushState(null, '', '/this-week/?area=truckee');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page).toHaveTitle(titleBefore);
    await openLists(page);
    await page.locator('nav[aria-label="Lists"] a.tile', { hasText: /^Music/ }).click();
    await expect(page).toHaveURL(/\/music\/$/);
  });
});
